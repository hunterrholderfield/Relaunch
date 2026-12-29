import { createHash } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import type { AppEvent, ChatMessage, Deployment, GoLive, LogEntry, Plan, Project, PublishOptions, Stage, StageState } from '../../shared/types'
import type { Ai, CaptureSite, JobContext, PageBrowser, Publisher } from '../contracts'
import { friendlyError } from './errors'
import type { Store } from './store'

export type RunStage = Exclude<Stage, 'publish' | 'golive'>
const PIPELINE: RunStage[] = ['capture', 'review', 'plan', 'build']
const NAMES: Record<Stage, string> = { capture: 'Capture', review: 'Review', plan: 'Plan', build: 'Build', publish: 'Publish', golive: 'Go live' }
const MISSING = {
  capture: "The current website hasn't been captured yet. Run the capture step first.",
  review: "The current website hasn't been reviewed yet. Run the review step first.",
  plan: "There's no plan yet. Run the plan step first."
}
const NO_SITE = 'There is no new website yet. Build it first.'

export interface RunnerDeps { store: Store; capture: CaptureSite; ai: Ai; publisher: Publisher; browser: PageBrowser; emit(e: AppEvent): void }
interface Job { abort: AbortController; done: Promise<void>; end(): void }

/** Decides what runs when. One job per project; every job ends with the project in a sound state. */
export class Runner {
  private jobs = new Map<string, Job>()
  constructor(private d: RunnerDeps) {}

  isBusy(id?: string) { return id === undefined ? this.jobs.size > 0 : this.jobs.has(id) }
  /** Resolves when the project has no job. */
  async idle(id: string) { await this.jobs.get(id)?.done }

  async stop(id: string): Promise<void> {
    const job = this.jobs.get(id)
    if (!job) return
    job.abort.abort()
    // Don't hang the button if a step is slow to let go; its state updates when it does.
    let timer: NodeJS.Timeout | undefined
    await Promise.race([job.done, new Promise((r) => { timer = setTimeout(r, 5000) })])
    clearTimeout(timer)
  }
  async stopAll() { await Promise.all([...this.jobs.keys()].map((id) => this.stop(id))) }

  private begin(id: string): Job {
    if (this.jobs.has(id)) throw new Error('This project is already working on something. Wait for it to finish or stop it first.')
    let resolve!: () => void
    const done = new Promise<void>((r) => { resolve = r })
    const job: Job = { abort: new AbortController(), done, end: () => { this.jobs.delete(id); resolve() } }
    this.jobs.set(id, job)
    return job
  }
  /** Holds the project's lock for the whole of `work`. */
  async exclusive<T>(id: string, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const job = this.begin(id)
    try { return await work(job.abort.signal) } finally { job.end() }
  }
  /** Runs `prepare` for the caller to await (and see errors from), then `work` in the background. */
  private async background<T>(id: string, prepare: () => Promise<T>, work: (signal: AbortSignal, prepared: T) => Promise<void>) {
    const job = this.begin(id)
    let prepared: T
    try { prepared = await prepare() } catch (e) { job.end(); throw e }
    void work(job.abort.signal, prepared).catch((e) => console.error('Job failed', e)).finally(job.end)
  }

  private context(project: Project, stage: Stage, signal: AbortSignal) {
    const { store, emit } = this.d
    const id = project.id
    const pending = new Set<Promise<unknown>>()
    const track = (p: Promise<unknown>) => {
      const q = p.catch((e) => console.error('Could not save progress', e)).finally(() => pending.delete(q))
      pending.add(q)
    }
    const ctx: JobContext = {
      project, dir: store.dir(id), signal,
      log: (level, message) => track(this.log(id, stage, level, message)),
      stream: (text) => emit({ type: 'stream', projectId: id, stage, text }),
      addUsage: (u) => track(store.update(id, (p) => {
        for (const k of Object.keys(p.usage) as (keyof typeof p.usage)[]) p.usage[k] += Number(u[k]) || 0
      })),
      siteChanged: () => emit({ type: 'site-changed', projectId: id })
    }
    return { ctx, flush: async () => { while (pending.size) await Promise.all(pending) } }
  }
  private log(id: string, stage: Stage, level: LogEntry['level'], message: string) {
    const entry: LogEntry = { at: new Date().toISOString(), stage, level, message }
    this.d.emit({ type: 'log', projectId: id, entry })
    return this.d.store.appendLog(id, entry)
  }
  private setStage(id: string, stage: Stage, state: StageState) { return this.d.store.update(id, (p) => { p.stages[stage] = state }) }

  // ── capture → review → plan → build ──
  start(id: string, from: RunStage): Promise<void> {
    const { store } = this.d
    return this.background(id, async () => {
      const first = PIPELINE.indexOf(from)
      if (first < 0) throw new Error("That step doesn't exist.")
      await store.get(id)
      for (const s of ['capture', 'review', 'plan'] as const) {
        if (PIPELINE.indexOf(s) < first && !await store.read(id, s)) throw new Error(MISSING[s])
      }
      await store.update(id, (p) => {
        for (const s of PIPELINE.slice(first)) p.stages[s] = { status: 'idle' }
        p.stages[from] = { status: 'running', startedAt: now() }
      })
    }, async (signal) => {
      for (const stage of PIPELINE.slice(PIPELINE.indexOf(from))) {
        if (!await this.runStage(id, stage, signal)) return
        if (stage === 'plan' && (await store.get(id)).pauseAfterPlan) return
      }
    })
  }

  /** true if it finished and the next stage may start. */
  private async runStage(id: string, stage: RunStage, signal: AbortSignal): Promise<boolean> {
    const { store, ai } = this.d
    const startedAt = now()
    const project = await this.setStage(id, stage, { status: 'running', startedAt })
    const { ctx, flush } = this.context(project, stage, signal)
    const need = async <K extends keyof typeof MISSING>(k: K) => {
      const v = await store.read(id, k)
      if (!v) throw new Error(MISSING[k])
      return v
    }
    try {
      signal.throwIfAborted()
      if (stage === 'capture') {
        const out = await this.d.capture(ctx, this.d.browser)
        signal.throwIfAborted()
        await store.write(id, 'capture', out)
      } else if (stage === 'review') {
        const out = await ai.review(ctx, await need('capture'))
        signal.throwIfAborted()
        await store.write(id, 'review', out)
      } else if (stage === 'plan') {
        const out = await ai.plan(ctx, await need('capture'), await need('review'))
        signal.throwIfAborted()
        await store.write(id, 'plan', out)
      } else {
        const [capture, review, plan] = [await need('capture'), await need('review'), await need('plan')]
        await this.changeSite(id, signal, () => ai.build(ctx, capture, review, plan), () => (project.versions.length ? 'Rebuilt from the plan' : 'First build'))
      }
      await flush()
      await this.log(id, stage, 'success', `${NAMES[stage]} finished.`)
      await this.setStage(id, stage, { status: 'done', startedAt, finishedAt: now() })
      return true
    } catch (e) {
      await flush()
      if (signal.aborted) {
        await this.log(id, stage, 'info', `${NAMES[stage]} stopped.`)
        await this.setStage(id, stage, { status: 'idle' })
      } else {
        const error = friendlyError(e)
        await this.log(id, stage, 'error', error)
        await this.setStage(id, stage, { status: 'error', startedAt, finishedAt: now(), error })
      }
      return false
    }
  }

  /** Lets `work` change site/ and saves a version. If it fails or is stopped, the old site comes back untouched. */
  private async changeSite<T>(id: string, signal: AbortSignal, work: () => Promise<T>, label: (r: T) => string) {
    const { store, emit } = this.d
    const siteDir = join(store.dir(id), 'site')
    const before = await fingerprint(siteDir)
    const snapshot = await store.snapshotSite(id)
    try {
      signal.throwIfAborted()
      const result = await work()
      signal.throwIfAborted()
      if (!await store.hasSite(id)) throw new Error('The build ended without a home page. Please try again.')
      // A question in the chat changes nothing, so it is not a new version.
      const same = before !== undefined && before === await fingerprint(siteDir)
      const version = same ? undefined : await store.createVersion(id, label(result))
      await snapshot.discard().catch((e) => console.error('Could not remove the backup', e))
      emit({ type: 'site-changed', projectId: id })
      return { result, version }
    } catch (e) {
      await snapshot.restore()
      emit({ type: 'site-changed', projectId: id })
      throw e
    }
  }

  revise(id: string, message: string): Promise<void> {
    const { store, ai } = this.d
    const text = String(message ?? '').trim()
    return this.background(id, async () => {
      if (!text) throw new Error('Describe the change you want first.')
      if (!await store.hasSite(id)) throw new Error(NO_SITE)
      const history: ChatMessage[] = await store.chat(id)
      const before = (await store.get(id)).stages.build
      await store.appendChat(id, { role: 'user', text })
      await this.setStage(id, 'build', { status: 'running', startedAt: now() })
      return { history, before }
    }, async (signal, { history, before }) => {
      const { ctx, flush } = this.context(await store.get(id), 'build', signal)
      try {
        const { result, version } = await this.changeSite(id, signal, () => ai.revise(ctx, history, text), () => text)
        await flush()
        await store.appendChat(id, { role: 'assistant', text: result.reply, versionId: version?.id })
        await this.setStage(id, 'build', { status: 'done', startedAt: before.startedAt, finishedAt: now() })
      } catch (e) {
        await flush()
        const why = signal.aborted ? 'Stopped.' : friendlyError(e)
        await this.log(id, 'build', signal.aborted ? 'info' : 'error', why)
        await store.appendChat(id, { role: 'assistant', text: `${why}\n\nYour website is unchanged.` })
        // The site is as it was, so the stage is too.
        await this.setStage(id, 'build', before)
      }
    })
  }

  restoreVersion(id: string, versionId: string): Promise<Project> {
    return this.exclusive(id, async () => {
      const p = await this.d.store.restoreVersion(id, versionId)
      this.d.emit({ type: 'site-changed', projectId: id })
      return p
    })
  }

  savePlan(id: string, plan: Plan): Promise<void> {
    if (!plan || typeof plan !== 'object' || !Array.isArray(plan.pages) || !plan.pages.length || !plan.design) {
      return Promise.reject(new Error('The plan needs at least one page.'))
    }
    return this.exclusive(id, async () => {
      await this.d.store.get(id)
      await this.d.store.write(id, 'plan', plan)
    })
  }

  // ── publish & go live ──
  private online<T>(id: string, stage: 'publish' | 'golive', work: (ctx: JobContext) => Promise<T>, save: (p: Project, r: T, done: StageState) => void): Promise<T> {
    const { store } = this.d
    return this.exclusive(id, async (signal) => {
      const before = await store.get(id)
      if (!await store.hasSite(id)) throw new Error(NO_SITE)
      const startedAt = now()
      const { ctx, flush } = this.context(await this.setStage(id, stage, { status: 'running', startedAt }), stage, signal)
      try {
        const result = await work(ctx)
        await flush()
        // Even if stopped a moment ago, it is online now: record that.
        await store.update(id, (p) => save(p, result, { status: 'done', startedAt, finishedAt: now() }))
        return result
      } catch (e) {
        await flush()
        if (signal.aborted) {
          await this.log(id, stage, 'info', `${NAMES[stage]} stopped.`)
          await this.setStage(id, stage, before.stages[stage])
          throw new Error('Stopped.')
        }
        const error = friendlyError(e)
        await this.log(id, stage, 'error', error)
        await this.setStage(id, stage, { status: 'error', startedAt, finishedAt: now(), error })
        throw e
      }
    })
  }

  deploy(id: string, options: PublishOptions): Promise<Deployment> {
    return this.online(id, 'publish', (ctx) => this.d.publisher.deploy(ctx, options), (p, deployment, done) => {
      p.deployment = deployment
      p.stages.publish = done
    })
  }

  async prepareGoLive(id: string, domain: string): Promise<GoLive> {
    const r = await this.online(id, 'golive', (ctx) => this.d.publisher.prepareGoLive(ctx, domain), (p, { golive, deployment }, done) => {
      p.golive = golive
      p.deployment = deployment
      p.stages.publish = done
      p.stages.golive = goLiveStage(golive, done)
    })
    return r.golive
  }

  async checkGoLive(id: string): Promise<GoLive> {
    const { store, publisher } = this.d
    const project = await store.get(id)
    if (!project.golive) throw new Error('Enter the domain and prepare it first.')
    const golive = await publisher.checkGoLive(project)
    await store.update(id, (p) => {
      // Ignore the answer if the domain was prepared again meanwhile.
      if (p.stages.golive.status === 'running' || p.golive?.domain !== golive.domain || p.golive.host !== golive.host) return
      p.golive = golive
      p.stages.golive = goLiveStage(golive, { startedAt: p.stages.golive.startedAt, status: 'done', finishedAt: p.stages.golive.finishedAt ?? now() })
    })
    return golive
  }
}

/** Hash of every path and byte in a folder; undefined if it does not exist. */
async function fingerprint(dir: string): Promise<string | undefined> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true }).catch(() => undefined)
  if (!entries) return undefined
  const hash = createHash('sha256')
  for (const file of entries.filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name)).sort()) hash.update(relative(dir, file)).update('\0').update(await readFile(file))
  return hash.digest('hex')
}

const now = () => new Date().toISOString()
/** "done" means the domain really serves the new site, not just that the DNS records were worked out. */
const goLiveStage = (g: GoLive, done: StageState): StageState => (g.status === 'live' ? done : { status: 'idle', startedAt: done.startedAt })
