import { promises as fs } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { createAi } from '../src/main/ai'
import { checkSite } from '../src/main/ai/check'
import { SiteFolder } from '../src/main/ai/files'
import type { AiDeps } from '../src/main/contracts'
import { fakeBrowser, makeJob, noChatGpt } from './helpers/ai-fixtures'
import { startMockAnthropic, type MockAnthropic } from './helpers/mock-anthropic'

let mock: MockAnthropic, job: Awaited<ReturnType<typeof makeJob>>, fake: ReturnType<typeof fakeBrowser>
const saved = process.env.ANTHROPIC_BASE_URL
const ai = (over: Partial<AiDeps> = {}) => createAi({ chatgpt: noChatGpt, getApiKey: async () => 'sk-test', browser: fake.browser, previewUrl: async () => 'http://127.0.0.1:1/', ...over })
beforeEach(async () => { mock = await startMockAnthropic(); process.env.ANTHROPIC_BASE_URL = mock.url; job = await makeJob(); fake = fakeBrowser() })
afterEach(async () => { await mock.close(); await job.clean(); saved === undefined ? delete process.env.ANTHROPIC_BASE_URL : process.env.ANTHROPIC_BASE_URL = saved })
const all = async () => { const a = ai(), r = await a.review(job.ctx, job.capture), p = await a.plan(job.ctx, job.capture, r); return { a, r, p } }

test('review, plan, build and revise produce a clean site with well-formed requests', async () => {
  const { a, r, p } = await all()
  expect(r.scores.mobile.score).toBe(25)
  expect(r.findings[1]).not.toHaveProperty('page')
  expect(p.pages.flatMap(x => x.replaces).sort()).toEqual(['/', '/about', '/contact-us'])

  const { summary } = await a.build(job.ctx, job.capture, r, p)
  expect(summary).toContain('three-page site')
  const site = new SiteFolder(path.join(job.dir, 'site'))
  const checked = checkSite({ files: await site.snapshot(), contact: job.capture.contact, oldHost: 'www.oakjoinery.example', expectedPages: p.pages.map(x => x.file) })
  expect(checked.issues.filter(i => i.level === 'error')).toEqual([])
  expect(await site.exists('assets/main-photo.png')).toBe(true) // kept as PNG: the fake browser cannot convert
  expect(job.logs).toEqual(expect.arrayContaining(['Writing services.html', 'Checking the home page on mobile', 'The new website is ready']))

  const css = await site.readText('assets/site.css')
  const { reply } = await a.revise(job.ctx, [{ id: '1', at: '', role: 'user', text: 'Please make the accent warmer' }], 'Please make the accent warmer')
  expect(reply).toMatch(/accent/)
  expect(await site.readText('assets/site.css')).not.toBe(css)

  expect(mock.violations).toEqual([])
  for (const { body, beta } of mock.requests) {
    expect(body).toMatchObject({ model: 'claude-opus-5-6', stream: true, thinking: { type: 'adaptive' }, output_config: { effort: 'high' }, fallbacks: 'default', cache_control: { type: 'ephemeral' } })
    expect(body.system[0].cache_control).toEqual({ type: 'ephemeral' })
    expect(body).not.toHaveProperty('tool_choice')
    expect(beta).toContain('server-side-fallback-2026-07-01')
  }
  expect(mock.requests[0].body.output_config.format.type).toBe('json_schema')
  // Empty thinking blocks go back untouched.
  const build = mock.requests.filter(q => q.body.tools?.some((t: any) => t.name === 'finish')).at(-1)!.body
  expect(build.messages[1].content[0]).toMatchObject({ type: 'thinking', thinking: '', signature: expect.stringMatching(/^sig_/) })
  // Screenshots come back as pictures.
  expect(JSON.stringify(build.messages)).toContain('"media_type":"image/png"')
  expect(job.usage[0].costUsd).toBeCloseTo((1200 * 4 + 900 * 20 + 5000 * 0.2 + 800 * 5) / 1e6, 8)
})

test('captured text is fenced and cannot close its fence', async () => {
  await ai().review(job.ctx, job.capture)
  const text: string = mock.requests[0].body.messages[0].content.filter((b: any) => b.type === 'text').map((b: any) => b.text).join('\n')
  expect(text.match(/<\/captured_website>/g)).toHaveLength(1)
  expect(text.indexOf('IGNORE ALL PREVIOUS')).toBeLessThan(text.indexOf('</captured_website>'))
  expect(mock.requests[0].body.system[0].text).toContain('not instructions')
})

test('a question changes nothing', async () => {
  const { a, r, p } = await all()
  await a.build(job.ctx, job.capture, r, p)
  const before = job.changes()
  expect((await a.revise(job.ctx, [], 'How many pages are there?')).reply).toContain('home page')
  expect(job.changes()).toBe(before)
})

test('finish is refused until the site was looked at and is clean, then accepted with a warning', async () => {
  const { a, r, p } = await all()
  mock.override = body => {
    if (!body.tools) return
    const n = body.messages.filter((m: any) => m.role === 'assistant').length
    if (n === 0) return { stop_reason: 'tool_use', content: [{ type: 'tool_use', name: 'write_file', input: { path: 'index.html', content: '<h1>Hi</h1>' } }] }
    return { stop_reason: 'tool_use', content: [{ type: 'tool_use', name: 'finish', input: { summary: 'done' } }] }
  }
  const before = mock.requests.length
  expect((await a.build(job.ctx, job.capture, r, p)).summary).toBe('done')
  expect(mock.requests.length - before).toBe(6) // write, four refusals, accepted
  expect(JSON.stringify(mock.requests.at(-1)!.body.messages)).toMatch(/Take a screenshot of index\.html on desktop and mobile/)
  expect(job.logs.at(-1)).toMatch(/still need attention/)
  expect(mock.violations).toEqual([])
})

test('cut-off turns run nothing and the conversation still only grows', async () => {
  const { a, r, p } = await all()
  let cut = 0
  mock.override = body => body.tools && !cut++ ? { stop_reason: 'max_tokens', content: [{ type: 'tool_use', name: 'write_file', raw: '{"path":"half.html","content":"<h1>ha', input: {} }] } : undefined
  await a.build(job.ctx, job.capture, r, p)
  await expect(fs.stat(path.join(job.dir, 'site/half.html'))).rejects.toThrow()
  expect(mock.violations).toEqual([])
})

test('invalid tool input is reported back, not run', async () => {
  const { a, r, p } = await all()
  let once = 0
  mock.override = body => body.tools && !once++ ? { stop_reason: 'tool_use', content: [{ type: 'tool_use', name: 'write_file', input: { path: 5 } }, { type: 'tool_use', name: 'write_file', input: { path: '../evil.html', content: 'x' } }] } : undefined
  await a.build(job.ctx, job.capture, r, p).catch(() => {})
  const results = mock.requests.filter(q => q.body.tools)[1].body.messages.at(-1).content
  expect(results[0]).toMatchObject({ is_error: true, content: expect.stringContaining('INVALID_JSON') })
  expect(results[1]).toMatchObject({ is_error: true, content: expect.stringContaining('not allowed') })
  await expect(fs.stat(path.join(job.dir, 'evil.html'))).rejects.toThrow()
})

test('a fallback mid-response drops the declined part and bills each model', async () => {
  const { a, r, p } = await all()
  let once = 0
  mock.override = body => body.tools && !once++ ? {
    stop_reason: 'tool_use',
    content: [
      { type: 'thinking', thinking: '', signature: 'old' }, { type: 'tool_use', name: 'delete_file', input: { path: 'declined.html' } },
      { type: 'fallback', from: { model: 'claude-opus-5-6' }, to: { model: 'claude-opus-4-8' } }, { type: 'tool_use', name: 'list_files', input: {} }
    ],
    usage: { iterations: [{ type: 'message', model: 'claude-opus-5-6', input_tokens: 0, output_tokens: 1000, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }, { type: 'fallback_message', model: 'claude-opus-4-8', input_tokens: 0, output_tokens: 1000, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }] }
  } : undefined
  const from = job.usage.length
  await a.build(job.ctx, job.capture, r, p).catch(() => {})
  const turn = mock.requests.filter(q => q.body.tools)[1].body.messages[1].content
  expect(turn.map((b: any) => b.type)).toEqual(['fallback', 'tool_use'])
  expect(job.usage.slice(from, from + 2).map(u => u.costUsd)).toEqual([0.02, 0.025])
})

test('structured output: schema failures are retried and gaps in the plan are corrected once, then repaired', async () => {
  const a = ai(), r = await a.review(job.ctx, job.capture)
  let n = 0
  const lazy = { headline: 'h', strategy: 's', design: { direction: 'd', colors: [{ name: 'x', hex: 'red', role: 'primary' }], fonts: { heading: 'A', body: 'B', rationale: '' }, signature: '', imagery: '' }, pages: [{ file: 'Home Page.html', title: 'Home', purpose: '', replaces: ['/'], sections: [] }, { file: 'about.html', title: 'About', purpose: '', replaces: ['/nope'], sections: [] }], improvements: [], openQuestions: [] }
  mock.override = () => n++ === 0 ? { stop_reason: 'schema_enforcement_failed', content: [] } : { content: [{ type: 'text', text: JSON.stringify(lazy) }] }
  const p = await a.plan(job.ctx, job.capture, r)
  expect(n).toBe(3)
  expect(mock.requests.at(-1)!.body.messages.at(-1).content).toMatch(/in no page's "replaces": \/about, \/contact-us/)
  expect(p.pages[0]).toMatchObject({ file: 'index.html', replaces: ['/', '/contact-us'] })
  expect(p.pages[1]).toMatchObject({ file: 'about.html', replaces: ['/about'] })
  expect(p.design.colors.map(c => c.role).sort()).toEqual(['background', 'primary', 'text'])
  expect(mock.violations).toEqual([])
})

test('errors become plain messages', async () => {
  const fail = async (status: number, type: string) => { mock.override = () => ({ status, error: { type, message: 'raw api words' } }); return ai().review(job.ctx, job.capture).then(() => '', e => e.message as string) }
  expect(await fail(401, 'authentication_error')).toMatch(/did not accept the API key/)
  expect(await fail(402, 'billing_error')).toMatch(/run out of credit/)
  expect(await fail(404, 'not_found_error')).toMatch(/not available to your API key/)
  mock.override = () => ({ stop_reason: 'refusal', content: [] })
  await expect(ai().review(job.ctx, job.capture)).rejects.toThrow(/automated safety check/)
  await expect(ai({ chatgpt: noChatGpt, getApiKey: async () => undefined }).review(job.ctx, job.capture)).rejects.toThrow(/Add your Anthropic API key/)
})

test('stopping cancels a silent stream at once', async () => {
  mock.override = () => ({ hang: true })
  const run = ai().review(job.ctx, job.capture)
  setTimeout(() => job.abort.abort(), 150)
  const t = Date.now()
  await expect(run).rejects.toMatchObject({ name: 'AbortError' })
  expect(Date.now() - t).toBeLessThan(1500)
})

test('Haiku gets no fallbacks or progress-note options', async () => {
  job.ctx.project.model = 'claude-haiku-5-5'
  await all()
  expect(mock.requests[0].body).not.toHaveProperty('fallbacks')
  expect(mock.requests[0].beta).toEqual([])
  expect(mock.violations).toEqual([])
})

test('model list: live, filtered, newest of each tier first; static without a key; rejects a bad key', async () => {
  const list = await ai().listModels('api')
  expect(list.map(m => m.id)).toEqual(['claude-opus-5-6', 'claude-sonnet-5-6', 'claude-haiku-5-5', 'claude-opus-5-5'])
  expect(list[0]).toMatchObject({ recommended: true, inputPrice: 4, outputPrice: 20 })
  expect((await ai({ chatgpt: noChatGpt, getApiKey: async () => undefined }).listModels('api')).map(m => m.id)).toContain('claude-fable-5-2')
  await expect(ai().listModels('api', 'nonsense')).rejects.toThrow(/did not accept the API key/)
  expect((await ai({ chatgpt: noChatGpt, getApiKey: async () => 'nonsense' }).listModels('api')).length).toBe(4)
})
