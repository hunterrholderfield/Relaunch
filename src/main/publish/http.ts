/** Small fetch wrapper shared by the hosting APIs: retries, timeouts, cancellation, typed errors. */
export type Fetch = typeof fetch
export type Sleep = (ms: number, signal?: AbortSignal) => Promise<void>

export class HttpError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly body: unknown) { super(message) }
}

export const USER_AGENT = 'Relaunch-App'

export const sleep: Sleep = (ms, signal) => new Promise((resolve, reject) => {
  if (signal?.aborted) return reject(stopped())
  const onAbort = () => { clearTimeout(t); reject(stopped()) }
  const t = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve() }, ms)
  signal?.addEventListener('abort', onAbort, { once: true })
})

export function stopped(): Error {
  const e = new Error('Stopped.')
  e.name = 'AbortError'
  return e
}

export interface RequestOptions {
  method?: string
  token?: string
  json?: unknown
  bytes?: Uint8Array
  headers?: Record<string, string>
  signal?: AbortSignal
  /** Extra attempts after the first, for 429, 5xx and dropped connections. */
  retries?: number
  timeoutMs?: number
}

export type Request = <T = any>(url: string, opts?: RequestOptions) => Promise<T>

export function createRequest(fetchImpl: Fetch, service: string, wait: Sleep): Request {
  return async (url, opts = {}) => {
    const { method = 'GET', token, json, bytes, signal, retries = 4, timeoutMs = 120_000 } = opts
    const headers: Record<string, string> = { Accept: 'application/json', 'User-Agent': USER_AGENT, ...opts.headers }
    if (token) headers.Authorization = `Bearer ${token}`
    if (json !== undefined) headers['Content-Type'] = 'application/json'
    if (bytes) headers['Content-Type'] = 'application/octet-stream'
    const body = json !== undefined ? JSON.stringify(json) : bytes ? new Uint8Array(bytes) : undefined

    for (let attempt = 0; ; attempt++) {
      if (signal?.aborted) throw stopped()
      let res: Response
      let text: string
      try {
        const timeout = AbortSignal.timeout(timeoutMs)
        res = await fetchImpl(url, { method, headers, body, signal: signal ? AbortSignal.any([signal, timeout]) : timeout })
        text = await res.text()
      } catch {
        if (signal?.aborted) throw stopped()
        if (attempt >= retries) throw new Error(`Could not reach ${service}. Check your internet connection and try again.`)
        await wait(backoff(attempt), signal)
        continue
      }
      if (res.ok) return parse(text) as never
      if ((res.status === 429 || res.status >= 500) && attempt < retries) {
        await wait(retryAfter(res) ?? backoff(attempt), signal)
        continue
      }
      throw toError(service, res.status, parse(text))
    }
  }
}

const backoff = (attempt: number) => Math.min(1000 * 2 ** attempt, 15_000)

function retryAfter(res: Response): number | undefined {
  const s = Number(res.headers.get('retry-after'))
  return Number.isFinite(s) && s > 0 ? Math.min(s, 60) * 1000 : undefined
}

function parse(text: string): unknown {
  if (!text) return undefined
  try { return JSON.parse(text) } catch { return text }
}

/** Both APIs' error shapes: Vercel `{error:{code,message}}`, Netlify `{code,message}` or `{errors:{field:[..]}}`. */
function toError(service: string, status: number, body: any): HttpError {
  const e = body?.error && typeof body.error === 'object' ? body.error : body
  const code = String(e?.code ?? status)
  let detail = typeof e?.message === 'string' ? e.message : ''
  if (e?.errors && typeof e.errors === 'object') {
    detail = Object.entries(e.errors).map(([k, v]) => `${k} ${Array.isArray(v) ? v.join(', ') : String(v)}`).join('; ') || detail
  }
  detail = detail.replace(/\s+/g, ' ').trim().slice(0, 300)
  let message: string
  if (status === 401) message = `${service} did not accept your token. Create a new one and paste it in Settings.`
  else if (status === 402) message = `Your ${service} plan does not allow this, or it has reached its limit.${detail ? ` ${service} says: ${detail}` : ''}`
  else if (status === 403) message = `${service} refused this request. The token may be expired, limited to another team, or your plan may not allow it.${detail ? ` ${service} says: ${detail}` : ''}`
  else if (status === 429) message = `${service} is limiting how often you can publish. Wait a few minutes and try again.${detail ? ` ${service} says: ${detail}` : ''}`
  else if (status >= 500) message = `${service} is having trouble right now. Try again in a few minutes.`
  else message = `${service} could not complete this.${detail ? ` It says: ${detail}` : ` (error ${status})`}`
  return new HttpError(status, code, message, body)
}

/** Runs `fn` over items, at most `limit` at a time. */
export async function pool<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length)
  let next = 0
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i]!) }
  }))
  return out
}
