import { randomBytes } from 'node:crypto'
import { appendFile, mkdir, readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { mediaUrl } from '../../shared/ipc'
import { ENGINES } from '../../shared/types'
import type {
  Capture, ChatMessage, LogEntry, NewProjectInput, Plan, Project, ProjectSummary, Review, SiteVersion, Stage, StageState
} from '../../shared/types'
import { copyDir, exists, listFiles, removeDir, renameRetry, writeAtomic } from './files'

export const STAGES: Stage[] = ['capture', 'review', 'plan', 'build', 'publish', 'golive']
const ID = /^[a-z0-9](?:[a-z0-9-]{0,60}[a-z0-9])?$/
const BACKUP = '.site-backup-'
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max']
const NOT_FOUND = "That project couldn't be found. It may have been moved or deleted."
interface Outputs { capture: Capture; review: Review; plan: Plan }

/** Cleans up what a person types into an absolute http(s) URL, or throws a plain-language error. */
export function normaliseUrl(input: string): string {
  let text = String(input ?? '').trim()
  if (!text) throw new Error('Enter the address of the website, for example example.com.')
  if (!/^https?:\/\//i.test(text)) {
    if (/^[a-z][a-z0-9+.-]*:(?!\d)/i.test(text)) throw new Error('Only web addresses that start with http:// or https:// can be used.')
    text = text.replace(/^\/+/, '')
    text = (/^localhost(?:[:/]|$)/i.test(text) ? 'http://' : 'https://') + text
  }
  const bad = () => new Error(`"${String(input).trim().slice(0, 100)}" doesn't look like a web address. Try something like example.com.`)
  let url: URL
  try { url = new URL(text) } catch { throw bad() }
  const host = url.hostname.replace(/\.$/, '')
  if (host !== 'localhost' && !/[^.]\.[^.]/.test(host)) throw bad()
  url.hostname = host
  url.username = ''; url.password = ''; url.hash = ''
  return url.href
}

const slugify = (s: string) =>
  s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40).replace(/^-+|-+$/g, '') || 'website'

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** Accepts older or partly damaged project files; null if it isn't one of ours. */
function parseProject(id: string, raw: string): Project | null {
  let p: Partial<Project>
  try { p = JSON.parse(raw) } catch { return null }
  if (!isObject(p) || p.id !== id || typeof p.sourceUrl !== 'string' || typeof p.name !== 'string') return null
  const now = new Date().toISOString()
  const stages = {} as Record<Stage, StageState>
  for (const s of STAGES) {
    const v = p.stages?.[s]
    stages[s] = isObject(v) && ['idle', 'running', 'done', 'error'].includes(v.status as string) ? v as StageState : { status: 'idle' }
  }
  return {
    ...p, id, name: p.name, sourceUrl: p.sourceUrl, brief: p.brief ?? '', engine: ENGINES.find((e) => e === p.engine) ?? 'api', model: p.model ?? 'claude-opus-5-6',
    effort: p.effort ?? 'medium', pauseAfterPlan: p.pauseAfterPlan ?? true, createdAt: p.createdAt ?? now, updatedAt: p.updatedAt ?? now, stages,
    usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0, ...p.usage },
    versions: Array.isArray(p.versions) ? p.versions : []
  }
}

/** Projects on disk. Knows nothing about Electron. */
export class Store {
  /** Projects that sit one folder deeper, or in a folder with another name, as unzipping often leaves them. */
  private elsewhere = new Map<string, string>()
  private queues = new Map<string, Promise<unknown>>()
  constructor(private root: string, private onProject: (p: Project) => void = () => {}) {}

  get rootDir() { return this.root }
  setRoot(dir: string) { this.root = dir; this.elsewhere.clear() }

  dir(id: string): string {
    if (typeof id !== 'string' || !ID.test(id)) throw new Error(NOT_FOUND)
    return this.elsewhere.get(id) ?? join(this.root, id)
  }
  siteDir(id: string) { return join(this.dir(id), 'site') }

  /** Runs work for one project strictly one at a time. */
  private serial<T>(id: string, work: () => Promise<T>): Promise<T> {
    const key = this.dir(id)
    const next = (this.queues.get(key) ?? Promise.resolve()).then(work)
    const tail = next.catch(() => {}).finally(() => { if (this.queues.get(key) === tail) this.queues.delete(key) })
    this.queues.set(key, tail)
    return next
  }

  // ── projects ──
  async get(id: string): Promise<Project> {
    const file = join(this.dir(id), 'project.json')
    let raw: string
    try { raw = await readFile(file, 'utf8') } catch (e) {
      if (['ENOENT', 'ENOTDIR'].includes((e as NodeJS.ErrnoException).code ?? '')) throw new Error(NOT_FOUND)
      throw e
    }
    const p = parseProject(id, raw)
    if (!p) throw new Error(`This project's file is damaged and can't be opened: ${file}`)
    return p
  }

  private async all(): Promise<Project[]> {
    const folders = async (dir: string) => (await readdir(dir, { withFileTypes: true })).filter((e) => e.isDirectory() && !e.name.startsWith('.')).map((e) => ({ name: e.name, dir: join(dir, e.name) }))
    const top = await folders(this.root).catch((e: NodeJS.ErrnoException) => {
      if (e.code === 'ENOENT') return []
      throw e
    })
    const read = async (f: { name: string; dir: string }) => {
      const raw = await readFile(join(f.dir, 'project.json'), 'utf8').catch(() => undefined)
      if (raw === undefined) return undefined
      let id = f.name
      try { id = String(JSON.parse(raw).id) } catch { /* damaged: parseProject says no */ }
      return { ...f, id, project: ID.test(id) ? parseProject(id, raw) : null }
    }
    const found = (await Promise.all(top.map(async (f) => {
      const own = await read(f)
      return own ? [own] : Promise.all((await folders(f.dir).catch(() => [])).slice(0, 50).map(read))
    }))).flat().filter((x) => x?.project)
    // The folder in the usual place wins over copies of the same project.
    const usual = (x: (typeof found)[number]) => x!.dir === join(this.root, x!.id)
    const projects = new Map<string, Project>()
    this.elsewhere.clear()
    for (const x of found.sort((a, b) => Number(usual(b)) - Number(usual(a)) || a!.dir.localeCompare(b!.dir))) {
      if (projects.has(x!.id)) continue
      if (!usual(x)) this.elsewhere.set(x!.id, x!.dir)
      projects.set(x!.id, x!.project!)
    }
    return [...projects.values()]
  }

  async list(): Promise<ProjectSummary[]> {
    const rows = await Promise.all((await this.all()).map((p) => this.summary(p)))
    return rows.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1))
  }

  private async summary(p: Project): Promise<ProjectSummary> {
    const withStatus = (s: string) => STAGES.filter((k) => p.stages[k].status === s)
    const stage = withStatus('running')[0] ?? withStatus('error')[0] ?? withStatus('done').at(-1) ?? 'capture'
    const pages = (await this.read(p.id, 'capture').catch(() => null))?.pages
    const list = Array.isArray(pages) ? pages : []
    const shot = (list.find((x) => x?.path === '/' && x.screenshotDesktop) ?? list.find((x) => x?.screenshotDesktop))?.screenshotDesktop
    return {
      id: p.id, name: p.name, sourceUrl: p.sourceUrl, updatedAt: p.updatedAt, stage, status: p.stages[stage].status,
      thumbnail: typeof shot === 'string' ? mediaUrl(p.id, shot) : undefined, previewUrl: p.deployment?.url, archived: p.archived
    }
  }

  async create(input: NewProjectInput): Promise<Project> {
    const sourceUrl = normaliseUrl(input.sourceUrl)
    const name = (typeof input.name === 'string' && input.name.trim()) || new URL(sourceUrl).hostname.replace(/^www\./, '')
    await mkdir(this.root, { recursive: true })
    let id: string
    do id = `${slugify(name)}-${randomBytes(3).toString('hex')}`; while (await exists(join(this.root, id)))
    const now = new Date().toISOString()
    const project = parseProject(id, JSON.stringify({ id, name: name.slice(0, 120), sourceUrl, createdAt: now, updatedAt: now }))!
    applyPatch(project, { brief: input.brief, engine: input.engine, model: input.model, effort: input.effort, pauseAfterPlan: input.pauseAfterPlan })
    await mkdir(this.dir(id))
    await writeAtomic(join(this.dir(id), 'project.json'), JSON.stringify(project, null, 2))
    this.onProject(project)
    return project
  }

  /** Read-change-write. Concurrent updates to one project never overwrite each other. */
  update(id: string, change: (p: Project) => void, touch = true): Promise<Project> {
    return this.serial(id, async () => {
      const p = await this.get(id)
      change(p)
      if (touch) p.updatedAt = new Date().toISOString()
      await writeAtomic(join(this.dir(id), 'project.json'), JSON.stringify(p, null, 2))
      this.onProject(p)
      return p
    })
  }
  patch(id: string, patch: ProjectPatch): Promise<Project> { return this.update(id, (p) => applyPatch(p, patch)) }

  // ── stage outputs ──
  async read<K extends keyof Outputs>(id: string, kind: K): Promise<Outputs[K] | null> {
    try {
      const v = JSON.parse(await readFile(join(this.dir(id), `${kind}.json`), 'utf8'))
      return isObject(v) ? v as unknown as Outputs[K] : null
    } catch (e) {
      if (e instanceof SyntaxError || (e as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw e
    }
  }
  async write<K extends keyof Outputs>(id: string, kind: K, value: Outputs[K]): Promise<void> {
    await this.serial(id, () => writeAtomic(join(this.dir(id), `${kind}.json`), JSON.stringify(value, null, 2)))
  }

  // ── log & chat ──
  appendLog(id: string, entry: LogEntry): Promise<void> {
    return this.serial(id, () => appendFile(join(this.dir(id), 'log.jsonl'), JSON.stringify(entry) + '\n'))
  }
  async log(id: string): Promise<LogEntry[]> {
    const raw = await readFile(join(this.dir(id), 'log.jsonl'), 'utf8').catch(() => '')
    return raw.split('\n').slice(-3001).flatMap((line) => {
      try { const e = JSON.parse(line); return isObject(e) && typeof e.message === 'string' ? [e as unknown as LogEntry] : [] } catch { return [] }
    })
  }
  async chat(id: string): Promise<ChatMessage[]> {
    try {
      const v = JSON.parse(await readFile(join(this.dir(id), 'chat.json'), 'utf8'))
      return Array.isArray(v) ? v : []
    } catch { return [] }
  }
  appendChat(id: string, m: Pick<ChatMessage, 'role' | 'text' | 'versionId'>): Promise<ChatMessage> {
    return this.serial(id, async () => {
      const msg: ChatMessage = { id: randomBytes(6).toString('hex'), at: new Date().toISOString(), ...m }
      await writeAtomic(join(this.dir(id), 'chat.json'), JSON.stringify([...await this.chat(id), msg], null, 2))
      return msg
    })
  }

  // ── site & versions ──
  hasSite(id: string) { return exists(join(this.siteDir(id), 'index.html')) }

  /** Saves the current site/ as a new version and makes it current. */
  async createVersion(id: string, label: string): Promise<SiteVersion> {
    const versions = join(this.dir(id), 'versions')
    const known = [...(await this.get(id)).versions.map((v) => v.id), ...await readdir(versions).catch(() => [] as string[])]
    const n = Math.max(0, ...known.map((v) => Number(/^v(\d+)/.exec(v)?.[1] ?? 0))) + 1
    const version: SiteVersion = {
      id: `v${n}`, createdAt: new Date().toISOString(), label: label.replace(/\s+/g, ' ').trim().slice(0, 100) || `Version ${n}`,
      pages: (await listFiles(this.siteDir(id))).filter((f) => f.endsWith('.html'))
    }
    await copyDir(this.siteDir(id), join(versions, version.id))
    await this.update(id, (p) => { p.versions.push(version); p.currentVersion = version.id })
    return version
  }

  async restoreVersion(id: string, versionId: string): Promise<Project> {
    const known = (await this.get(id)).versions.some((v) => v.id === versionId)
    const from = join(this.dir(id), 'versions', versionId)
    if (!known || !/^[a-z0-9-]+$/i.test(versionId) || !await exists(from)) throw new Error("That version's files are missing, so it can't be restored.")
    await copyDir(from, this.siteDir(id))
    return this.update(id, (p) => { p.currentVersion = versionId })
  }

  /** Copies site/ aside before it is changed. Named after the version it belongs to, so a crash can be untangled. */
  async snapshotSite(id: string): Promise<{ restore(): Promise<void>; discard(): Promise<void> }> {
    const backup = join(this.dir(id), BACKUP + ((await this.get(id)).currentVersion ?? 'none'))
    await copyDir(this.siteDir(id), backup)
    return {
      restore: async () => { await removeDir(this.siteDir(id)); await renameRetry(backup, this.siteDir(id)) },
      discard: () => removeDir(backup)
    }
  }

  /** On startup nothing can be running: repair whatever the last session left half done. */
  async recover(): Promise<void> {
    for (const p of await this.all()) {
      try {
        const dir = this.dir(p.id), site = this.siteDir(p.id)
        for (const name of await readdir(dir)) {
          if (!name.startsWith(BACKUP)) continue
          if (name === BACKUP + (p.currentVersion ?? 'none')) { await removeDir(site); await renameRetry(join(dir, name), site) }
          else await removeDir(join(dir, name))
        }
        const saved = p.currentVersion && join(dir, 'versions', p.currentVersion)
        if (saved && !await exists(site) && await exists(saved)) await copyDir(saved, site)
        if (STAGES.some((s) => p.stages[s].status === 'running')) {
          await this.update(p.id, (q) => {
            for (const s of STAGES) if (q.stages[s].status === 'running') {
              q.stages[s] = { ...q.stages[s], status: 'error', finishedAt: new Date().toISOString(), error: 'Interrupted when the app closed' }
            }
          }, false)
        }
      } catch (e) { console.error(`Could not repair project ${p.id}`, e) }
    }
  }
}

export type ProjectPatch = Partial<Pick<Project, 'name' | 'brief' | 'engine' | 'model' | 'effort' | 'pauseAfterPlan' | 'archived'>>
function applyPatch(p: Project, x: ProjectPatch): void {
  if (typeof x.name === 'string' && x.name.trim()) p.name = x.name.trim().slice(0, 120)
  if (typeof x.brief === 'string') p.brief = x.brief.slice(0, 20_000)
  if (x.engine && ENGINES.includes(x.engine)) p.engine = x.engine
  if (typeof x.model === 'string' && /^[\w.:[\]-]{1,100}$/.test(x.model)) p.model = x.model
  if (x.effort && EFFORTS.includes(x.effort)) p.effort = x.effort
  if (typeof x.pauseAfterPlan === 'boolean') p.pauseAfterPlan = x.pauseAfterPlan
  if (typeof x.archived === 'boolean') p.archived = x.archived
}
