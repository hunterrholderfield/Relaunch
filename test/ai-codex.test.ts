import { promises as fs } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { createAi } from '../src/main/ai'
import { fakeBrowser, makeJob } from './helpers/ai-fixtures'

// A stand-in for the `codex` command, printing the events the real 0.180 prints. Never the real one.
const FAKE = String.raw`#!${process.execPath}
const fs = require('fs'), path = require('path'), args = process.argv.slice(2), mode = process.env.FAKE_MODE
if (args[0] === '--version') { console.log('codex-cli 0.180.0'); process.exit(0) }
if (args[0] === 'login') { if (args[1] === 'status') { console.error(mode === 'signed-out' ? 'Not logged in' : 'Logged in using ChatGPT'); process.exit(mode === 'signed-out' ? 1 : 0) } if (mode === 'hang') return setInterval(() => {}, 1000); process.exit(0) }
if (args[0] === 'debug') { console.log(JSON.stringify({ models: ['gpt-6.3-astra', 'gpt-6.2-sol', 'gpt-5.5'].map(slug => ({ slug, visibility: 'list', input_modalities: ['text', 'image'] })) })); process.exit(0) }
const out = o => console.log(JSON.stringify(o))
let prompt = ''
process.stdin.on('data', d => prompt += d).on('end', () => {
  const images = args.flatMap((a, i) => a === '-i' ? [fs.statSync(args[i + 1]).size] : [])
  fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ args, prompt, images, cwd: process.cwd(), key: process.env.OPENAI_API_KEY }) + '\n')
  out({ type: 'thread.started', thread_id: 't1' }); out({ type: 'turn.started' })
  if (mode === 'signed-out') { out({ type: 'error', message: 'Reconnecting... 1/5 (unexpected status 401 Unauthorized)' }); out({ type: 'turn.failed', error: { message: 'unexpected status 401 Unauthorized' } }); process.exit(1) }
  const resumed = args.includes('resume')
  const say = text => out({ type: 'item.completed', item: { id: 'i', type: 'agent_message', text } })
  if (args.includes('--output-schema')) { JSON.parse(fs.readFileSync(args[args.indexOf('--output-schema') + 1])); say(process.env.FAKE_JSON) }
  else {
    if (!resumed) { fs.writeFileSync('index.html', '<h1>Oak</h1><img src="assets/workshop.png">'); fs.writeFileSync('evil.sh', 'rm'); out({ type: 'item.completed', item: { id: 'f', type: 'file_change', status: 'completed', changes: [{ path: path.resolve('index.html'), kind: 'add' }] } }) }
    say(resumed ? 'Polished summary' : 'First summary')
  }
  const k = resumed ? 2 : 1
  out({ type: 'turn.completed', usage: { input_tokens: 100 * k, cached_input_tokens: 40 * k, cache_write_input_tokens: 0, output_tokens: 20 * k } })
})
`
let job: Awaited<ReturnType<typeof makeJob>>, tools: string
const keys = ['CURBPEAL_CODEX_PATH', 'FAKE_LOG', 'FAKE_MODE', 'FAKE_JSON'] as const
const ai = createAi({ getApiKey: async () => undefined, browser: fakeBrowser().browser, previewUrl: async () => 'http://127.0.0.1:1/' })
const calls = async () => (await fs.readFile(process.env.FAKE_LOG!, 'utf8')).trim().split('\n').map(l => JSON.parse(l))
const review = { summary: 's', business: { name: 'Oak', industry: 'i', location: null, audience: 'a', offer: 'o', goal: 'g' }, scores: Object.fromEntries(['design', 'content', 'mobile', 'speed', 'seo', 'accessibility', 'conversion', 'trust'].map(k => [k, { score: 40, note: 'n' }])), findings: [{ title: 't', detail: 'd', impact: 'high', page: null, fix: 'f' }], keep: [], facts: [] }
const plan: any = { headline: 'h', strategy: 's', design: { colors: [] }, pages: [{ file: 'index.html', title: 'Home', purpose: '', replaces: ['/'], sections: [] }], improvements: [], openQuestions: [] }

beforeEach(async () => {
  job = await makeJob({ engine: 'codex', model: 'gpt-6.2-sol' })
  tools = `${job.dir}-bin`
  await fs.mkdir(tools)
  await fs.writeFile(path.join(tools, 'codex'), FAKE, { mode: 0o755 })
  Object.assign(process.env, { CURBPEAL_CODEX_PATH: path.join(tools, 'codex'), FAKE_LOG: path.join(tools, 'log'), FAKE_JSON: JSON.stringify(review) })
})
afterEach(async () => { for (const k of keys) delete process.env[k]; await fs.rm(tools, { recursive: true, force: true }); await job.clean() })
const unix = test.skipIf(process.platform === 'win32')

unix('finds Codex, its sign-in and its models', async () => {
  expect(await ai.detectCli('codex')).toEqual({ found: true, version: '0.180.0', signedIn: true })
  const list = await ai.listModels('codex')
  expect(list.map(m => m.id)).toEqual(['gpt-6.2-sol', 'gpt-6.3-astra'])
  expect(list[0]).not.toHaveProperty('inputPrice') // a plan is not billed per token
  process.env.FAKE_MODE = 'signed-out'
  expect(await ai.detectCli('codex')).toMatchObject({ found: true, signedIn: false })
  await expect(ai.review(job.ctx, job.capture)).rejects.toThrow(/not signed in to ChatGPT/)
})

unix('sign-in runs OpenAI\'s own program and can be cancelled', async () => {
  await ai.signInChatGPT(new AbortController().signal)
  process.env.FAKE_MODE = 'signed-out'
  await expect(ai.signInChatGPT(new AbortController().signal)).rejects.toThrow(/did not finish/)
  process.env.FAKE_MODE = 'hang'
  const stop = new AbortController()
  setTimeout(() => stop.abort(), 300)
  await expect(ai.signInChatGPT(stop.signal)).rejects.toThrow('Sign-in cancelled.')
})

unix('review is read-only and sees the screenshots', async () => {
  const r = await ai.review(job.ctx, job.capture)
  expect(r.business.name).toBe('Oak')
  const [c] = await calls()
  expect(c.args[c.args.indexOf('-s') + 1]).toBe('read-only')
  expect(c.args).toEqual(expect.arrayContaining(['--ignore-user-config', '--ephemeral', 'approval_policy="never"']))
  expect(c.images.length).toBeGreaterThan(0)
  expect(c.prompt).toContain('1. Current home page, desktop')
  expect(c.args.join(' ')).not.toContain('Whitby') // nothing from the website on the command line
})

unix('build may only write inside site, and counts running totals once', async () => {
  const { summary } = await ai.build(job.ctx, job.capture, review as any, plan)
  expect(summary).toBe('Polished summary')
  const runs = await calls()
  expect(runs[0].cwd).toBe(path.join(job.dir, 'site'))
  expect(runs[0].args[runs[0].args.indexOf('-s') + 1]).toBe('workspace-write')
  expect(runs[0].prompt).toContain('only place you can write')
  expect(runs[0].prompt).toContain('\nassets/workshop.png')
  expect(runs[1].args.slice(runs[1].args.indexOf('resume'))[1]).toBe('t1')
  expect(runs[1].images.length).toBeGreaterThan(0)
  expect(await fs.readdir(path.join(job.dir, 'site'))).toEqual(['assets', 'index.html'])
  expect(job.usage.slice(0, 2).map(u => [u.inputTokens, u.cacheReadTokens, u.outputTokens])).toEqual([[60, 40, 20], [60, 40, 20]])
  expect(job.logs).toContain('Writing index.html')
})
