import { createHash, generateKeyPairSync, sign } from 'node:crypto'

/** A stand-in for auth.openai.com, following OpenAI's published sign-in steps. `fetch` answers its addresses; `browser` plays the person. */
export function mockChatGptAuth() {
  const keys = generateKeyPairSync('rsa', { modulusLength: 2048 }), other = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const codes = new Map<string, URLSearchParams>()
  const m = {
    authorize: [] as URLSearchParams[], tokenCalls: [] as URLSearchParams[], revoked: [] as string[], pages: [] as string[],
    /** What goes wrong. */
    mode: '' as '' | 'deny' | 'wrong-state' | 'forged' | 'wrong-nonce' | 'no-plan' | 'ended' | 'down' | 'ignore',
    expiresIn: 3600, n: 0,
    async browser(url: string) {
      const u = new URL(url), q = u.searchParams, back = new URL(q.get('redirect_uri')!)
      if (u.origin + u.pathname !== 'https://auth.openai.com/api/accounts/authorize') throw new Error(`wrong page ${url}`)
      m.authorize.push(q)
      if (m.mode === 'ignore') return
      const code = `code-${++m.n}`
      codes.set(code, q)
      if (m.mode === 'deny') back.search = new URLSearchParams({ error: 'access_denied', state: q.get('state')! }).toString()
      else back.search = new URLSearchParams({ code, state: m.mode === 'wrong-state' ? 'x' : q.get('state')!, ...(q.get('client_id') === 'dynamic_agent_client' ? { client_id: `client-${m.n}` } : {}) }).toString()
      void real(back).then(async r => { m.pages.push(`${r.status} ${await r.text()}`) }, () => {})
    },
    fetch: async (input: any, init: any = {}): Promise<Response> => {
      const u = new URL(typeof input === 'string' ? input : input.url ?? String(input))
      if (u.hostname !== 'auth.openai.com') return real(input, init)
      const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } })
      if (u.pathname === '/.well-known/openid-configuration') return json({ issuer: 'https://auth.openai.com', revocation_endpoint: 'https://auth.openai.com/revoke' })
      if (u.pathname === '/.well-known/jwks.json') return json({ keys: [{ ...keys.publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' }] })
      const q = new URLSearchParams(init.body)
      if (u.pathname === '/revoke') { m.revoked.push(q.get('token')!); return m.mode === 'down' ? json({}, 503) : new Response('') }
      if (u.pathname !== '/api/accounts/oauth/token') return json({}, 404)
      m.tokenCalls.push(q)
      if (m.mode === 'down') return json({}, 503)
      const n = ++m.n, scope = `openid profile email offline_access resource.invoke${m.mode === 'no-plan' ? '' : ' chatgpt.tokens.use.direct'}`
      const tokens = { access_token: `plan-${n}`, refresh_token: `refresh-${n}`, token_type: 'Bearer', expires_in: m.expiresIn, scope }
      if (q.get('grant_type') === 'refresh_token') return m.mode === 'ended' ? json({ error: 'invalid_grant' }, 400) : json(tokens)
      const asked = codes.get(q.get('code')!)
      if (!asked || createHash('sha256').update(q.get('code_verifier')!).digest('base64url') !== asked.get('code_challenge') || asked.get('redirect_uri') !== q.get('redirect_uri')) return json({ error: 'invalid_grant' }, 400)
      const part = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url')
      const body = `${part({ alg: 'RS256', kid: 'k1' })}.${part({ iss: 'https://auth.openai.com', aud: q.get('client_id'), sub: 'user-1', email: 'sam@example.com', nonce: m.mode === 'wrong-nonce' ? 'x' : asked.get('nonce'), exp: Math.floor(Date.now() / 1000) + 600 })}`
      return json({ ...tokens, id_token: `${body}.${sign('sha256', Buffer.from(body), (m.mode === 'forged' ? other : keys).privateKey).toString('base64url')}` })
    }
  }
  const real = globalThis.fetch
  return m
}
