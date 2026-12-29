import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { Plan, Review } from '../../src/shared/types'

/**
 * A stand-in for the Anthropic API that speaks its streaming format and plays Claude's part for any
 * captured website: review → plan → build of a small three-page site → revise. It keeps no script
 * position; each answer is worked out from the conversation it is sent, like the real API.
 *
 *   const mock = await startMockAnthropic()
 *   process.env.ANTHROPIC_BASE_URL = mock.url   // any key starting with "sk-" is accepted
 *   …
 *   await mock.close()
 */
export interface MockReply {
  content?: any[]; stop_reason?: string; usage?: Record<string, unknown>
  /** Answer with an HTTP error instead. */
  status?: number; error?: { type: string; message: string }
  /** Leave the stream open after this many milliseconds of nothing, to test cancelling. */
  hang?: boolean
}
export interface MockRequest { body: any; beta: string[]; headers: IncomingMessage['headers'] }
export interface MockAnthropic {
  url: string
  requests: MockRequest[]
  /** Shape mistakes the real API would reject, or that would break prompt caching. Should stay empty. */
  violations: string[]
  /** Answers instead of the built-in script while it returns something. n counts from 0. */
  override?: (body: any, n: number) => MockReply | undefined
  close(): Promise<void>
}

const say = (text: string): MockReply => ({ content: [{ type: 'text', text }], stop_reason: 'end_turn' })
const use = (...calls: [string, unknown][]): MockReply => ({ content: calls.map(([name, input]) => ({ type: 'tool_use', name, input })), stop_reason: 'tool_use' })

export async function startMockAnthropic(): Promise<MockAnthropic> {
  let ids = 0
  const conversations = new Map<string, any>()
  const mock: MockAnthropic = {
    url: '', requests: [], violations: [],
    close: () => new Promise(r => { server.closeAllConnections(); server.close(() => r()) })
  }
  const server = createServer(async (req, res) => {
    const json = (status: number, body: unknown) => { res.writeHead(status, { 'content-type': 'application/json', 'request-id': `req_${++ids}` }); res.end(JSON.stringify(body)) }
    const error = (status: number, type: string, message: string) => json(status, { type: 'error', error: { type, message } })
    const key = req.headers['x-api-key'] ?? req.headers.authorization?.replace(/^Bearer /, '')
    let raw = ''
    for await (const c of req) raw += c
    const path = req.url!.split('?')[0]
    if (!String(key ?? '').startsWith('sk-')) return error(401, 'authentication_error', 'invalid x-api-key')
    if (path === '/v1/models') {
      const model = (id: string, name: string) => ({ type: 'model', id, display_name: name, created_at: '2026-01-01T00:00:00Z', max_input_tokens: 1_000_000, max_tokens: 128_000, capabilities: { image_input: { supported: true } } })
      return json(200, { data: [model('claude-sonnet-5-6', 'Claude Sonnet 5.6'), model('claude-opus-4-8', 'Claude Opus 4.8'), model('claude-opus-5-5', 'Claude Opus 5.5'), model('claude-opus-5-6', 'Claude Opus 5.6'), model('claude-haiku-5-5', 'Claude Haiku 5.5'), model('claude-haiku-4-5-20251001', 'Claude Haiku 4.5')], has_more: false, first_id: null, last_id: null })
    }
    if (path !== '/v1/messages' || req.method !== 'POST') return error(404, 'not_found_error', 'Not found')

    const body = JSON.parse(raw)
    const beta = String(req.headers['anthropic-beta'] ?? '').split(',').map(s => s.trim()).filter(Boolean)
    const n = mock.requests.push({ body, beta, headers: req.headers }) - 1
    const bad = inspect(body, beta)
    // Append-only: everything sent before in this conversation must come back byte for byte.
    const id = JSON.stringify([body.system, body.messages[0]])
    const prev = conversations.get(id)
    if (prev && body.messages.length >= prev.messages.length) {
      if (JSON.stringify(body.messages.slice(0, prev.messages.length)) !== JSON.stringify(prev.messages)) bad.push('history was edited')
      if (JSON.stringify(body.tools) !== JSON.stringify(prev.tools)) bad.push('tools changed mid-conversation')
    }
    conversations.set(id, body)
    if (bad.length) { mock.violations.push(...bad); return error(400, 'invalid_request_error', bad.join('; ')) }

    let reply: MockReply
    try { reply = mock.override?.(body, n) ?? play(body) } catch (e) { mock.violations.push(`mock failed: ${e}`); return error(500, 'api_error', String(e)) }
    if (reply.status) return error(reply.status, reply.error?.type ?? 'api_error', reply.error?.message ?? 'error')
    stream(res, body.model, `msg_mock_${n}`, reply, () => `toolu_mock_${++ids}`)
  })
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r))
  mock.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return mock
}

/** What the current models reject with a 400, and what our own rules require. */
function inspect(b: any, beta: string[]): string[] {
  const bad: string[] = []
  if (b.stream !== true) bad.push('request is not streamed')
  if (b.thinking && b.thinking.type !== 'adaptive') bad.push(`thinking.type ${b.thinking.type}`)
  if (b.thinking?.budget_tokens !== undefined) bad.push('budget_tokens')
  if (b.tool_choice && !['auto', 'none'].includes(b.tool_choice.type)) bad.push('forced tool_choice')
  for (const k of ['temperature', 'top_p', 'top_k', 'output_format']) if (k in b) bad.push(`${k} is not accepted`)
  if (!b.output_config?.effort) bad.push('output_config.effort is not set')
  if (b.fallbacks && !beta.includes('server-side-fallback-2026-07-01')) bad.push('fallbacks without its beta header')
  if (b.fallbacks && /haiku/.test(b.model)) bad.push('fallbacks on a Haiku model')
  if (b.thinking?.display === 'updates' && !beta.includes('thinking-display-updates-2026-08-18')) bad.push('updates without its beta header')
  if (b.messages[0]?.role !== 'user') bad.push('first message is not from the user')
  if (b.messages.at(-1)?.role === 'assistant') bad.push('assistant prefill')
  for (const t of b.tools ?? []) if (!t.eager_input_streaming || t.input_schema?.type !== 'object') bad.push(`tool ${t.name} is malformed`)
  const walk = (s: any): void => {
    if (!s || typeof s !== 'object') return
    if (s.type === 'object' && s.additionalProperties !== false) bad.push('output schema object allows extra keys')
    for (const k of ['minimum', 'maximum', 'minLength', 'maxLength', 'nullable', '$schema']) if (k in s && typeof s[k] !== 'object') bad.push(`output schema uses ${k}`)
    Object.values(s).forEach(walk)
  }
  walk(b.output_config?.format?.schema)
  // Every tool call needs exactly one result in the next message, and no empty text.
  b.messages.forEach((m: any, i: number) => {
    const blocks = Array.isArray(m.content) ? m.content : []
    if (!blocks.length && !m.content) bad.push('empty message')
    if (blocks.some((x: any) => x.type === 'text' && !x.text.trim())) bad.push('empty text block')
    const calls = blocks.filter((x: any) => x.type === 'tool_use').map((x: any) => x.id)
    const results = (Array.isArray(b.messages[i + 1]?.content) ? b.messages[i + 1].content : []).filter((x: any) => x.type === 'tool_result').map((x: any) => x.tool_use_id)
    if (m.role === 'assistant' && JSON.stringify(calls) !== JSON.stringify(results)) bad.push('tool results do not match tool calls')
  })
  return bad
}

function stream(res: ServerResponse, model: string, id: string, r: MockReply, toolId: () => string) {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'request-id': id })
  const send = (type: string, data: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
  const usage = { input_tokens: 1200, output_tokens: 1, cache_read_input_tokens: 5000, cache_creation_input_tokens: 800 }
  send('message_start', { message: { id, type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage } })
  send('ping', {})
  if (r.hang) return
  const pieces = (s: string) => s.match(/[\s\S]{1,400}/g) ?? []
  // Real responses open with a thinking block whose text is empty and whose signature must be sent back.
  const blocks = [...(r.content?.length && !r.content.some(b => b.type === 'thinking') ? [{ type: 'thinking', thinking: '', signature: `sig_${id}` }] : []), ...(r.content ?? [])]
  blocks.forEach((b, index) => {
    if (b.type === 'thinking') {
      send('content_block_start', { index, content_block: { type: 'thinking', thinking: '', signature: '' } })
      if (b.thinking) send('content_block_delta', { index, delta: { type: 'thinking_delta', thinking: b.thinking } })
      send('content_block_delta', { index, delta: { type: 'signature_delta', signature: b.signature } })
    } else if (b.type === 'text') {
      send('content_block_start', { index, content_block: { type: 'text', text: '' } })
      for (const text of pieces(b.text)) send('content_block_delta', { index, delta: { type: 'text_delta', text } })
    } else if (b.type === 'tool_use') {
      send('content_block_start', { index, content_block: { type: 'tool_use', id: b.id ?? toolId(), name: b.name, input: {} } })
      for (const partial_json of pieces(b.raw ?? JSON.stringify(b.input))) send('content_block_delta', { index, delta: { type: 'input_json_delta', partial_json } })
    } else send('content_block_start', { index, content_block: b })
    send('content_block_stop', { index })
  })
  send('message_delta', { delta: { stop_reason: r.stop_reason ?? 'end_turn', stop_sequence: null }, usage: { output_tokens: 900, ...r.usage } })
  send('message_stop', {})
  res.end()
}

// ───────────── Claude's part ─────────────

const textOf = (m: any): string => typeof m?.content === 'string' ? m.content : (m?.content ?? []).map((b: any) => b.type === 'text' ? b.text : b.type === 'tool_result' ? textOf(b) : '').join('\n')

export function play(b: any): MockReply {
  const first = textOf(b.messages[0])
  const props = b.output_config?.format?.schema?.properties
  if (props?.scores) return say(JSON.stringify(review(facts(first))))
  if (props?.pages) return say(JSON.stringify(plan(facts(first))))
  const step = b.messages.filter((m: any) => m.role === 'assistant').length
  if (b.tools?.some((t: any) => t.name === 'finish')) return build(b, first, step)
  if (b.tools) return revise(b, first, step)
  return say('Hello.')
}

interface Facts { name: string; tagline: string; topics: string[]; lines: string[]; contact: any; assets: any[]; paths: string[]; origin: string; lang: string; metrics: any }
function facts(t: string): Facts {
  const line = (label: string) => new RegExp(`^${label}: (.+)$`, 'm').exec(t)?.[1]
  const json = (label: string, or: unknown) => { try { return JSON.parse(line(label) ?? '') } catch { return or } }
  const title = /^# (.+)$/m.exec(t)?.[1] ?? 'The business'
  const heads = [...t.matchAll(/^Headings: (.+)$/gm)].flatMap(m => m[1].split(' | ')).map(h => ({ level: Number(h[1]), text: h.slice(3).trim() })).filter(h => h.text.length > 2 && h.text.length < 70)
  const h1 = heads.find(h => h.level === 1)?.text
  const lines = [...new Set([...t.matchAll(/^Text:\n([\s\S]*?)(?=\n\n## Page|\n<\/captured_website>)/gm)].flatMap(m => m[1].split('\n')).map(s => s.replace(/^[#>*\-\s]+/, '').replace(/[*_`]|\[([^\]]*)\]\([^)]*\)/g, '$1').trim()).filter(s => s.length > 50 && s.length < 400 && !/[<>{}[\]]/.test(s)))]
  return {
    name: title.split(/\s+[|–—·-]\s+/)[0].trim(), tagline: line('Meta description')?.replace('(none)', '') || lines[0] || h1 || title,
    topics: [...new Set(heads.filter(h => h.level >= 2).map(h => h.text))].slice(0, 6), lines,
    contact: json('Contact', { emails: [], phones: [], addresses: [], socials: [] }), assets: json('Assets', []), paths: json('Paths', ['/']),
    origin: new URL(line('URL') ?? 'https://example.com').origin, lang: line('Language') ?? 'en', metrics: json('Measured by the crawler', {})
  }
}

function review(f: Facts): Review {
  const s = (score: number, note: string) => ({ score, note })
  const contact = [...f.contact.phones, ...f.contact.emails, ...f.contact.addresses]
  return {
    summary: `${f.name} has the right information, but the current site makes visitors work to find it. The next step is easy to miss and nothing on the page explains why this business is the one to call.`,
    business: { name: f.name, industry: 'Local business', location: f.contact.addresses[0] ?? null, audience: 'People nearby who are ready to choose', offer: f.tagline.slice(0, 200), goal: contact.length ? 'Get in touch' : 'Learn what is on offer' },
    scores: {
      design: s(38, 'The layout gives every element the same weight, so nothing leads.'), content: s(52, 'The facts are there but buried.'),
      mobile: s(f.metrics.mobileFriendly ? 62 : 25, f.metrics.mobileFriendly ? 'It fits a phone, with little thought for thumbs.' : 'The page is not set up for phones.'),
      speed: s(f.metrics.homeLoadMs > 3000 ? 35 : 65, f.metrics.homeLoadMs ? `The home page took ${(f.metrics.homeLoadMs / 1000).toFixed(1)} seconds to load.` : 'Load time was not measured.'),
      seo: s(45, 'Titles and descriptions do little to win the click.'), accessibility: s(48, 'Structure and image descriptions need work.'),
      conversion: s(33, 'There is no clear next step near the top.'), trust: s(50, f.metrics.https ? 'The connection is secure, but the page gives few reasons to believe.' : 'Browsers mark the site as not secure.')
    },
    findings: [
      { title: 'The next step is hard to find', detail: 'Contact details sit away from the first screen.', impact: 'high', page: '/', fix: 'Put one clear action in the header and first screen of every page.' },
      { title: 'Everything looks equally important', detail: 'Headings and text compete at similar sizes.', impact: 'high', page: null, fix: 'Use a strong type scale and let one message lead.' },
      { title: 'Search results undersell the business', detail: 'Page titles and descriptions are generic.', impact: 'medium', page: null, fix: 'Write a specific title and description for each page.' }
    ],
    keep: [f.name, ...f.topics.slice(0, 2)], facts: [f.name, ...contact]
  } as unknown as Review
}

function plan(f: Facts): Plan {
  const rest = f.paths.filter(p => p !== '/')
  const contact = rest.filter(p => /contact|book|visit|find|location/i.test(p)), other = rest.filter(p => !contact.includes(p))
  return {
    headline: `${f.name}, stated plainly`, strategy: 'Say what the business does in one breath, show the detail, and keep the way to get in touch in sight on every page.',
    design: {
      direction: 'A well-set trade ledger: warm paper, deep ink green, strong rules and numbered entries.',
      colors: [{ name: 'Paper', hex: '#f6f1e7', role: 'background' }, { name: 'Card', hex: '#fffdf8', role: 'surface' }, { name: 'Ink', hex: '#1d2421', role: 'text' }, { name: 'Pencil', hex: '#55605a', role: 'muted' }, { name: 'Bottle green', hex: '#1f4d43', role: 'primary' }, { name: 'Marigold', hex: '#e2a336', role: 'accent' }],
      fonts: { heading: 'Fraunces', body: 'Figtree', rationale: 'A warm serif with character beside a clear, friendly text face.' },
      signature: 'Numbered ledger lines that run the full width and carry the headings.', imagery: 'Use the best existing photo large; elsewhere let type and rules do the work.'
    },
    pages: [
      { file: 'index.html', title: f.name, purpose: 'Explain and direct', replaces: f.paths.filter(p => p === '/'), sections: [{ name: 'Opening', layout: 'hero', content: f.tagline }, { name: 'What we do', layout: 'list', content: f.topics.join('; ') || f.tagline }, { name: 'Get in touch', layout: 'cta', content: 'Phone, email and address' }] },
      { file: 'services.html', title: 'What we do', purpose: 'Give the detail', replaces: other, sections: [{ name: 'Detail', layout: 'list', content: f.topics.join('; ') || f.tagline }, { name: 'Next step', layout: 'cta', content: 'Get in touch' }] },
      { file: 'contact.html', title: 'Contact', purpose: 'Make contact easy', replaces: contact, sections: [{ name: 'Details', layout: 'split', content: 'All contact details' }, { name: 'Message', layout: 'form', content: 'Name, email, message' }] }
    ],
    improvements: [{ from: 'Contact details hidden below the fold', to: 'One tap away on every page' }, { from: 'Flat, uniform text', to: 'A clear voice and strong hierarchy' }],
    openQuestions: ['Do you have recent photos of your work we can use?']
  }
}

function build(b: any, first: string, step: number): MockReply {
  const f = facts(first)
  const photo = f.assets.find(a => a.kind === 'image' && (a.w ?? 0) >= 600 && /\.(jpe?g|png|webp)$/i.test(a.path))
  const saved = /Saved (assets\/\S+) \((\d+)x(\d+)/.exec(b.messages.filter((m: any) => m.role === 'user').slice(1).map(textOf).join('\n'))
  const site = pages(f, saved ? { src: saved[1], w: saved[2], h: saved[3], alt: photo?.alt || `From ${f.name}` } : undefined)
  switch (step) {
    case 0: return use(['write_file', { path: 'assets/site.css', content: CSS }], ...(photo ? [['use_asset', { asset: photo.path, name: 'main-photo.jpg', max_width: 1400 }] as [string, unknown]] : []))
    case 1: return use(...Object.entries(site).map(([path, content]): [string, unknown] => ['write_file', { path, content }]))
    case 2: return use(['screenshot', { page: 'index.html', viewport: 'desktop' }], ['screenshot', { page: 'index.html', viewport: 'mobile' }], ['check_site', {}])
    case 3: return use(['edit_file', { path: 'assets/site.css', old_text: '--gap: 5rem;', new_text: '--gap: clamp(3.5rem, 9vw, 7rem);' }], ['screenshot', { page: 'contact.html', viewport: 'mobile' }])
    default: return use(['finish', { summary: `A three-page site for ${f.name}: a home page that leads with what you do, a detail page, and a contact page with every way to reach you.\nStill needed from the business: recent photos.` }])
  }
}

function revise(b: any, first: string, step: number): MockReply {
  const ask = /<message>\n([\s\S]*?)\n<\/message>/.exec(first)?.[1] ?? ''
  if (/\?\s*$/.test(ask) && !/\b(can|could|would) you\b|\bplease\b/i.test(ask)) return say('The site has a home page, a detail page and a contact page. Nothing was changed.')
  if (step === 0) return use(['read_file', { path: 'assets/site.css' }])
  const now = /--accent: (#[0-9a-f]{6})/i.exec(textOf(b.messages.at(-1)))?.[1]
  if (step === 1 && now) return use(['edit_file', { path: 'assets/site.css', old_text: `--accent: ${now}`, new_text: `--accent: ${now === '#d1603d' ? '#e2a336' : '#d1603d'}` }], ['screenshot', { page: 'index.html', viewport: 'desktop' }])
  return say('Done. I warmed up the accent colour across the whole site.')
}

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)

function pages(f: Facts, photo?: { src: string; w: string; h: string; alt: string }): Record<string, string> {
  const { phones, emails, addresses, socials } = f.contact
  const tel = (p: string) => `<a href="tel:${esc(p.replace(/[^\d+]/g, ''))}">${esc(p)}</a>`
  const mail = (e: string) => `<a href="mailto:${esc(e)}">${esc(e)}</a>`
  const nav = [['index.html', 'Home'], ['services.html', 'What we do'], ['contact.html', 'Contact']]
  const topics = f.topics.length ? f.topics : [f.tagline.slice(0, 60)]
  const detail = (i: number) => f.lines[i + 1] ?? f.lines[i] ?? f.tagline
  const shell = (file: string, title: string, desc: string, main: string, extra = '') => {
    const root = file === '404.html' ? '/' : ''
    return `<!doctype html>
<html lang="${esc(f.lang)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(desc.slice(0, 155))}">
<link rel="canonical" href="${esc(f.origin)}/${file === 'index.html' ? '' : file}">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(desc.slice(0, 155))}">
<meta property="og:type" content="website">
<link rel="icon" href="${root}assets/mark.svg" type="image/svg+xml">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Figtree:wght@400;600&amp;family=Fraunces:opsz,wght@9..144,500;9..144,700&amp;display=swap">
<link rel="stylesheet" href="${root}assets/site.css">
${extra}</head>
<body>
<a class="skip" href="#main">Skip to content</a>
<header class="top"><a class="name" href="${root}index.html">${esc(f.name)}</a>
<nav aria-label="Main">${nav.map(([h, l]) => `<a href="${root}${h}"${h === file ? ' aria-current="page"' : ''}>${l}</a>`).join('')}</nav></header>
<main id="main">
${main}
</main>
<footer><p class="name">${esc(f.name)}</p>
<address>${[...addresses.map((a: string) => esc(a)), ...phones.map(tel), ...emails.map(mail)].map(x => `<span>${x}</span>`).join('\n')}</address>
${socials.length ? `<p class="social">${socials.map((s: any) => `<a href="${esc(s.url)}" rel="noopener">${esc(s.platform)}</a>`).join(' ')}</p>` : ''}
</footer>
</body>
</html>
`
  }
  const reach = phones[0] ? `<a class="button" href="tel:${esc(phones[0].replace(/[^\d+]/g, ''))}">Call ${esc(phones[0])}</a>` : emails[0] ? `<a class="button" href="mailto:${esc(emails[0])}">Email us</a>` : '<a class="button" href="contact.html">Get in touch</a>'
  const ld = JSON.stringify({ '@context': 'https://schema.org', '@type': 'LocalBusiness', name: f.name, url: f.origin, ...(phones[0] ? { telephone: phones[0] } : {}), ...(emails[0] ? { email: emails[0] } : {}), ...(addresses[0] ? { address: addresses[0] } : {}) }).replace(/</g, '\\u003c')
  const list = topics.map((t, i) => `<li><h3>${esc(t)}</h3><p>${esc(detail(i))}</p></li>`).join('\n')
  const cta = `<section class="band"><h2>Ready when you are</h2><p>The quickest way to get an answer is to talk to us.</p>${reach}</section>`
  return {
    'index.html': shell('index.html', `${f.name} | ${f.tagline.slice(0, 50)}`, f.tagline, `<section class="hero"><div><h1>${esc(f.name)}</h1><p class="lead">${esc(f.tagline)}</p><p>${reach} <a class="quiet" href="services.html">See what we do</a></p></div>
${photo ? `<img src="${esc(photo.src)}" width="${photo.w}" height="${photo.h}" alt="${esc(photo.alt)}" fetchpriority="high">` : '<svg class="mark" viewBox="0 0 200 200" aria-hidden="true"><path d="M20 40h160M20 80h160M20 120h110M20 160h70" /></svg>'}</section>
<section><h2>What we do</h2><ol class="ledger">
${list}
</ol></section>
${cta}`, `<script type="application/ld+json">${ld}</script>\n`),
    'services.html': shell('services.html', `What we do | ${f.name}`, `What ${f.name} offers, in plain words.`, `<section class="page"><h1>What we do</h1><p class="lead">${esc(f.tagline)}</p></section>
<section><h2>In detail</h2><ol class="ledger">
${list}
</ol></section>
${cta}`),
    'contact.html': shell('contact.html', `Contact | ${f.name}`, `How to reach ${f.name}.`, `<section class="page"><h1>Contact</h1><p class="lead">Use whichever way suits you.</p></section>
<section class="split"><div><h2>Reach us directly</h2><ul class="plain">${[...phones.map(tel), ...emails.map(mail), ...addresses.map((a: string) => esc(a))].map(x => `<li>${x}</li>`).join('')}</ul></div>
<form name="contact" method="POST" data-netlify="true" netlify-honeypot="company"><h2>Send a message</h2>
<input type="hidden" name="form-name" value="contact">
<p class="away"><label>Leave this empty <input name="company" tabindex="-1" autocomplete="off"></label></p>
<label>Your name <input name="name" autocomplete="name" required></label>
<label>Your email <input type="email" name="email" autocomplete="email" required></label>
<label>Your message <textarea name="message" rows="5" required></textarea></label>
<button class="button">Send message</button></form></section>`),
    '404.html': shell('404.html', `Page not found | ${f.name}`, 'This page has moved.', '<section class="page"><h1>That page has moved</h1><p class="lead">Our website is new. Start from the home page.</p><p><a class="button" href="/index.html">Go to the home page</a></p></section>'),
    'assets/mark.svg': '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="4" fill="#1f4d43"/><path d="M7 10h18M7 16h18M7 22h10" stroke="#e2a336" stroke-width="2.5"/></svg>\n',
    'sitemap.xml': `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${['', 'services.html', 'contact.html'].map(p => `<url><loc>${esc(f.origin)}/${p}</loc></url>`).join('\n')}\n</urlset>\n`,
    'robots.txt': `User-agent: *\nAllow: /\nSitemap: ${f.origin}/sitemap.xml\n`
  }
}

const CSS = `:root {
  --paper: #f6f1e7; --card: #fffdf8; --ink: #1d2421; --muted: #55605a; --primary: #1f4d43; --accent: #e2a336;
  --gap: 5rem; --edge: clamp(1.25rem, 5vw, 4.5rem);
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--paper); color: var(--ink); font: 400 1.0625rem/1.65 Figtree, system-ui, sans-serif; }
h1, h2, h3, .name { font-family: Fraunces, Georgia, serif; line-height: 1.08; text-wrap: balance; margin: 0; overflow-wrap: anywhere; }
h1 { font-size: clamp(2.6rem, 8vw, 5.75rem); font-weight: 700; letter-spacing: -.02em; }
h2 { font-size: clamp(1.8rem, 4vw, 2.75rem); font-weight: 500; }
h3 { font-size: 1.4rem; font-weight: 500; }
a { color: var(--primary); text-underline-offset: .2em; }
:focus-visible { outline: 3px solid var(--accent); outline-offset: 3px; }
img { display: block; max-width: 100%; height: auto; }
.skip { position: absolute; left: -99rem; background: var(--card); padding: .75rem 1rem; }
.skip:focus { left: 1rem; top: 1rem; z-index: 2; }
.top { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: .25rem 2rem; padding: 1.25rem var(--edge); border-bottom: 2px solid var(--ink); }
.name { font-size: 1.4rem; font-weight: 700; color: var(--ink); text-decoration: none; }
nav { display: flex; flex-wrap: wrap; gap: 0 1.5rem; }
nav a { display: inline-flex; align-items: center; min-height: 44px; color: var(--ink); text-decoration: none; border-bottom: 3px solid transparent; }
nav a:hover, nav a[aria-current] { border-color: var(--accent); }
section { padding: var(--gap) var(--edge); }
.hero { display: grid; gap: 2.5rem; align-items: end; }
.hero > * { min-width: 0; }
.hero img { width: 100%; max-height: 34rem; object-fit: cover; }
.mark { width: min(100%, 22rem); stroke: var(--accent); stroke-width: 9; justify-self: end; }
.lead { max-width: 38ch; font-size: clamp(1.15rem, 2.2vw, 1.45rem); color: var(--muted); }
.button { display: inline-flex; align-items: center; min-height: 48px; padding: .6rem 1.4rem; border: 0; background: var(--primary); color: #fff; font: 600 1.0625rem/1.2 Figtree, system-ui, sans-serif; text-decoration: none; cursor: pointer; }
.button:hover { background: #163a32; }
.quiet { display: inline-flex; align-items: center; min-height: 48px; margin-left: .75rem; }
.ledger { list-style: none; margin: 2.5rem 0 0; padding: 0; counter-reset: n; }
.ledger li { counter-increment: n; display: grid; gap: .25rem 2rem; padding: 1.5rem 0; border-top: 1px solid var(--ink); }
.ledger li::before { content: counter(n, decimal-leading-zero); font-weight: 600; color: var(--primary); }
.ledger p { margin: 0; max-width: 62ch; color: var(--muted); }
.band { background: var(--primary); color: #fff; }
.band .button { background: var(--accent); color: var(--ink); }
.page { padding-bottom: 0; }
.split { display: grid; gap: 3rem; }
.plain { list-style: none; padding: 0; font-size: 1.2rem; }
.plain li { padding: .75rem 0; border-top: 1px solid var(--ink); overflow-wrap: anywhere; }
form { display: grid; gap: 1.1rem; background: var(--card); padding: clamp(1.25rem, 4vw, 2.5rem); }
label { display: grid; gap: .35rem; font-weight: 600; }
input, textarea { width: 100%; min-height: 48px; padding: .7rem; border: 1px solid var(--muted); background: #fff; font: inherit; font-weight: 400; }
form .button { justify-self: start; }
.away { position: absolute; left: -99rem; }
footer { padding: 3rem var(--edge); border-top: 2px solid var(--ink); }
address { display: flex; flex-wrap: wrap; gap: .5rem 2rem; margin-top: 1rem; font-style: normal; }
address a, .social a { display: inline-block; padding: .5rem 0; margin-right: 1rem; }
@media (min-width: 56rem) {
  .hero { grid-template-columns: 7fr 5fr; }
  .ledger li { grid-template-columns: 4rem 1fr 1.4fr; }
  .split { grid-template-columns: 1fr 1.2fr; }
}
@media (prefers-reduced-motion: no-preference) { .button, nav a { transition: background-color .2s, border-color .2s; } }
`
