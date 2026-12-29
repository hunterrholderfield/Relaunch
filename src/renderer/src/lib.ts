import { useEffect, useState } from 'react'
import { getDomain } from 'tldts'
import { ENGINES } from '../../shared/types'
import type { Effort, EngineKind, HostKind, LogEntry, Project, SettingsView, Stage, StageState } from '../../shared/types'
import { api } from './api'

export const STAGES: Stage[] = ['capture', 'review', 'plan', 'build', 'publish', 'golive']
export type RunStage = Exclude<Stage, 'publish' | 'golive'>
export const RUN_STAGES: RunStage[] = ['capture', 'review', 'plan', 'build']
export const STAGE_NAME: Record<Stage, string> = { capture: 'Capture', review: 'Review', plan: 'Plan', build: 'Build', publish: 'Publish', golive: 'Go live' }
export const STAGE_DOING: Record<Stage, string> = {
  capture: 'Capturing the current website', review: 'Reviewing the website', plan: 'Writing the plan',
  build: 'Building the new website', publish: 'Publishing', golive: 'Preparing the domain'
}
export const EFFORTS: { value: Effort; label: string }[] = [
  { value: 'low', label: 'Low' }, { value: 'medium', label: 'Medium' }, { value: 'high', label: 'High' }, { value: 'xhigh', label: 'Extra high' }, { value: 'max', label: 'Max' }
]
export const HOST_NAME: Record<HostKind, string> = { vercel: 'Vercel', netlify: 'Netlify', 'cloudflare-temp': 'Temporary link' }
export const ENGINE_NAME: Record<EngineKind, string> = { 'claude-code': 'Claude Code', chatgpt: 'ChatGPT plan', api: 'Claude API', openai: 'ChatGPT API' }
export const LINKS = {
  anthropicKeys: 'https://platform.claude.com/settings/keys',
  openaiKeys: 'https://platform.openai.com/api-keys',
  chatgptUsage: 'https://chatgpt.com/settings/usage',
  chatgptHelp: 'https://help.openai.com/en/articles/20001542-using-your-chatgpt-plan-in-other-apps-and-sites',
  vercelTokens: 'https://vercel.com/account/settings/tokens',
  netlifyTokens: 'https://app.netlify.com/user/applications#personal-access-tokens',
  node: 'https://nodejs.org/en/download'
}

/** Electron prefixes rejected calls with the channel name. People should only see the message. */
export function errorText(e: unknown): string {
  const raw = e instanceof Error ? e.message : String(e)
  return raw.replace(/^Error invoking remote method '[^']*':\s*/, '').replace(/^(\w*Error):\s*/, '') || 'Something went wrong. Try again.'
}

export function parseAddress(input: string): { url?: string; error?: string } {
  const text = input.trim()
  if (!text) return { error: 'Enter a website address.' }
  try {
    const u = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(text) ? text : `https://${text}`)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return { error: 'Use an address that starts with http or https.' }
    if (!u.hostname.includes('.') || u.hostname.endsWith('.') || /\s/.test(text)) return { error: 'That does not look like a website address. Try something like example.com.' }
    return { url: u.href }
  } catch { return { error: 'That does not look like a website address. Try something like example.com.' } }
}
export function domainOf(url: string): string { try { return new URL(url).hostname.replace(/^www\./, '') } catch { return url } }
export const apexOf = (url: string) => getDomain(url) ?? domainOf(url)
export function nameFromUrl(url: string): string {
  const label = apexOf(url).split('.')[0] ?? ''
  return label.split(/[-_]+/).filter(Boolean).map(w => w[0]!.toUpperCase() + w.slice(1)).join(' ')
}
export function engineReady(s: SettingsView, k: EngineKind): boolean {
  if (k === 'api') return s.secrets.anthropic
  if (k === 'openai') return s.secrets.openai
  if (k === 'chatgpt') return s.chatgpt.signedIn
  // Older versions cannot say whether they are signed in; running a stage will tell.
  return s.claudeCode.found && s.claudeCode.signedIn !== false
}
/** Claude Code is only for people who already have it, so it is left out unless it is on this computer or already in use. */
export const enginesFor = (s: SettingsView, current?: EngineKind) => ENGINES.filter(k => k !== 'claude-code' || s.claudeCode.found || current === k)
/** The usual way to connect, or the first one that works. */
export const bestEngine = (s: SettingsView): EngineKind => engineReady(s, s.defaultEngine) ? s.defaultEngine : ENGINES.find(k => engineReady(s, k)) ?? (enginesFor(s).includes(s.defaultEngine) ? s.defaultEngine : 'chatgpt')

/** Model output and captured pages are untrusted, so only plain hex colours reach a style. */
export const safeHex = (hex: string | undefined, fallback = '#888888') => hex && /^#([\da-f]{3}|[\da-f]{6})$/i.test(hex.trim()) ? hex.trim() : fallback
export function fullHex(hex: string): string { const h = safeHex(hex); return h.length === 4 ? `#${[...h.slice(1)].map(c => c + c).join('')}` : h }
export function inkOn(hex: string): string {
  const [r, g, b] = [1, 3, 5].map(i => { const v = parseInt(fullHex(hex).slice(i, i + 2), 16) / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 })
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b! > 0.36 ? '#10181c' : '#ffffff'
}

export const money = (n: number) => n > 0 && n < 0.01 ? 'under $0.01' : `$${n.toFixed(2)}`
export const compact = (n: number) => new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(n)
export const bytes = (n: number) => n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`
export const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`
export const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
export function ago(iso: string, now = Date.now()): string {
  const s = Math.round((now - Date.parse(iso)) / 1000)
  if (!Number.isFinite(s)) return ''
  if (s < 45) return 'just now'
  const f = new Intl.RelativeTimeFormat('en', { numeric: 'auto' })
  if (s < 3600) return f.format(-Math.max(1, Math.round(s / 60)), 'minute')
  if (s < 86400) return f.format(-Math.round(s / 3600), 'hour')
  if (s < 86400 * 30) return f.format(-Math.round(s / 86400), 'day')
  return new Date(iso).toLocaleDateString('en', { day: 'numeric', month: 'short', year: 'numeric' })
}
export const clock = (iso: string) => new Date(iso).toLocaleTimeString('en', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
export function duration(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000)), h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60
  if (h >= 48) return count(Math.floor(h / 24), 'day')
  return h ? `${h} h ${m} min` : m ? `${m} min ${String(s % 60).padStart(2, '0')} s` : `${s} s`
}

export type ViewStatus = StageState['status'] | 'stopped'
/** A stopped stage goes back to idle, so the log is what tells it apart from one that never ran. */
export function viewStatus(p: Pick<Project, 'stages'>, stage: Stage, log: LogEntry[]): ViewStatus {
  const { status } = p.stages[stage], last = status === 'idle' && RUN_STAGES.includes(stage as RunStage) ? log.at(-1) : undefined
  return last?.stage === stage && /\bstopped\b/i.test(last.message) ? 'stopped' : status
}
export const runningStage = (p: Project) => STAGES.find(s => p.stages[s].status === 'running')
/** Where someone most likely wants to continue. */
export function currentStage(p: Project, log: LogEntry[]): Stage {
  const running = runningStage(p)
  if (running) return running
  if (p.golive) return 'golive'
  return STAGES.findLast(s => viewStatus(p, s, log) !== 'idle') ?? 'capture'
}

export function useNow(everyMs = 1000, on = true) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => { if (!on) return; setNow(Date.now()); const t = setInterval(() => setNow(Date.now()), everyMs); return () => clearInterval(t) }, [everyMs, on])
  return now
}
export const openLink = (url: string) => { if (/^https?:\/\//i.test(url)) void api.preview.openExternal(url).catch(() => undefined) }
