import Anthropic from '@anthropic-ai/sdk'
import { transformJSONSchema } from '@anthropic-ai/sdk/lib/transform-json-schema'
import { z } from 'zod'
import type { JobContext } from '../contracts'
import { abortError, friendlyApiError, retryDelayMs, sleep, throwIfAborted, UserError } from './errors'
import { modelFeatures, toUsage } from './models'
import type { Spec } from './schemas'
import { toolDefs, type ToolBox, type ToolName } from './tools'

type Message = Anthropic.Beta.BetaMessage
type Param = Anthropic.Beta.BetaMessageParam
export type Content = Anthropic.Beta.BetaContentBlockParam[]
type Request = Pick<Anthropic.Beta.Messages.MessageCreateParamsStreaming, 'max_tokens' | 'system' | 'messages' | 'tools'> & { format?: Anthropic.Beta.BetaJSONOutputFormat }

const FALLBACK_BETA = 'server-side-fallback-2026-07-01'
const UPDATES_BETA = 'thinking-display-updates-2026-08-18'

/** ANTHROPIC_BASE_URL is honoured by the SDK itself. authToken: null stops a stray environment token from competing with the user's key. */
export const makeClient = (apiKey: string) => new Anthropic({ apiKey, authToken: null, maxRetries: 4 })

function account(ctx: JobContext, model: string, m: Message) {
  const count = (u: { input_tokens: number; output_tokens: number; cache_read_input_tokens: number | null; cache_creation_input_tokens: number | null }, id: string) =>
    ctx.addUsage(toUsage(id, { input: u.input_tokens ?? 0, output: u.output_tokens ?? 0, cacheRead: u.cache_read_input_tokens ?? 0, cacheWrite: u.cache_creation_input_tokens ?? 0 }))
  // After a fallback the top-level usage covers only the last attempt; iterations has them all.
  const parts = m.usage.iterations?.filter(i => i.type === 'message' || i.type === 'fallback_message') ?? []
  if (parts.length > 1) for (const i of parts) count(i, ('model' in i && i.model) || model)
  else count(m.usage, m.model || model)
}

/** One request, streamed. Retries transient failures without touching the conversation. */
async function send(client: Anthropic, ctx: JobContext, req: Request): Promise<Message> {
  const { model, effort } = ctx.project
  const f = modelFeatures(model)
  const notes = !req.format && f.progressNotes
  const betas = [...(f.fallbacks ? [FALLBACK_BETA] : []), ...(notes ? [UPDATES_BETA] : [])]
  for (let attempt = 0; ; attempt++) {
    throwIfAborted(ctx.signal)
    try {
      const stream = client.beta.messages.stream({
        model,
        max_tokens: req.max_tokens,
        thinking: { type: 'adaptive', display: notes ? 'updates' : 'summarized' },
        output_config: { effort, ...(req.format ? { format: req.format } : {}) },
        cache_control: { type: 'ephemeral' },
        system: req.system,
        ...(req.tools ? { tools: req.tools } : {}),
        messages: req.messages,
        ...(f.fallbacks ? { fallbacks: 'default' as const } : {}),
        ...(betas.length ? { betas } : {})
      }, { signal: ctx.signal })
      const writing = new Map<number, string>()
      stream.on('streamEvent', e => {
        if (e.type === 'content_block_start' && e.content_block.type === 'tool_use' && e.content_block.name === 'write_file') writing.set(e.index, '')
        if (e.type !== 'content_block_delta') return
        if (e.delta.type === 'thinking_delta' && e.delta.thinking) ctx.stream(e.delta.thinking)
        if (e.delta.type === 'text_delta' && !req.format) ctx.stream(e.delta.text)
        // Say which file is being written while it is being written; big pages take a minute.
        if (e.delta.type === 'input_json_delta' && writing.has(e.index)) {
          const soFar = writing.get(e.index)! + e.delta.partial_json
          const path = /"path"\s*:\s*"([^"\\]+)"/.exec(soFar)?.[1]
          if (path) { ctx.log('info', `Writing ${path.replace(/^(\.?\/)?site\//, '').slice(0, 80)}`); writing.delete(e.index) } else if (soFar.length > 2000) writing.delete(e.index); else writing.set(e.index, soFar)
        }
      })
      const message = await stream.finalMessage()
      if (!req.format) ctx.stream('\n')
      account(ctx, model, message)
      return message
    } catch (err) {
      if (ctx.signal.aborted) throw abortError()
      const wait = retryDelayMs(err, attempt)
      if (wait === undefined) throw friendlyApiError(err)
      if (wait >= 2000) ctx.log('warn', err instanceof Anthropic.RateLimitError ? `Anthropic asked us to slow down. Continuing in ${Math.round(wait / 1000)} seconds` : 'Claude is busy or unreachable. Trying again shortly')
      await sleep(wait, ctx.signal)
    }
  }
}

const refused = () => new UserError('Claude declined to work on this website because of an automated safety check. If that seems wrong, try another model or adjust your brief.')
const system = (text: string): Anthropic.Beta.BetaTextBlockParam[] => [{ type: 'text', text, cache_control: { type: 'ephemeral' } }]

/**
 * What we send back as the assistant turn: the response unchanged, empty thinking blocks included. After a
 * mid-response fallback, the declined model's thinking and tool calls before the switch must be left out.
 */
export function echo(content: Message['content']): Content {
  const at = content.findLastIndex(b => b.type === 'fallback')
  return content.filter((b, i) => i >= at || b.type === 'text' || b.type === 'fallback') as Content
}

export async function structured<T>(client: Anthropic, ctx: JobContext, o: { system: string; content: Content; spec: Spec<T> }): Promise<T> {
  // Constraints JSON Schema output does not support are stripped here and enforced by zod below.
  const { $schema: _, ...json } = z.toJSONSchema(o.spec.schema) as Record<string, unknown>
  const format = { type: 'json_schema' as const, schema: transformJSONSchema(json) }
  const messages: Param[] = [{ role: 'user', content: o.content }]
  let maxTokens = 64_000, mismatches = 0, corrected = false
  for (;;) {
    const res = await send(client, ctx, { max_tokens: maxTokens, system: system(o.system), messages, format })
    if (res.stop_reason === 'refusal') throw refused()
    if (res.stop_reason === 'max_tokens' && maxTokens < 128_000) { maxTokens = 128_000; continue }
    if (res.stop_reason === 'model_context_window_exceeded') throw new UserError('This website is too large for Claude to read in one go.')
    let value: unknown, problems: string[] = []
    const text = res.content.findLast(b => b.type === 'text')?.text
    if (res.stop_reason === 'end_turn' && text) {
      try {
        const parsed = o.spec.schema.safeParse(JSON.parse(text))
        if (parsed.success) { value = parsed.data; problems = o.spec.problems(value) }
      } catch { /* cut-off JSON: treated as a mismatch */ }
    }
    if (value === undefined) { // includes schema_enforcement_failed: discard the response and ask again
      if (++mismatches >= 3) throw new UserError('Claude did not return a usable result. Try again, or pick another model.')
      continue
    }
    if (problems.length && !corrected) {
      corrected = true
      ctx.log('info', 'Tidying up a few details')
      messages.push({ role: 'assistant', content: echo(res.content) }, { role: 'user', content: `Return the complete corrected result. Problems to fix:\n- ${problems.join('\n- ')}` })
      continue
    }
    return o.spec.finish(value)
  }
}

export interface LoopOptions {
  system: string
  content: Content
  tools?: ToolName[]
  maxTurns: number
  /** Called when Claude stops without a tool call. Return a message to keep going, or undefined to accept. */
  onStop(): Promise<string | undefined>
}

/** The agent loop. `messages` only ever grows: earlier turns are never edited, or later thinking blocks become invalid. */
export async function agentLoop(client: Anthropic, ctx: JobContext, box: ToolBox, o: LoopOptions): Promise<{ text: string; ranOut: boolean }> {
  const tools = toolDefs(o.tools)
  const messages: Param[] = [{ role: 'user', content: o.content }]
  const sys = system(o.system)
  let cutOff = 0, text = ''
  for (let turn = 1; turn <= o.maxTurns; turn++) {
    const res = await send(client, ctx, { max_tokens: 128_000, system: sys, tools, messages })
    const calls = res.content.slice(res.content.findLastIndex(b => b.type === 'fallback') + 1).filter(b => b.type === 'tool_use')

    if (res.stop_reason === 'refusal') throw refused()
    if (res.stop_reason === 'model_context_window_exceeded') return { text, ranOut: true }
    if (res.stop_reason === 'pause_turn') { messages.push({ role: 'assistant', content: echo(res.content) }); continue }
    if (res.stop_reason === 'max_tokens' || res.stop_reason === 'schema_enforcement_failed') {
      // Any tool call in here may be cut short, so nothing runs and the whole turn is dropped.
      if (++cutOff > 3) throw new UserError('Claude kept running out of room while writing. Try a lower effort level or another model.')
      messages.push({ role: 'user', content: 'Your last response hit the output limit and was discarded: none of its tool calls ran. Continue from where the files are now, with one file per response, and split anything very long.' })
      continue
    }
    cutOff = 0

    if (res.stop_reason !== 'tool_use' || !calls.length) {
      text = res.content.filter(b => b.type === 'text').map(b => b.text).join('').trim() || text
      const more = await o.onStop()
      if (!more) return { text, ranOut: false }
      if (res.content.length) messages.push({ role: 'assistant', content: echo(res.content).filter(b => b.type !== 'tool_use') })
      messages.push({ role: 'user', content: more })
      continue
    }

    messages.push({ role: 'assistant', content: echo(res.content) })
    const results: Content = []
    // In order, because a later call often depends on an earlier write.
    for (const c of calls) {
      const { content, isError } = await box.run(c.name, c.input)
      results.push({ type: 'tool_result', tool_use_id: c.id, content, ...(isError ? { is_error: true } : {}) })
    }
    if (box.finished) return { text, ranOut: false }
    const left = o.maxTurns - turn
    if (left === 10 || left === 3) results.push({ type: 'text', text: `Only ${left} more responses are possible in this job. Fix what matters most and wrap up.` })
    messages.push({ role: 'user', content: results })
  }
  return { text, ranOut: true }
}

