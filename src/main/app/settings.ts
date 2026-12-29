import { readFile } from 'node:fs/promises'
import { asEngine, type SecretKey, type Settings, type SettingsView } from '../../shared/types'
import { writeAtomic } from './files'

/** The OS keychain (Electron safeStorage), injected so this file runs under vitest. */
export interface SecretBox { available(): boolean; encrypt(text: string): Buffer; decrypt(data: Buffer): string }
export interface SettingsDeps {
  file: string
  secretsFile: string
  defaultProjectsDir: string
  /** CURBPEAL_PROJECTS_DIR: wins over the saved folder. */
  projectsDirOverride?: string
  box: SecretBox
  env?: Record<string, string | undefined>
  verify(key: SecretKey, value: string): Promise<void>
  tools(): Promise<Pick<SettingsView, 'claudeCode' | 'chatgpt' | 'npxFound'>>
}
const KEYS: SecretKey[] = ['anthropic', 'openai', 'vercel', 'netlify']
/** Kept with the keys, but only the app itself reads or writes it. */
type Stored = SecretKey | 'chatgpt'

export class SettingsStore {
  private saved: Partial<Settings> = {}
  /** Encrypted, base64. */
  private stored: Partial<Record<Stored, string>> = {}
  /** Plain values; the only copy when there is no keychain. */
  private memory: Partial<Record<Stored, string>> = {}
  constructor(private d: SettingsDeps) {}

  async load(): Promise<void> {
    this.saved = clean(await readJson(this.d.file))
    const secrets = await readJson(this.d.secretsFile)
    for (const k of [...KEYS, 'chatgpt'] as Stored[]) if (typeof secrets[k] === 'string') this.stored[k] = secrets[k]
  }

  get(): Settings {
    const s: Settings = {
      projectsDir: this.d.defaultProjectsDir, defaultEngine: 'claude-code', defaultModel: 'claude-opus-5-6', defaultEffort: 'medium', pauseAfterPlan: true,
      defaultHost: 'vercel', ...this.saved, agency: { name: '', email: '', phone: '', website: '', ...this.saved.agency }
    }
    if (this.d.projectsDirOverride) s.projectsDir = this.d.projectsDirOverride
    return s
  }

  async view(): Promise<SettingsView> {
    const secrets = Object.fromEntries(KEYS.map((k) => [k, !!this.secret(k)])) as Record<SecretKey, boolean>
    return { ...this.get(), secrets, secureStorage: this.d.box.available(), ...await this.d.tools() }
  }

  /** From the renderer. The projects folder only changes through the folder picker. */
  async save(patch: Partial<Settings>): Promise<void> {
    const { projectsDir: _ignored, ...rest } = clean(patch)
    this.saved = { ...this.saved, ...rest, agency: { ...this.get().agency, ...rest.agency } }
    if ('vercelTeamId' in (patch ?? {}) && !patch.vercelTeamId) delete this.saved.vercelTeamId
    await writeAtomic(this.d.file, JSON.stringify(this.saved, null, 2))
  }
  async setProjectsDir(dir: string): Promise<void> {
    this.saved.projectsDir = dir
    await writeAtomic(this.d.file, JSON.stringify(this.saved, null, 2))
  }

  secret(key: Stored): string | undefined {
    if (this.memory[key]) return this.memory[key]
    const enc = this.stored[key]
    if (enc && this.d.box.available()) {
      try { return (this.memory[key] = this.d.box.decrypt(Buffer.from(enc, 'base64'))) } catch { delete this.stored[key] /* another machine or keychain */ }
    }
    const env = this.d.env ?? process.env
    return (key === 'anthropic' ? env.ANTHROPIC_API_KEY : key === 'openai' ? env.OPENAI_API_KEY : undefined)?.trim() || undefined
  }

  async setSecret(key: SecretKey, input: string): Promise<void> {
    if (!KEYS.includes(key)) throw new Error("That setting doesn't exist.")
    const value = String(input ?? '').trim()
    if (value) {
      if (/[^\x21-\x7e]/.test(value)) throw new Error('That key contains spaces or unusual characters. Copy it again and paste only the key.')
      await this.d.verify(key, value)
    }
    await this.keep(key, value)
  }

  /** Stores without checking. An empty value removes it. */
  async keep(key: Stored, value: string | undefined): Promise<void> {
    delete this.stored[key]
    if (value) {
      this.memory[key] = value
      if (this.d.box.available()) this.stored[key] = this.d.box.encrypt(value).toString('base64')
    } else delete this.memory[key]
    await writeAtomic(this.d.secretsFile, JSON.stringify(this.stored))
  }
}

async function readJson(file: string): Promise<Record<string, unknown>> {
  try {
    const v = JSON.parse(await readFile(file, 'utf8'))
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {}
  } catch { return {} }
}

/** Keeps only known settings with valid values. */
function clean(x: unknown): Partial<Settings> {
  const v = (x ?? {}) as Record<string, unknown>
  const out: Partial<Settings> = {}
  const oneOf = <T extends string>(val: unknown, list: readonly T[]) => list.find((o) => o === val)
  if (typeof v.projectsDir === 'string' && v.projectsDir) out.projectsDir = v.projectsDir
  const engine = asEngine(v.defaultEngine); if (engine) out.defaultEngine = engine
  const effort = oneOf(v.defaultEffort, ['low', 'medium', 'high', 'xhigh', 'max'] as const); if (effort) out.defaultEffort = effort
  const host = oneOf(v.defaultHost, ['vercel', 'netlify', 'cloudflare-temp'] as const); if (host) out.defaultHost = host
  if (typeof v.defaultModel === 'string' && v.defaultModel) out.defaultModel = v.defaultModel
  if (typeof v.pauseAfterPlan === 'boolean') out.pauseAfterPlan = v.pauseAfterPlan
  if (typeof v.vercelTeamId === 'string' && v.vercelTeamId.trim()) out.vercelTeamId = v.vercelTeamId.trim()
  if (v.agency && typeof v.agency === 'object') {
    const a = v.agency as Record<string, unknown>
    const agency: Partial<Settings['agency']> = {}
    for (const k of ['name', 'email', 'phone', 'website'] as const) if (typeof a[k] === 'string') agency[k] = a[k].slice(0, 300)
    out.agency = agency as Settings['agency']
  }
  return out
}
