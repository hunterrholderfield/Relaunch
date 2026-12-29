import { randomUUID } from 'node:crypto'
import OpenAI from 'openai'
import { z } from 'zod'
import type { AiDeps, JobContext } from '../contracts'
import type { Content, LoopOptions } from './api'
import { abortError, sleep, throwIfAborted, UserError } from './errors'
import { openAiUsage } from './models'
import type { Spec } from './schemas'
import { toolDefs, type ToolBox, type ToolOutput } from './tools'

type Response = OpenAI.Responses.Response
type Input = OpenAI.Responses.ResponseInputItem
type Request = Pick<OpenAI.Responses.ResponseCreateParamsStreaming, 'instructions' | 'input' | 'tools' | 'text' | 'prompt_cache_key'>

/** OPENAI_BASE_URL is honoured by the SDK itself. */
export const makeOpenAi = (apiKey: string) => new OpenAI({ apiKey, organization: null, project: null, maxRetries: 4 })

/** Uses the person's ChatGPT plan. The token lasts an hour and builds can take longer, so it is asked for on every request. */
export const makePlanClient = (account: AiDeps['chatgpt']) => new OpenAI({ apiKey: () => account.accessToken(), baseURL: account.apiBase, organization: null, project: null, maxRetries: 0 })
export interface Client { sdk: OpenAI; /** Billed to a ChatGPT plan, which accepts fewer request options. */ plan: boolean }

/** The models a ChatGPT plan offers. This list has its own shape, unlike the one for API keys. */
export async function planModels(account: AiDeps['chatgpt']): Promise<string[]> {
  const res = await fetch(`${account.apiBase}/models`, { headers: { authorization: `Bearer ${await account.accessToken()}` }, signal: AbortSignal.timeout(20_000) })
  if (!res.ok) throw new Error(`models: ${res.status}`)
  const { models } = await res.json() as { models?: { slug?: string; visibility?: string; input_modalities?: string[] }[] }
  if (!Array.isArray(models)) throw new Error('models: unexpected answer')
  return models.filter(m => m.visibility === 'list' && m.input_modalities?.includes('image') !== false).map(m => String(m.slug))
}

const USAGE_LIMIT = 'subscription_sharing_usage_limit_exceeded'
const PLAN_BUSY = ['subscription_sharing_usage_unavailable', 'subscription_sharing_user_unavailable']
function friendlyPlanError(err: unknown): Error | undefined {
  // The sign-in explains itself; the SDK passes its error on, sometimes wrapped.
  for (let e = err; e instanceof Error; e = e.cause) if (e instanceof UserError) return e
  if (!(err instanceof OpenAI.APIError)) return undefined
  const make = (m: string) => new UserError(m, { cause: err }), code = String(err.code ?? '')
  if (code === USAGE_LIMIT || err instanceof OpenAI.RateLimitError) return make('You have reached the limit of your ChatGPT plan for this app. See chatgpt.com/settings/usage, wait for it to reset, or switch this project to another way to connect.')
  if (code === 'subscription_sharing_user_not_eligible') return make('This ChatGPT account or workspace cannot be used with other apps. Sign in with a different account, or switch this project to another way to connect.')
  if (PLAN_BUSY.includes(code)) return make('ChatGPT could not check your plan just now. Wait a minute and try again.')
  if (err instanceof OpenAI.AuthenticationError) return make('ChatGPT did not accept your sign-in. Open Settings, sign out of ChatGPT and sign in again.')
  if (err instanceof OpenAI.PermissionDeniedError) return make('ChatGPT does not allow this for your account or region. Switch this project to another way to connect.')
  if (err instanceof OpenAI.NotFoundError) return make('This model is not available on your ChatGPT plan. Pick another model and try again.')
  return undefined
}

export function friendlyOpenAiError(err: unknown): Error {
  if (err instanceof UserError || (err instanceof Error && err.name === 'AbortError')) return err
  if (err instanceof OpenAI.APIUserAbortError) return abortError()
  const make = (m: string) => new UserError(m, { cause: err })
  if (err instanceof OpenAI.AuthenticationError) return make('OpenAI did not accept the API key. Check it in Settings, or create a new one at platform.openai.com.')
  if (err instanceof OpenAI.APIError && ['insufficient_quota', 'billing_hard_limit_reached'].includes(String(err.code))) return make('Your OpenAI account has run out of credit. Add credit at platform.openai.com under Billing, then try again. A ChatGPT subscription does not include API credit.')
  if (err instanceof OpenAI.PermissionDeniedError) return make('This OpenAI key is not allowed to do that. Use a key with access to this model, or pick another model.')
  if (err instanceof OpenAI.NotFoundError) return make('This model is not available to your OpenAI key. Pick another model and try again.')
  if (err instanceof OpenAI.RateLimitError) return make('Your OpenAI account has reached its rate limit. Wait a few minutes, or raise the limit at platform.openai.com, then try again.')
  if (err instanceof OpenAI.APIConnectionError) return make('Could not reach OpenAI. Check your internet connection, VPN or firewall and try again.')
  if (err instanceof OpenAI.APIError) {
    if (err.code === 'context_length_exceeded') return make('This website is too large for ChatGPT to read in one go.')
    if (err.status === 400 || err.status === 413) return make(`OpenAI did not accept the request: ${err.message.replace(/^\d+ /, '').slice(0, 300)} Trying a different model may help.`)
    return make('OpenAI had a problem on its side. Wait a minute and try again.')
  }
  return make('The connection to OpenAI was interrupted. Check your internet connection and try again.')
}

/** The SDK has already used its own quick retries before the request started; this covers the longer waits and broken streams. */
function retryDelay(err: unknown, attempt: number): number | undefined {
  for (let e = err; e instanceof Error; e = e.cause) if (e instanceof UserError) return undefined
  if (attempt >= 3 || err instanceof OpenAI.APIUserAbortError) return undefined
  const backoff = [2000, 10_000, 30_000][attempt]
  if (err instanceof OpenAI.APIError) {
    if (err.code === 'insufficient_quota' || err.code === USAGE_LIMIT) return undefined
    if (err instanceof OpenAI.RateLimitError) return Math.max(backoff, 20_000)
    // An error event inside a stream has no status.
    return err instanceof OpenAI.APIConnectionError || err instanceof OpenAI.InternalServerError || (err.status === undefined && ['server_error', 'rate_limit_exceeded', ...PLAN_BUSY].includes(String(err.code))) ? backoff : undefined
  }
  return attempt < 2 ? 500 : undefined
}

const parts = (c: Content): OpenAI.Responses.ResponseInputMessageContentList => c.flatMap((b): OpenAI.Responses.ResponseInputMessageContentList =>
  b.type === 'text' ? [{ type: 'input_text' as const, text: b.text }]
    : b.type === 'image' && b.source.type === 'base64' ? [{ type: 'input_image' as const, detail: 'high' as const, image_url: `data:${b.source.media_type};base64,${b.source.data}` }] : [])
const user = (content: Content | string): Input => ({ role: 'user', content: typeof content === 'string' ? content : parts(content) })
const output = (c: ToolOutput) => typeof c === 'string' ? c : parts(c as Content) as OpenAI.Responses.ResponseFunctionCallOutputItemList

/** One request, streamed. Nothing is stored at OpenAI, so reasoning comes back encrypted and is sent along next time. */
async function send({ sdk, plan }: Client, ctx: JobContext, req: Request): Promise<Response> {
  const { model, effort } = ctx.project
  for (let attempt = 0; ; attempt++) {
    throwIfAborted(ctx.signal)
    try {
      const stream = await sdk.responses.create({
        ...req, model, stream: true, store: false, include: ['reasoning.encrypted_content'],
        reasoning: { effort }, ...(plan ? {} : { max_output_tokens: 128_000 })
      }, { signal: ctx.signal })
      const writing = new Map<string, string>()
      let last: Response | undefined
      for await (const e of stream) {
        if (e.type === 'response.output_text.delta' && !req.text) ctx.stream(e.delta)
        else if (e.type === 'response.output_item.added' && e.item.type === 'function_call' && e.item.name === 'write_file') writing.set(e.item.id ?? '', '')
        else if (e.type === 'response.function_call_arguments.delta' && writing.has(e.item_id)) {
          // Say which file is being written while it is being written; big pages take a minute.
          const soFar = writing.get(e.item_id)! + e.delta
          const path = /"path"\s*:\s*"([^"\\]+)"/.exec(soFar)?.[1]
          if (path) { ctx.log('info', `Writing ${path.replace(/^(\.?\/)?site\//, '').slice(0, 80)}`); writing.delete(e.item_id) } else if (soFar.length > 2000) writing.delete(e.item_id); else writing.set(e.item_id, soFar)
        } else if (e.type === 'response.completed' || e.type === 'response.incomplete' || e.type === 'response.failed') last = e.response
      }
      if (ctx.signal.aborted) throw abortError()
      if (!last) throw new Error('The stream ended early.')
      if (last.usage) {
        const u = last.usage, cacheRead = u.input_tokens_details?.cached_tokens ?? 0, cacheWrite = u.input_tokens_details?.cache_write_tokens ?? 0
        ctx.addUsage(openAiUsage(model, { input: Math.max(0, u.input_tokens - cacheRead - cacheWrite), output: u.output_tokens, cacheRead, cacheWrite }))
      }
      if (last.status === 'failed') throw new OpenAI.APIError(undefined, { code: last.error?.code, message: last.error?.message }, last.error?.message, undefined)
      if (!req.text) ctx.stream('\n')
      return last
    } catch (err) {
      if (ctx.signal.aborted) throw abortError()
      const wait = retryDelay(err, attempt)
      if (wait === undefined) throw (plan && friendlyPlanError(err)) || friendlyOpenAiError(err)
      if (wait >= 2000) ctx.log('warn', err instanceof OpenAI.RateLimitError ? `OpenAI asked us to slow down. Continuing in ${Math.round(wait / 1000)} seconds` : 'ChatGPT is busy or unreachable. Trying again shortly')
      await sleep(wait, ctx.signal)
    }
  }
}

const refused = () => new UserError('ChatGPT declined to work on this website because of a safety check. If that seems wrong, try another model or adjust your brief.')
const messageOf = (r: Response) => r.output.flatMap(i => i.type === 'message' ? i.content : [])
const saidIn = (r: Response) => messageOf(r).map(c => c.type === 'output_text' ? c.text : '').join('')
const declined = (r: Response) => r.incomplete_details?.reason === 'content_filter' || messageOf(r).some(c => c.type === 'refusal')

export async function structured<T>(client: Client, ctx: JobContext, o: { system: string; content: Content; spec: Spec<T> }): Promise<T> {
  const { $schema: _, ...schema } = z.toJSONSchema(o.spec.schema) as Record<string, unknown>
  const input: Input[] = [user(o.content)], key = randomUUID()
  let mismatches = 0, corrected = false
  for (;;) {
    const res = await send(client, ctx, { instructions: o.system, input, text: { format: { type: 'json_schema', name: 'result', strict: true, schema } }, prompt_cache_key: key })
    if (declined(res)) throw refused()
    let value: unknown, problems: string[] = []
    if (res.status === 'completed') try {
      // Newer models may add a short comment before the answer, as a message of its own.
      const last = res.output.findLast(i => i.type === 'message')
      const parsed = o.spec.schema.safeParse(JSON.parse(last?.content.map(c => c.type === 'output_text' ? c.text : '').join('') ?? ''))
      if (parsed.success) { value = parsed.data; problems = o.spec.problems(value) }
    } catch { /* treated as a mismatch */ }
    if (value === undefined) {
      if (++mismatches >= 3) throw new UserError('ChatGPT did not return a usable result. Try again, or pick another model.')
      continue
    }
    if (problems.length && !corrected) {
      corrected = true
      ctx.log('info', 'Tidying up a few details')
      input.push(...res.output as Input[], user(`Return the complete corrected result. Problems to fix:\n- ${problems.join('\n- ')}`))
      continue
    }
    return o.spec.finish(value)
  }
}

/** The agent loop. `input` only ever grows, so each request reuses the cached start of the one before. */
export async function agentLoop(client: Client, ctx: JobContext, box: ToolBox, o: LoopOptions): Promise<{ text: string; ranOut: boolean }> {
  const tools = toolDefs(o.tools).map(t => ({ type: 'function' as const, name: t.name, description: t.description, parameters: t.input_schema as Record<string, unknown>, strict: false }))
  const input: Input[] = [user(o.content)], key = randomUUID()
  let cutOff = 0, text = ''
  for (let turn = 1; turn <= o.maxTurns; turn++) {
    const res = await send(client, ctx, { instructions: o.system, input, tools, prompt_cache_key: key })
    if (declined(res)) throw refused()
    if (res.status === 'incomplete') {
      // A call in here may be cut short, so nothing runs and the whole turn is dropped.
      if (++cutOff > 3) throw new UserError('ChatGPT kept running out of room while writing. Try a lower effort level or another model.')
      input.push(user('Your last response hit the output limit and was discarded: none of its tool calls ran. Continue from where the files are now, with one file per response, and split anything very long.'))
      continue
    }
    cutOff = 0
    input.push(...res.output as Input[])
    const calls = res.output.filter(i => i.type === 'function_call')
    if (!calls.length) {
      text = saidIn(res).trim() || text
      const more = await o.onStop()
      if (!more) return { text, ranOut: false }
      input.push(user(more))
      continue
    }
    // In order, because a later call often depends on an earlier write.
    for (const c of calls) {
      let args: unknown = c.arguments
      try { args = JSON.parse(c.arguments) } catch { /* the tool box reports it back */ }
      const { content, isError } = await box.run(c.name, args)
      input.push({ type: 'function_call_output', call_id: c.call_id, output: isError && typeof content === 'string' ? `Error: ${content}` : output(content) })
    }
    if (box.finished) return { text, ranOut: false }
    const left = o.maxTurns - turn
    if (left === 10 || left === 3) input.push(user(`Only ${left} more responses are possible in this job. Fix what matters most and wrap up.`))
  }
  return { text, ranOut: true }
}
