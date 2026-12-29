import { createHash, createPublicKey, randomBytes, randomUUID, verify, type JsonWebKey } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { createServer, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { ChatGptStatus } from '../../shared/types'
import { UserError } from './errors'

/**
 * "Sign in with ChatGPT" for open-source apps that run on the user's own computer, following
 * https://developers.openai.com/siwc/token-sharing-open-source . The user agrees on OpenAI's own page in their browser;
 * this app receives tokens that only allow model requests on their ChatGPT plan. No password or API key is involved.
 */
const ISSUER = 'https://auth.openai.com'
const AUTHORIZE = `${ISSUER}/api/accounts/authorize`
const TOKEN = `${ISSUER}/api/accounts/oauth/token`
const DISCOVERY = `${ISSUER}/.well-known/openid-configuration`
const JWKS = `${ISSUER}/.well-known/jwks.json`
const RESOURCE = 'https://api.openai.com/v1'
const PLAN = 'chatgpt.tokens.use.direct'
const SCOPE = `openid profile email offline_access resource.invoke ${PLAN}`
/** Asks OpenAI to register this copy of the app. The ID that comes back is the one to keep. */
const REGISTER = 'dynamic_agent_client'
const CALLBACK = '/auth/callback'
const WAIT_MS = 10 * 60_000
/** Refresh answers that mean the sign-in is over, as opposed to a hiccup. */
const ENDED = new Set(['invalid_grant', 'invalid_refresh_token', 'token_expired', 'refresh_token_expired', 'refresh_token_invalidated', 'refresh_token_reused'])

const SIGNED_OUT = 'You are not signed in to ChatGPT. Open Settings, choose Continue with ChatGPT, then try again.'
const NOT_FINISHED = 'The sign-in did not finish. Try again.'
const OFFLINE = 'Could not reach ChatGPT. Check your internet connection, VPN or firewall and try again.'

/** Not secret: which copy of the app this is, and what OpenAI calls it for the account last used. */
interface Registration { hostId: string; clientId?: string }
interface Tokens { clientId: string; subject: string; email?: string; access: string; refresh: string; expiresAt: number; scopes: string[] }

export interface ChatGptDeps {
  /** Holds the registration. Tokens never go in here. */
  file: string
  /** Encrypted storage for the tokens. */
  readTokens(): string | undefined
  writeTokens(text: string | undefined): Promise<void>
  openBrowser(url: string): Promise<void>
  /** Where model requests go; only tests change it. */
  apiBase?: string
}

const b64 = (b: Buffer) => b.toString('base64url')
const str = (v: unknown) => typeof v === 'string' && v ? v : undefined

export class ChatGptAccount {
  readonly apiBase: string
  private registration?: Registration
  private refreshing?: Promise<string>
  constructor(private d: ChatGptDeps) { this.apiBase = d.apiBase ?? RESOURCE }

  status(): ChatGptStatus {
    const t = this.tokens()
    return t ? { signedIn: true, ...(t.email ? { email: t.email } : {}) } : { signedIn: false }
  }

  /** A token good for the next few minutes. */
  async accessToken(): Promise<string> {
    const t = this.tokens()
    if (!t) throw new UserError(SIGNED_OUT)
    if (t.expiresAt - Date.now() > 5 * 60_000) return t.access
    // Each refresh replaces the refresh token, so two at once would undo each other.
    return this.refreshing ??= this.refresh(t).finally(() => { this.refreshing = undefined })
  }

  /** `another` registers afresh, so that a different ChatGPT account can be chosen. */
  async signIn(signal: AbortSignal, another = false): Promise<void> {
    const reg = await this.register(), before = this.tokens()
    const known = another ? undefined : reg.clientId
    const state = b64(randomBytes(32)), nonce = b64(randomBytes(32)), verifier = b64(randomBytes(48))
    const callback = await listen(state, signal)
    try {
      const url = new URL(AUTHORIZE)
      url.search = new URLSearchParams({
        client_id: known ?? REGISTER, ...(known ? {} : { agent_name_hint: 'Relaunch' }), ext_agent_host_id: reg.hostId,
        response_type: 'code', redirect_uri: callback.redirectUri, scope: SCOPE, resource: RESOURCE, state, nonce,
        code_challenge_method: 'S256', code_challenge: b64(createHash('sha256').update(verifier).digest())
      }).toString()
      await this.d.openBrowser(url.href)
      const { params, finish } = await callback.answer
      try {
        await this.complete(params, { known, nonce, verifier, redirectUri: callback.redirectUri })
        finish(true)
        if (before) void this.revoke(before) // the account used until now
      } catch (e) {
        finish(false)
        // A registration OpenAI no longer accepts would fail every time; the next try starts a new one.
        if (known && params.get('error') !== 'access_denied' && !(e instanceof Unreachable)) await this.saveRegistration({ hostId: reg.hostId })
        throw e
      }
    } finally { callback.close() }
  }

  /** Ends the sign-in. Returns false when OpenAI could not be told, so the user can disconnect the app there. */
  async signOut(): Promise<boolean> {
    await this.refreshing?.catch(() => undefined)
    const t = this.tokens()
    if (!t) return true
    const confirmed = await this.revoke(t)
    await this.d.writeTokens(undefined)
    return confirmed
  }
  private async revoke(t: Tokens): Promise<boolean> {
    try {
      const { revocation_endpoint } = await getJson(DISCOVERY)
      return (await post(ownUrl(revocation_endpoint), { token: t.refresh, token_type_hint: 'refresh_token', client_id: t.clientId })).ok
    } catch { return false }
  }

  private tokens(): Tokens | undefined {
    try {
      const t = JSON.parse(this.d.readTokens() ?? '') as Tokens
      return str(t.access) && str(t.refresh) && str(t.clientId) && Number.isFinite(t.expiresAt) ? t : undefined
    } catch { return undefined }
  }

  private async register(): Promise<Registration> {
    if (this.registration) return this.registration
    let saved: Partial<Registration> = {}
    try { saved = JSON.parse(await fs.readFile(this.d.file, 'utf8')) ?? {} } catch { /* first time */ }
    const hostId = str(saved.hostId), clientId = str(saved.clientId)
    if (hostId) return this.registration = { hostId, ...(clientId ? { clientId } : {}) }
    // OpenAI asks for this to be kept from before the first sign-in onwards.
    return this.saveRegistration({ hostId: `urn:uuid:${randomUUID()}` })
  }
  private async saveRegistration(r: Registration): Promise<Registration> {
    await fs.writeFile(`${this.d.file}.tmp`, JSON.stringify(r), { mode: 0o600 })
    await fs.rename(`${this.d.file}.tmp`, this.d.file)
    return this.registration = r
  }

  private async complete(params: URLSearchParams, o: { known: string | undefined; nonce: string; verifier: string; redirectUri: string }) {
    if (params.get('error') === 'access_denied') throw new UserError('You did not allow Relaunch to use your ChatGPT plan, so nothing was connected.')
    const code = params.get('code'), issued = params.get('client_id') || undefined
    const clientId = o.known ?? issued
    if (!code || !clientId || clientId === REGISTER || (o.known && issued && issued !== o.known)) throw new UserError(NOT_FINISHED)
    const res = await post(TOKEN, { grant_type: 'authorization_code', client_id: clientId, code, code_verifier: o.verifier, redirect_uri: o.redirectUri, resource: RESOURCE })
    const body = await res.json().catch(() => ({})) as Record<string, unknown>
    if (!res.ok) throw res.status >= 500 ? new Unreachable('OpenAI had a problem on its side. Wait a minute and try again.') : new UserError(NOT_FINISHED)
    const claims = await checkIdToken(str(body.id_token), clientId, o.nonce)
    const access = str(body.access_token), refresh = str(body.refresh_token), scopes = String(body.scope ?? '').split(' ').filter(Boolean)
    if (!scopes.includes(PLAN)) throw new UserError('This ChatGPT account did not give permission to use its plan. Try again and allow it, or use another way to connect.')
    if (!access || !refresh) throw new UserError(NOT_FINISHED)
    const email = str(claims.email), subject = String(claims.sub)
    await this.saveRegistration({ hostId: (await this.register()).hostId, clientId })
    await this.save({ clientId, subject, ...(email ? { email } : {}), access, refresh, scopes, expiresAt: expiry(body) })
  }

  private async refresh(t: Tokens): Promise<string> {
    const res = await post(TOKEN, { grant_type: 'refresh_token', client_id: t.clientId, refresh_token: t.refresh, resource: RESOURCE })
    const body = await res.json().catch(() => ({})) as Record<string, any>
    const access = str(body.access_token)
    if (!res.ok || !access) {
      const code = str(body.error) ?? str(body.error?.code) ?? str(body.code) ?? ''
      if (ENDED.has(code)) {
        await this.d.writeTokens(undefined)
        throw new UserError('Your ChatGPT sign-in has ended. Open Settings, choose Continue with ChatGPT, then try again.')
      }
      // The current token may still have a few minutes left.
      if (t.expiresAt - Date.now() > 20_000) return t.access
      throw new UserError('ChatGPT could not renew your sign-in just now. Wait a minute and try again.')
    }
    const scopes = str(body.scope)?.split(' ') ?? t.scopes
    await this.save({ ...t, access, refresh: str(body.refresh_token) ?? t.refresh, scopes, expiresAt: expiry(body) })
    return access
  }
  private save(t: Tokens) { return this.d.writeTokens(JSON.stringify(t)) }
}

class Unreachable extends UserError {}
const expiry = (b: Record<string, unknown>) => Date.now() + (Number(b.expires_in) || 3600) * 1000

async function request(url: string, init?: RequestInit): Promise<Response> {
  try { return await fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(30_000) }) } catch (e) { throw new Unreachable(OFFLINE, { cause: e }) }
}
const post = (url: string, form: Record<string, string>) => request(url, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' }, body: new URLSearchParams(form).toString() })
async function getJson(url: string): Promise<any> {
  const res = await request(url)
  if (!res.ok) throw new Unreachable(OFFLINE)
  return res.json()
}
/** Tokens are only ever sent to OpenAI's own sign-in host. */
function ownUrl(v: unknown): string {
  const u = new URL(String(v))
  if (u.origin !== ISSUER) throw new Error('Unexpected address')
  return u.href
}

/** Checks that OpenAI signed this for us, just now, in answer to our own request. */
async function checkIdToken(token: string | undefined, clientId: string, nonce: string): Promise<Record<string, unknown>> {
  const bad = () => new UserError('The answer from ChatGPT could not be verified, so nothing was connected. Try again.')
  const [head, payload, signature, extra] = (token ?? '').split('.')
  if (!head || !payload || !signature || extra !== undefined) throw bad()
  const keys = (await getJson(JWKS)).keys as (JsonWebKey & { kid?: string })[]
  let claims: Record<string, unknown>
  try {
    const { alg, kid } = JSON.parse(Buffer.from(head, 'base64url').toString()) as { alg?: string; kid?: string }
    const jwk = keys.find(k => k.kid === kid && k.kty === (alg === 'RS256' ? 'RSA' : alg === 'ES256' ? 'EC' : undefined))
    if (!jwk) throw bad()
    const key = createPublicKey({ key: jwk, format: 'jwk' })
    if (!verify('sha256', Buffer.from(`${head}.${payload}`), alg === 'ES256' ? { key, dsaEncoding: 'ieee-p1363' } : key, Buffer.from(signature, 'base64url'))) throw bad()
    claims = JSON.parse(Buffer.from(payload, 'base64url').toString())
  } catch { throw bad() }
  const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud]
  if (claims.iss !== ISSUER || !audience.includes(clientId) || claims.nonce !== nonce || !str(claims.sub) || !(Number(claims.exp) * 1000 > Date.now() - 60_000)) throw bad()
  return claims
}

const page = (title: string, text: string) => `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title}</title><style>body{font:18px/1.5 system-ui,sans-serif;max-width:32rem;margin:20vh auto;padding:0 1.5rem;color:#14212a;background:#fbfcfc}@media(prefers-color-scheme:dark){body{color:#eef2f4;background:#1c262c}}</style><h1>${title}</h1><p>${text}</p></html>`

/** Waits on this computer for the browser to come back from OpenAI. Only an answer carrying our own `state` counts. */
async function listen(state: string, signal: AbortSignal) {
  if (signal.aborted) throw new UserError('Sign-in cancelled.')
  let settle!: { resolve: (v: { params: URLSearchParams; finish: (ok: boolean) => void }) => void; reject: (e: Error) => void }
  const answer = new Promise<{ params: URLSearchParams; finish: (ok: boolean) => void }>((resolve, reject) => { settle = { resolve, reject } })
  answer.catch(() => undefined)
  let used = false
  const send = (res: ServerResponse, status: number, html: string) => { res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'", connection: 'close' }); res.end(html) }
  const server = createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://127.0.0.1')
    if (req.method !== 'GET' || u.pathname !== CALLBACK || used || u.searchParams.get('state') !== state) return send(res, 404, page('Nothing here', 'Go back to Relaunch and start the sign-in again.'))
    used = true
    settle.resolve({
      params: u.searchParams,
      finish: ok => send(res, 200, ok ? page('You are signed in', 'You can close this tab and go back to Relaunch.') : page('Not connected', 'Go back to Relaunch to see what happened.'))
    })
  })
  await new Promise<void>((resolve, reject) => { server.once('error', () => reject(new UserError('The sign-in could not start because this computer refused a local connection. Check your firewall or security software and try again.'))); server.listen(0, '127.0.0.1', resolve) })
  const cancel = () => settle.reject(new UserError('Sign-in cancelled.'))
  const timer = setTimeout(() => settle.reject(new UserError(NOT_FINISHED)), WAIT_MS)
  signal.addEventListener('abort', cancel, { once: true })
  return {
    redirectUri: `http://127.0.0.1:${(server.address() as AddressInfo).port}${CALLBACK}`,
    answer,
    close: () => { clearTimeout(timer); signal.removeEventListener('abort', cancel); server.close() }
  }
}
