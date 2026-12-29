import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { Runner } from '../src/main/app/runner'
import { Store } from '../src/main/app/store'
import type { Ai, JobContext, PageBrowser, Publisher } from '../src/main/contracts'
import type { AppEvent } from '../src/shared/types'

let root: string, store: Store, runner: Runner, events: AppEvent[], id: string
let calls: string[]
let build: (ctx: JobContext) => Promise<void>
let publish: () => Promise<void>
const usage = { inputTokens: 1, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0.5 }
const put = async (ctx: JobContext, text: string) => { await mkdir(join(ctx.dir, 'site'), { recursive: true }); await writeFile(join(ctx.dir, 'site/index.html'), text) }
const home = () => readFile(join(store.siteDir(id), 'index.html'), 'utf8')
const statuses = async () => Object.values((await store.get(id)).stages).map((s) => s.status).join(' ')
const hang = (ctx: JobContext) => new Promise<never>((_, reject) => {
  const stop = () => reject(new Error('socket closed'))
  if (ctx.signal.aborted) stop(); else ctx.signal.addEventListener('abort', stop) // the test may stop it before it gets here
})
const until = async (test: () => boolean) => { while (!test()) await new Promise((r) => setTimeout(r, 5)) }

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'curbpeal-'))
  events = []; calls = []
  build = (ctx) => put(ctx, 'v1')
  publish = async () => {}
  store = new Store(root, (project) => events.push({ type: 'project', project }))
  const ai = {
    review: async (ctx: JobContext) => { calls.push('review'); ctx.addUsage(usage); ctx.log('info', 'Looking'); return { summary: 'r' } },
    plan: async (ctx: JobContext) => { calls.push('plan'); ctx.addUsage(usage); return { headline: 'p' } },
    build: async (ctx: JobContext) => { calls.push('build'); await build(ctx); return { summary: 's' } },
    revise: async (ctx: JobContext, history: unknown[], m: string) => { calls.push(`revise:${history.length}`); await build(ctx); return { reply: `Did ${m}` } }
  } as unknown as Ai
  const golive = { domain: 'a.com', host: 'vercel', status: 'waiting-dns' }
  const publisher = {
    deploy: async () => { await publish(); return { url: 'https://x' } },
    prepareGoLive: async () => ({ golive, deployment: { url: 'https://y' } }),
    checkGoLive: async () => ({ ...golive, status: 'live' })
  } as unknown as Publisher
  runner = new Runner({ store, ai, publisher, browser: {} as PageBrowser, emit: (e) => events.push(e), capture: async () => { calls.push('capture'); return { pages: [] } as never } })
  id = (await store.create({ sourceUrl: 'a.com', engine: 'api', model: 'm', effort: 'low', pauseAfterPlan: false })).id
})
afterEach(async () => { await runner.stopAll(); await rm(root, { recursive: true, force: true }) })
const run = async (from: Parameters<Runner['start']>[1]) => { await runner.start(id, from); await runner.idle(id) }

it('runs every stage and saves outputs, usage and a version', async () => {
  await run('capture')
  expect(calls).toEqual(['capture', 'review', 'plan', 'build'])
  expect(await statuses()).toBe('done done done done idle idle')
  expect(await store.read(id, 'plan')).toEqual({ headline: 'p' })
  const p = await store.get(id)
  expect(p).toMatchObject({ currentVersion: 'v1', usage: { inputTokens: 2, costUsd: 1 } })
  expect((await store.log(id)).map((l) => l.message)).toContain('Looking')
  expect((await readdir(store.dir(id))).some((f) => f.startsWith('.site'))).toBe(false)
})
it('pauses after the plan, then builds without pausing', async () => {
  await store.patch(id, { pauseAfterPlan: true })
  await run('capture')
  expect(await statuses()).toBe('done done done idle idle idle')
  await run('build')
  expect(await statuses()).toBe('done done done done idle idle')
})
it('explains a missing earlier step and frees the lock', async () => {
  await expect(runner.start(id, 'plan')).rejects.toThrow(/captured/)
  expect(runner.isBusy()).toBe(false)
  expect(await statuses()).toBe('idle idle idle idle idle idle')
})
it('allows one job per project', async () => {
  build = hang
  await runner.start(id, 'capture')
  await expect(runner.start(id, 'capture')).rejects.toThrow(/already/)
  await expect(runner.deploy(id, {} as never)).rejects.toThrow(/already/)
})
it('stops back to idle, keeps earlier stages and restores the site', async () => {
  await run('capture')
  build = async (ctx) => { await put(ctx, 'half'); await hang(ctx) }
  calls = []
  await runner.start(id, 'build')
  await until(() => calls.includes('build'))
  await runner.stop(id)
  expect(await statuses()).toBe('done done done idle idle idle')
  expect(await home()).toBe('v1')
  expect((await store.get(id)).versions).toHaveLength(1)
})
it('restores the site when a rebuild fails', async () => {
  await run('capture')
  build = async (ctx) => { await put(ctx, 'half'); await writeFile(join(ctx.dir, 'site/extra.html'), ''); throw new Error('Out of credit') }
  await run('build')
  expect((await store.get(id)).stages.build).toMatchObject({ status: 'error', error: 'Out of credit' })
  expect(await home()).toBe('v1')
  expect(await readdir(store.siteDir(id))).toEqual(['index.html'])
})
it('fails a build that leaves no home page', async () => {
  build = async () => {}
  await run('capture')
  expect((await store.get(id)).stages.build.error).toMatch(/home page/)
})
it('revises with chat history, and a failed change leaves site and stage alone', async () => {
  await run('capture')
  build = (ctx) => put(ctx, 'v2')
  await runner.revise(id, 'bigger logo'); await runner.idle(id)
  expect(await home()).toBe('v2')
  expect(await store.chat(id)).toMatchObject([{ role: 'user', text: 'bigger logo' }, { role: 'assistant', text: 'Did bigger logo', versionId: 'v2' }])
  build = async (ctx) => { await put(ctx, 'half'); throw new Error('Nope') }
  await runner.revise(id, 'again'); await runner.idle(id)
  expect(calls.at(-1)).toBe('revise:2')
  expect(await home()).toBe('v2')
  expect(await statuses()).toBe('done done done done idle idle')
  expect((await store.chat(id)).at(-1)!.text).toMatch(/Nope[^]*unchanged/)
})
it('publishes and goes live through the lock', async () => {
  await expect(runner.deploy(id, {} as never)).rejects.toThrow(/Build it first/)
  await run('capture')
  await runner.deploy(id, {} as never)
  expect((await store.get(id)).deployment?.url).toBe('https://x')
  publish = async () => { throw new Error('Token expired') }
  await expect(runner.deploy(id, {} as never)).rejects.toThrow('Token expired')
  expect((await store.get(id)).stages.publish).toMatchObject({ status: 'error', error: 'Token expired' })
  await runner.prepareGoLive(id, 'a.com')
  expect(await statuses()).toBe('done done done done done idle')
  await runner.checkGoLive(id)
  expect(await statuses()).toBe('done done done done done done')
})
