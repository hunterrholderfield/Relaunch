import Anthropic from '@anthropic-ai/sdk'

/** An Error whose message is fit to show the user as is. */
export class UserError extends Error { override name = 'UserError' }

export const abortError = () => Object.assign(new Error('Stopped.'), { name: 'AbortError' })
export function throwIfAborted(signal?: AbortSignal) { if (signal?.aborted) throw abortError() }

export const sleep = (ms: number, signal?: AbortSignal) => new Promise<void>((resolve, reject) => {
  if (signal?.aborted) return reject(abortError())
  const stop = () => { clearTimeout(timer); reject(abortError()) }
  const timer = setTimeout(() => { signal?.removeEventListener('abort', stop); resolve() }, ms)
  signal?.addEventListener('abort', stop, { once: true })
})

/** Anthropic SDK errors → plain words. Branches on class and error type, never on message text. */
export function friendlyApiError(err: unknown): Error {
  if (err instanceof UserError || (err instanceof Error && err.name === 'AbortError')) return err
  if (err instanceof Anthropic.APIUserAbortError) return abortError()
  const make = (m: string) => new UserError(m, { cause: err })
  if (err instanceof Anthropic.AuthenticationError) return make('Anthropic did not accept the API key. Check it in Settings, or create a new one at platform.claude.com.')
  if (err instanceof Anthropic.PaymentRequiredError || (err instanceof Anthropic.APIError && err.type === 'billing_error')) {
    return make('Your Anthropic account has run out of credit or has a billing problem. Add credit at platform.claude.com under Billing, then try again.')
  }
  if (err instanceof Anthropic.PermissionDeniedError) return make('This API key is not allowed to do that. Use a key with access to this model, or pick another model.')
  if (err instanceof Anthropic.NotFoundError) return make('This model is not available to your API key. Pick another model and try again.')
  if (err instanceof Anthropic.RateLimitError) return make('Your Anthropic account has reached its rate or spending limit. Wait a few minutes, or raise the limit at platform.claude.com, then try again.')
  if (err instanceof Anthropic.ContentTooLargeError) return make('This website is too large to send to Claude in one go. Try again with a simpler site or a specific section of it.')
  if (err instanceof Anthropic.APIConnectionError) return make('Could not reach Anthropic. Check your internet connection, VPN or firewall and try again.')
  if (err instanceof Anthropic.APIError) {
    if (err.type === 'overloaded_error' || err.status === 529) return make('Claude is very busy right now. Wait a minute and try again.')
    if (err.type === 'rate_limit_error') return make('Your Anthropic account has reached its rate limit. Wait a few minutes and try again.')
    if (err instanceof Anthropic.BadRequestError) return make(`Anthropic did not accept the request${err.apiMessage ? `: ${err.apiMessage.slice(0, 300)}` : '.'} Trying a different model may help.`)
    return make('Anthropic had a problem on its side. Wait a minute and try again.')
  }
  return make('The connection to Claude was interrupted. Check your internet connection and try again.')
}

/** Worth trying the same request again after a pause (the SDK has already used its own quick retries). */
export function retryDelayMs(err: unknown, attempt: number): number | undefined {
  if (attempt >= 3) return undefined
  const backoff = [2000, 10_000, 30_000][attempt]
  if (err instanceof Anthropic.APIUserAbortError) return undefined
  if (err instanceof Anthropic.RateLimitError) {
    const after = Number(err.headers?.get('retry-after'))
    return after > 120 ? undefined : Math.max(backoff, (after || 20) * 1000)
  }
  if (err instanceof Anthropic.APIError) {
    const transient = err instanceof Anthropic.APIConnectionError || err instanceof Anthropic.InternalServerError
      || err.type === 'overloaded_error' || err.type === 'api_error' || err.type === 'timeout_error'
    return transient ? backoff : undefined
  }
  // Tool input that could not be parsed, or a connection dropped mid-stream: neither is an APIError.
  return attempt < 2 ? 500 : undefined
}
