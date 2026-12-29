import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { play, type MockReply } from './mock-anthropic'

/**
 * A stand-in for the OpenAI Responses API. It checks what our requests must look like, then lets the same script as the
 * Anthropic stand-in answer, translated in both directions.
 */
export interface MockOpenAi {
  url: string
  requests: any[]
  violations: string[]
  /** Answers instead of the script while it returns something. */
  override?: (body: any, n: number) => { status?: number; code?: string; incomplete?: string; refusal?: string; failed?: string } | undefined
  close(): Promise<void>
}

/** With `plan`, it behaves as it does for a ChatGPT plan: other tokens, another model list, fewer options. */
export async function startMockOpenAi(plan = false): Promise<MockOpenAi> {
  let ids = 0
  const seen = new Map<string, any>()
  const mock: MockOpenAi = { url: '', requests: [], violations: [], close: () => new Promise(r => { server.closeAllConnections(); server.close(() => r()) }) }
  const server = createServer(async (req, res) => {
    let raw = ''
    for await (const c of req) raw += c
    const json = (status: number, body: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)) }
    const error = (status: number, code: string, message = code) => json(status, { error: { message, type: code, code, param: null } })
    if (!String(req.headers.authorization).startsWith(plan ? 'Bearer plan-' : 'Bearer sk-')) return error(401, 'invalid_api_key')
    if (req.url === '/v1/models' && plan) return json(200, { models: [['gpt-6.3-astra', 'list'], ['gpt-6.2-sol', 'list'], ['gpt-6-luna', 'hide'], ['gpt-5.5', 'list']].map(([slug, visibility]) => ({ slug, visibility, display_name: slug })) })
    if (req.url === '/v1/models') return json(200, { object: 'list', data: ['gpt-6.2-sol', 'gpt-6.3-astra', 'gpt-6-luna', 'gpt-6.4-sol', 'gpt-5.5', 'gpt-4o', 'text-embedding-3-small', 'gpt-6.2-sol-2026-11-01'].map(id => ({ id, object: 'model', created: 1, owned_by: 'openai' })) })
    if (req.url !== '/v1/responses') return error(404, 'not_found')
    const b = JSON.parse(raw), n = mock.requests.push(b) - 1
    const bad = [...inspect(b), ...(plan ? ['max_output_tokens', 'metadata', 'previous_response_id', 'truncation', 'user', 'temperature'].filter(k => k in b) : [])], prev = seen.get(b.prompt_cache_key)
    if (prev && JSON.stringify(b.input.slice(0, prev.length)) !== JSON.stringify(prev)) bad.push('history was edited')
    seen.set(b.prompt_cache_key, b.input)
    if (bad.length) { mock.violations.push(...bad); return error(400, 'invalid_request_error', bad.join('; ')) }
    const o = mock.override?.(b, n)
    if (o?.status) return error(o.status, o.code ?? 'server_error')

    const reply: MockReply = o?.refusal ? { content: [] } : play(asAnthropic(b))
    const items: any[] = [{ type: 'reasoning', id: `rs_${n}`, summary: [], encrypted_content: `enc_${n}` }]
    if (o?.refusal) items.push({ type: 'message', id: `msg_${n}`, role: 'assistant', status: 'completed', content: [{ type: 'refusal', refusal: o.refusal }] })
    for (const c of reply.content ?? []) items.push(c.type === 'text'
      ? { type: 'message', id: `msg_${n}`, role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: c.text, annotations: [] }] }
      : { type: 'function_call', id: `fc_${++ids}`, call_id: `call_${ids}`, name: c.name, arguments: JSON.stringify(c.input), status: 'completed' })
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    let seq = 0
    const send = (type: string, data: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, sequence_number: seq++, ...data })}\n\n`)
    const response = { id: `resp_${n}`, object: 'response', model: b.model, output: items, status: o?.failed ? 'failed' : o?.incomplete ? 'incomplete' : 'completed', error: o?.failed ? { code: o.failed, message: o.failed } : null, incomplete_details: o?.incomplete ? { reason: o.incomplete } : null, usage: { input_tokens: 7000, input_tokens_details: { cached_tokens: 5000, cache_write_tokens: 800 }, output_tokens: 900, output_tokens_details: { reasoning_tokens: 100 }, total_tokens: 7900 } }
    send('response.created', { response: { ...response, output: [], status: 'in_progress', usage: null } })
    items.forEach((item, output_index) => {
      send('response.output_item.added', { output_index, item: item.type === 'function_call' ? { ...item, arguments: '' } : item })
      if (item.type === 'function_call') for (const delta of item.arguments.match(/[\s\S]{1,300}/g) ?? []) send('response.function_call_arguments.delta', { output_index, item_id: item.id, delta })
      if (item.type === 'message' && item.content[0].text) send('response.output_text.delta', { output_index, content_index: 0, item_id: item.id, delta: item.content[0].text })
      send('response.output_item.done', { output_index, item })
    })
    send(`response.${response.status}`, { response })
    res.end()
  })
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r))
  mock.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`
  return mock
}

function inspect(b: any): string[] {
  const bad: string[] = []
  if (b.stream !== true) bad.push('not streamed')
  if (b.store !== false) bad.push('would be stored at OpenAI')
  if (!b.include?.includes('reasoning.encrypted_content')) bad.push('reasoning is lost between turns')
  if (!['low', 'medium', 'high', 'xhigh', 'max'].includes(b.reasoning?.effort)) bad.push('effort')
  if (!b.instructions) bad.push('no instructions')
  // Strict output schemas: every object closed, every property required.
  const walk = (s: any): void => {
    if (!s || typeof s !== 'object') return
    if (s.type === 'object' && (s.additionalProperties !== false || JSON.stringify(Object.keys(s.properties).sort()) !== JSON.stringify([...s.required ?? []].sort()))) bad.push('schema is not strict')
    Object.values(s).forEach(walk)
  }
  if (b.text) { if (b.text.format.strict !== true) bad.push('format is not strict'); walk(b.text.format.schema) }
  for (const t of b.tools ?? []) if (t.type !== 'function' || t.parameters?.type !== 'object') bad.push(`tool ${t.name}`)
  const calls = b.input.filter((i: any) => i.type === 'function_call').map((i: any) => i.call_id), outs = b.input.filter((i: any) => i.type === 'function_call_output').map((i: any) => i.call_id)
  if (JSON.stringify(calls) !== JSON.stringify(outs)) bad.push('results do not match calls')
  for (const i of b.input) for (const c of Array.isArray(i.content) ? i.content : []) if (c.type === 'input_image' && !/^data:image\/(png|jpeg|webp|gif);base64,\w/.test(c.image_url)) bad.push('image')
  return bad
}

/** Our conversation as the shared script reads it: one assistant message per response, results in the user message after it. */
function asAnthropic(b: any) {
  const text = (c: any): any[] => typeof c === 'string' ? [{ type: 'text', text: c }] : c.map((p: any) => p.type === 'input_text' || p.type === 'output_text' ? { type: 'text', text: p.text } : { type: 'image' })
  const messages: any[] = []
  const add = (role: string, blocks: any[]) => { const last = messages.at(-1); if (last?.role === role) last.content.push(...blocks); else messages.push({ role, content: blocks }) }
  for (const i of b.input) {
    if (i.role === 'user') add('user', text(i.content))
    else if (i.type === 'message') add('assistant', text(i.content))
    else if (i.type === 'function_call') add('assistant', [{ type: 'tool_use', id: i.call_id, name: i.name, input: JSON.parse(i.arguments) }])
    else if (i.type === 'function_call_output') add('user', [{ type: 'tool_result', tool_use_id: i.call_id, content: text(i.output) }])
  }
  return { system: b.instructions, messages, tools: b.tools, ...(b.text ? { output_config: { format: { schema: b.text.format.schema } } } : {}) }
}
