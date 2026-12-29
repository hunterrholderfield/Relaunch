import { promises as fs } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { createAi } from '../src/main/ai'
import { resolveShim } from '../src/main/ai/cli'
import { fakeBrowser, makeJob } from './helpers/ai-fixtures'

// A stand-in for the `claude` command. Never the real one.
const FAKE = String.raw`#!${process.execPath}
const fs = require('fs'), path = require('path'), args = process.argv.slice(2)
if (args[0] === '--version') { console.log('2.1.300 (Claude Code)'); process.exit(0) }
if (args[0] === 'auth') {
  if (args[1] === 'status') console.log(JSON.stringify({ loggedIn: process.env.FAKE_MODE !== 'signed-out' }))
  else if (process.env.FAKE_MODE === 'hang') return setInterval(() => {}, 1000)
  else console.log('https://claude.ai/oauth/secret-link')
  process.exit(0)
}
const out = o => console.log(JSON.stringify({ session_id: 's1', ...o }))
const val = f => args[args.indexOf(f) + 1]
let prompt = ''
process.stdin.on('data', d => prompt += d).on('end', () => {
  fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ args, key: process.env.ANTHROPIC_API_KEY, prompt, cwd: process.cwd(), system: fs.readFileSync(val('--append-system-prompt-file'), 'utf8') }) + '\n')
  const mode = process.env.FAKE_MODE
  out({ type: 'system', subtype: 'init' })
  if (mode === 'hang') return setInterval(() => {}, 1000)
  if (mode === 'signed-out') { out({ type: 'assistant', error: 'authentication_failed', message: { content: [] } }); out({ type: 'result', subtype: 'success', is_error: true, result: 'Please run /login', total_cost_usd: 0, usage: {} }); process.exit(1) }
  if (mode === 'old') { console.error("error: unknown option '--tools'"); process.exit(1) }
  const usage = { input_tokens: 10, output_tokens: 20, cache_read_input_tokens: 30, cache_creation_input_tokens: 40 }
  if (args.includes('--json-schema')) { out({ type: 'result', subtype: 'success', is_error: false, result: '', structured_output: JSON.parse(process.env.FAKE_JSON), total_cost_usd: 0.5, usage }); return }
  const write = (f, c) => { out({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Write', input: { file_path: path.resolve(f) } }] } }); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, c) }
  const resumed = args.includes('--resume')
  if (!resumed) { write('site/index.html', '<h1>Oak</h1><img src="assets/workshop.png">'); write('site/evil.sh', 'rm') }
  out({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'working ' } } })
  out({ type: 'result', subtype: 'success', is_error: false, result: resumed ? 'Polished summary' : 'First summary', total_cost_usd: resumed ? 1.5 : 1, usage })
})
`
let job: Awaited<ReturnType<typeof makeJob>>, tools: string
const keys = ['CURBPEAL_CLAUDE_PATH', 'FAKE_LOG', 'FAKE_MODE', 'FAKE_JSON'] as const
const fake = fakeBrowser()
const ai = createAi({ getApiKey: async () => undefined, browser: fake.browser, previewUrl: async () => 'http://127.0.0.1:1/' })
const calls = async () => (await fs.readFile(process.env.FAKE_LOG!, 'utf8')).trim().split('\n').map(l => JSON.parse(l))
const review = { summary: 's', business: { name: 'Oak', industry: 'i', location: null, audience: 'a', offer: 'o', goal: 'g' }, scores: Object.fromEntries(['design', 'content', 'mobile', 'speed', 'seo', 'accessibility', 'conversion', 'trust'].map(k => [k, { score: 140, note: 'n' }])), findings: [{ title: 't', detail: 'd', impact: 'high', page: null, fix: 'f' }], keep: [], facts: [] }
const plan: any = { headline: 'h', strategy: 's', design: { colors: [] }, pages: [{ file: 'index.html', title: 'Home', purpose: '', replaces: ['/'], sections: [] }], improvements: [], openQuestions: [] }

beforeEach(async () => {
  job = await makeJob({ engine: 'claude-code', model: 'claude-sonnet-5-6' })
  tools = path.join(job.dir, '..', `${path.basename(job.dir)}-bin`)
  await fs.mkdir(tools)
  await fs.writeFile(path.join(tools, 'claude'), FAKE, { mode: 0o755 })
  Object.assign(process.env, { CURBPEAL_CLAUDE_PATH: path.join(tools, 'claude'), FAKE_LOG: path.join(tools, 'log'), FAKE_JSON: JSON.stringify(review) })
})
afterEach(async () => { for (const k of keys) delete process.env[k]; await fs.rm(tools, { recursive: true, force: true }); await job.clean() })

// The stand-in is a script with a #! line, which Windows cannot start directly.
const unix = test.skipIf(process.platform === 'win32')

unix('finds the version and lists models without a key', async () => {
  expect(await ai.detectCli('claude-code')).toEqual({ found: true, version: '2.1.300', signedIn: true })
  expect((await ai.listModels('claude-code')).find(m => m.recommended)?.id).toBe('claude-opus-5-6')
  process.env.CURBPEAL_CLAUDE_PATH = path.join(tools, 'missing')
  expect(await ai.detectCli('claude-code')).toEqual({ found: false })
})

unix('review runs read-only, with the prompt on stdin and tools locked down', async () => {
  const r = await ai.review(job.ctx, job.capture)
  expect(r.scores.design.score).toBe(100)
  expect(r.business).not.toHaveProperty('location')
  const [c] = await calls()
  const after = (f: string) => c.args[c.args.indexOf(f) + 1]
  expect(c.cwd).toBe(job.dir)
  expect(after('--tools')).toBe('Read')
  expect(after('--permission-mode')).toBe('dontAsk')
  expect(after('--model')).toBe('claude-sonnet-5-6')
  expect(after('--effort')).toBe('high')
  expect(c.args).toContain('--strict-mcp-config')
  expect(c.args).not.toContain('--allowedTools')
  expect(c.args.join(' ')).not.toContain('Whitby') // nothing from the website on the command line
  expect(c.prompt).toContain('capture/screens/home.png')
  expect(job.usage).toEqual([{ inputTokens: 10, outputTokens: 20, cacheReadTokens: 30, cacheWriteTokens: 40, costUsd: 0.5 }])
})

unix('build renders, hands back results, cleans up and counts resumed cost once', async () => {
  const { summary } = await ai.build(job.ctx, job.capture, review as any, plan)
  expect(summary).toBe('Polished summary')
  const runs = await calls()
  expect(runs).toHaveLength(4) // first draft plus three rounds, because the stand-in never fixes the errors
  expect(runs[0].args).toContain('Edit(./site/**)')
  expect(runs[0].args).not.toContain('--no-session-persistence')
  expect(runs[1].args[runs[1].args.indexOf('--resume') + 1]).toBe('s1')
  expect(runs[1].prompt).toMatch(/review-shots\/index-html-desktop-1\.jpg[\s\S]*ERROR/)
  expect(await fs.readdir(path.join(job.dir, 'site'))).toEqual(['assets', 'index.html'])
  expect(await fs.readdir(path.join(job.dir, 'site/assets'))).toEqual(['workshop.png'])
  await expect(fs.stat(path.join(job.dir, 'review-shots'))).rejects.toThrow()
  expect(job.usage.reduce((n, u) => n + u.costUsd, 0)).toBeCloseTo(1.5)
  expect(job.logs).toContain('Writing index.html')
  expect(job.streamed()).toContain('working')
})

unix('problems are explained', async () => {
  process.env.FAKE_MODE = 'signed-out'
  await expect(ai.review(job.ctx, job.capture)).rejects.toThrow(/not signed in/)
  process.env.FAKE_MODE = 'old'
  await expect(ai.review(job.ctx, job.capture)).rejects.toThrow(/too old/)
})

unix('stopping ends the process', async () => {
  process.env.FAKE_MODE = 'hang'
  const run = ai.review(job.ctx, job.capture)
  setTimeout(() => job.abort.abort(), 400)
  await expect(run).rejects.toMatchObject({ name: 'AbortError' })
})

unix('sign-in runs the vendor program and can be cancelled', async () => {
  await ai.signIn('claude-code', new AbortController().signal)
  process.env.FAKE_MODE = 'signed-out'
  expect(await ai.detectCli('claude-code')).toMatchObject({ found: true, signedIn: false })
  await expect(ai.signIn('claude-code', new AbortController().signal)).rejects.toThrow(/did not finish/)
  process.env.FAKE_MODE = 'hang'
  const stop = new AbortController()
  setTimeout(() => stop.abort(), 300)
  await expect(ai.signIn('claude-code', stop.signal)).rejects.toThrow('Sign-in cancelled.')
})

unix('a key in the environment is not used instead of the sign-in', async () => {
  const before = process.env.ANTHROPIC_API_KEY
  process.env.ANTHROPIC_API_KEY = 'sk-ant-stray'
  try { await ai.review(job.ctx, job.capture) } finally { if (before === undefined) delete process.env.ANTHROPIC_API_KEY; else process.env.ANTHROPIC_API_KEY = before }
  expect((await calls())[0].key).toBeUndefined()
})

test('Windows npm shims resolve to the real program', async () => {
  const exe = path.join(tools, 'node_modules/@anthropic-ai/claude-code/bin/claude.exe')
  await fs.mkdir(path.dirname(exe), { recursive: true })
  await fs.writeFile(exe, '')
  await fs.writeFile(path.join(tools, 'claude.cmd'), '@ECHO off\r\nCALL :find_dp0\r\n"%dp0%\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe"   %*\r\n')
  expect(await resolveShim(path.join(tools, 'claude.cmd'))).toEqual({ file: exe, args: [] })
})
