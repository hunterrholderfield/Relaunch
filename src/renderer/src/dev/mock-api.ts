/**
 * In-memory Api for working on the interface in an ordinary browser. Not part of the packaged app.
 * Address options: ?scene=first-run | empty | fail | slow | showcase (for the README pictures)   and   ?mac
 */
import type { Api } from '../../../shared/ipc'
import type { AppEvent, Capture, ChatMessage, Deployment, LogEntry, Plan, Project, ProjectSummary, Review, SettingsView, Stage, StageState } from '../../../shared/types'
import { STAGES, STAGE_NAME, nameFromUrl } from '../lib'
import * as sample from './data'
import logo from './logo.svg?no-inline'
import oldPhone from './old-phone.svg?no-inline'
import old from './old.svg?no-inline'

export const mockMedia = (_id: string, path: string) => path.includes('logo') ? logo : path.includes('phone') ? oldPhone : old

const query = new URLSearchParams(location.search), scene = query.get('scene')
if (query.has('mac')) document.documentElement.classList.add('mac')
const wait = (ms: number) => new Promise<void>(r => setTimeout(r, scene === 'slow' ? ms * 20 : ms))
const at = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString()
const copy = <T,>(v: T): T => structuredClone(v)

interface Box { project: Project; capture: Capture | null; review: Review | null; plan: Plan | null; log: LogEntry[]; chat: ChatMessage[]; stop?: () => void }
const boxes = new Map<string, Box>()
const listeners = new Set<(e: AppEvent) => void>()
const emit = (e: AppEvent) => listeners.forEach(l => l(copy(e)))

function seed(id: string, name: string, sourceUrl: string, through: Stage | undefined, ago: number, extra: Partial<Project> = {}, state?: { stage: Stage; value: StageState }) {
  const done = through ? STAGES.indexOf(through) : -1
  const stages = Object.fromEntries(STAGES.map((s, i) => [s, i <= done ? { status: 'done', startedAt: at(ago + 20 - i * 3), finishedAt: at(ago + 18 - i * 3) } : { status: 'idle' }])) as Project['stages']
  if (state) stages[state.stage] = state.value
  const built = done >= 3, versions = built ? [{ id: 'v1', createdAt: at(ago + 40), label: 'First build', pages: ['index.html', 'services.html', 'team.html', 'contact.html'] }, { id: 'v2', createdAt: at(ago + 8), label: 'Bigger phone number at the top', pages: ['index.html', 'services.html', 'team.html', 'contact.html'] }] : []
  const project: Project = { id, name, sourceUrl, brief: 'Family-run. Keep it warm. They dislike stock photos.', engine: 'api', model: 'claude-opus-5-6', effort: 'high', pauseAfterPlan: true, createdAt: at(ago + 300), updatedAt: at(ago), stages,
    usage: done >= 1 ? { inputTokens: 84_200, outputTokens: 61_900, cacheReadTokens: 412_000, cacheWriteTokens: 58_000, costUsd: 1.95 } : { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0 }, versions, ...(built ? { currentVersion: 'v2' } : {}), ...extra }
  const lines: [Stage, LogEntry['level'], string][] = [['capture', 'info', 'Opening the home page'], ['capture', 'info', 'Found 7 pages'], ['capture', 'warn', 'The news page returned an error'], ['capture', 'success', 'Captured 7 pages and 31 pictures'], ['review', 'info', 'Reading the pages and screenshots'], ['review', 'success', 'Review ready with 5 findings'], ['plan', 'success', 'Plan ready with 4 pages'], ['build', 'info', 'Writing index.html'], ['build', 'info', 'Writing services.html'], ['build', 'success', 'Built 4 pages'], ['publish', 'success', 'Preview is online']]
  boxes.set(id, { project, capture: done >= 0 ? sample.capture : null, review: done >= 1 ? sample.review : null, plan: done >= 2 ? sample.plan : null,
    log: lines.filter(([s]) => STAGES.indexOf(s) <= done).map(([stage, level, message], i) => ({ at: at(ago + 20 - i), stage, level, message })),
    chat: built ? [{ id: 'c1', at: at(ago + 12), role: 'user', text: 'The phone number should be much bigger, most people call.' }, { id: 'c2', at: at(ago + 8), role: 'assistant', text: 'Done. The number now sits in a bar at the top of every page and starts a call when tapped. I also moved the opening hours next to it.', versionId: 'v2' }] : [] })
}
const deployment = (over: Partial<Deployment> = {}): Deployment => ({ host: 'vercel', url: 'https://tidewell-vets-preview.vercel.app', proposalUrl: 'https://tidewell-vets-preview.vercel.app/proposal', siteId: 'prj_1', versionId: 'v2', publishedAt: at(26), preview: true, ...over })
if (scene === 'showcase') seed('tidewell', 'Tidewell Vets', 'https://www.tidewellvets.example/', 'golive', 3, { deployment: deployment(), golive: sample.golive })
else if (scene !== 'first-run' && scene !== 'empty') {
  seed('tidewell', 'Tidewell Vets', 'https://www.tidewellvets.example/', 'build', 4)
  seed('orrin', 'Orrin and Sons Roofing', 'http://orrinroofing.example/', 'plan', 55)
  seed('casa', 'Casa Lunara', 'https://casalunara.example/', 'review', 90, {}, { stage: 'plan', value: { status: 'error', startedAt: at(92), finishedAt: at(90), error: 'The Anthropic account is out of credit. Add credit in the Anthropic console, then try again.' } })
  seed('penhallow', 'Penhallow Joinery', 'https://penhallowjoinery.example/', 'publish', 60 * 26, { deployment: deployment({ versionId: 'v1' }) })
  seed('quayside', 'Quayside Dental', 'https://quaysidedental.example/', 'golive', 60 * 50, { deployment: deployment({ preview: false }), golive: sample.golive })
  seed('fern', 'Fern Street Pilates', 'https://fernstreetpilates.example/', 'golive', 60 * 24 * 9, { deployment: deployment({ preview: false, url: 'https://fernstreetpilates.example', proposalUrl: undefined as never }), golive: { ...sample.golive, domain: 'fernstreetpilates.example', status: 'live', sslReady: true, changes: sample.golive.changes.map(c => ({ ...c, done: true })) } })
  seed('lumen', 'Lumen Lighting', 'https://lumenlighting.example/', 'publish', 60 * 24 * 20, { archived: true, deployment: deployment({ host: 'cloudflare-temp', url: 'https://curbpeal-lumen-7f3.workers.dev', proposalUrl: 'https://curbpeal-lumen-7f3.workers.dev/proposal', expiresAt: new Date(Date.now() + 47 * 60_000).toISOString(), claimUrl: 'https://dash.cloudflare.com/claim-preview?claimToken=example-9b1f' }) })
  seed('halted', 'Brackley Cycles', 'https://brackleycycles.example/', 'plan', 60 * 24 * 12, {})
  boxes.get('halted')!.log.push({ at: at(60 * 24 * 12), stage: 'build', level: 'info', message: 'Build stopped.' })
}
let settings: SettingsView = {
  projectsDir: '/Users/sam/Documents/Relaunch', defaultEngine: 'claude-code', defaultModel: 'claude-opus-5-6', defaultEffort: 'high', pauseAfterPlan: true, defaultHost: 'vercel',
  agency: { name: 'Northlight Web', email: 'hello@northlight.example', phone: '01632 960 010', website: 'northlight.example' },
  secrets: { anthropic: scene !== 'first-run', openai: false, vercel: scene !== 'first-run', netlify: false }, secureStorage: scene !== 'first-run', claudeCode: scene === 'first-run' ? { found: true, version: '2.4.1', signedIn: false } : { found: true, version: '2.4.1', signedIn: true }, chatgpt: { signedIn: false }, npxFound: false
}
if (scene === 'first-run') settings.agency = { name: '', email: '', phone: '', website: '' }

const box = (id: string) => { const b = boxes.get(id); if (!b) throw new Error('This project could not be found. It may have been moved or deleted.'); return b }
const push = (b: Box) => { b.project = { ...b.project, updatedAt: new Date().toISOString() }; emit({ type: 'project', project: b.project }) }
const log = (b: Box, stage: Stage, message: string, level: LogEntry['level'] = 'info') => { const entry = { at: new Date().toISOString(), stage, level, message }; b.log.push(entry); emit({ type: 'log', projectId: b.project.id, entry }) }
const setStage = (b: Box, s: Stage, value: StageState) => { b.project = { ...b.project, stages: { ...b.project.stages, [s]: value } }; push(b) }
const spend = (b: Box) => { const u = b.project.usage; b.project = { ...b.project, usage: { ...u, inputTokens: u.inputTokens + 9_400, outputTokens: u.outputTokens + 3_100, costUsd: u.costUsd + .13 } }; push(b) }
const STEPS: Record<string, string[]> = {
  capture: ['Opening the home page', 'Found 7 pages', 'Saving screenshots of Our Services', 'Saving pictures', 'Reading contact details'], review: ['Reading the pages and screenshots', 'Scoring the website', 'Writing findings'],
  plan: ['Choosing colours and type', 'Planning 4 pages', 'Writing the words'], build: ['Writing styles.css', 'Writing index.html', 'Checking index.html on a phone', 'Writing services.html', 'Writing team.html', 'Writing contact.html']
}
const PROSE = 'Most visitors arrive worried and on a phone, so the first screen has to answer three things at once. The number comes first, then today\'s hours, then a way to book. I am keeping the navy because it is on the shop sign, and dropping the red. '
async function work(b: Box, stage: Stage, steps: string[], signal: AbortSignal) {
  setStage(b, stage, { status: 'running', startedAt: new Date().toISOString() })
  for (const s of steps) {
    log(b, stage, s)
    for (const word of PROSE.match(/.{1,14}/g)!) { await wait(45); if (signal.aborted) return false; if (stage !== 'capture') emit({ type: 'stream', projectId: b.project.id, stage, text: word }) }
    if (stage !== 'capture') spend(b)
    if (stage === 'build') emit({ type: 'site-changed', projectId: b.project.id })
  }
  return true
}
const addVersion = (b: Box, label: string) => { const id = `v${b.project.versions.length + 1}`; b.project = { ...b.project, versions: [...b.project.versions, { id, label, createdAt: new Date().toISOString(), pages: sample.plan.pages.map(p => p.file) }], currentVersion: id }; return id }
async function runFrom(b: Box, from: Stage) {
  const ctl = new AbortController(); b.stop = () => ctl.abort()
  for (const stage of (['capture', 'review', 'plan', 'build'] as const).slice(STAGES.indexOf(from))) {
    if (!await work(b, stage, STEPS[stage]!, ctl.signal)) { log(b, stage, `${STAGE_NAME[stage]} stopped.`); setStage(b, stage, { status: 'idle' }); return }
    if (stage === 'capture') b.capture = sample.capture
    if (stage === 'review') b.review = sample.review
    if (stage === 'plan') b.plan = sample.plan
    if (stage === 'build') addVersion(b, b.project.versions.length ? 'Built again from the plan' : 'First build')
    log(b, stage, `${STAGE_NAME[stage]} finished`, 'success'); setStage(b, stage, { status: 'done', finishedAt: new Date().toISOString() })
    if (stage === 'plan' && b.project.pauseAfterPlan) return
  }
}
const summary = (p: Project): ProjectSummary => {
  const stage = STAGES.findLast(s => p.stages[s].status !== 'idle') ?? 'capture'
  return { id: p.id, name: p.name, sourceUrl: p.sourceUrl, updatedAt: p.updatedAt, stage, status: p.stages[stage].status, ...(p.stages.capture.status === 'done' ? { thumbnail: old } : {}), ...(p.deployment ? { previewUrl: p.deployment.url } : {}), ...(p.archived ? { archived: true } : {}) }
}

export function createMockApi(): Api {
  const answer = async <T,>(fn: () => T, ms = 120): Promise<T> => { await wait(ms); return copy(fn()) }
  const api: Api = {
    settings: {
      get: () => answer(() => settings), save: patch => answer(() => settings = { ...settings, ...patch }),
      setSecret: async (key, value) => { await wait(700); if (value.includes('bad')) throw new Error("Error invoking remote method 'settings.setSecret': Error: That key was not accepted. Check that you copied all of it."); settings = { ...settings, secrets: { ...settings.secrets, [key]: !!value } }; return copy(settings) },
      chooseProjectsDir: () => answer(() => settings), recheck: () => answer(() => settings),
      signInChatGPT: async () => { await wait(2500); settings = { ...settings, chatgpt: { signedIn: true, email: 'sam@northlight.example' } }; return copy(settings) },
      signOutChatGPT: async () => { await wait(500); settings = { ...settings, chatgpt: { signedIn: false } }; return { settings: copy(settings), confirmed: true } }, cancelSignIn: async () => undefined
    },
    models: { list: engine => answer(() => { if (scene === 'fail') throw new Error('Could not reach Anthropic. Check your internet connection, then try again.'); return engine === 'api' ? sample.models : sample.models.map(({ inputPrice: _i, outputPrice: _o, ...m }) => m) }, 250) },
    projects: {
      list: () => answer(() => { if (scene === 'fail') throw new Error('The projects folder could not be opened. Check that it still exists.'); return [...boxes.values()].map(b => summary(b.project)) }),
      create: input => answer(() => { const id = `new-${boxes.size}`; seed(id, input.name ?? nameFromUrl(input.sourceUrl), input.sourceUrl, undefined, 0, { brief: input.brief ?? '', engine: input.engine, model: input.model, effort: input.effort, pauseAfterPlan: input.pauseAfterPlan }); return box(id).project }),
      get: id => answer(() => box(id).project), update: (id, patch) => answer(() => { const b = box(id); b.project = { ...b.project, ...patch }; push(b); return b.project }),
      remove: id => answer(() => { boxes.delete(id) }), openFolder: async () => undefined,
      capture: id => answer(() => box(id).capture), review: id => answer(() => box(id).review), plan: id => answer(() => box(id).plan),
      savePlan: (id, plan) => answer(() => { box(id).plan = copy(plan) }), log: id => answer(() => box(id).log), chat: id => answer(() => box(id).chat)
    },
    run: {
      start: async (id, from) => { void runFrom(box(id), from) }, stop: async id => { box(id).stop?.() },
      revise: async (id, message) => { const b = box(id), ctl = new AbortController(); b.stop = () => ctl.abort(); b.chat.push({ id: `m${b.chat.length}`, at: new Date().toISOString(), role: 'user', text: message })
        void work(b, 'build', ['Finding the right place', 'Editing index.html'], ctl.signal).then(ok => { const versionId = ok ? addVersion(b, message.slice(0, 48)) : undefined; b.chat.push({ id: `m${b.chat.length}`, at: new Date().toISOString(), role: 'assistant', text: ok ? 'Done. Have a look at the home page.' : 'Stopped. Nothing was changed.', ...(versionId ? { versionId } : {}) }); setStage(b, 'build', { status: 'done', finishedAt: new Date().toISOString() }); emit({ type: 'site-changed', projectId: id }) }) },
      restoreVersion: (id, versionId) => answer(() => { const b = box(id); b.project = { ...b.project, currentVersion: versionId }; push(b); return b.project })
    },
    preview: { url: async () => new URL('./src/dev/site/index.html', location.href).href.replace(/index\.html$/, ''), openExternal: async url => { window.open(url, '_blank', 'noopener') } },
    publish: {
      hosts: () => answer(() => [{ kind: 'vercel', ready: settings.secrets.vercel }, { kind: 'netlify', ready: settings.secrets.netlify, reason: 'Add a Netlify token to publish there.' }, { kind: 'cloudflare-temp', ready: settings.npxFound, reason: 'This needs Node.js, which was not found on this computer.' }]),
      deploy: async (id, o) => { const b = box(id); setStage(b, 'publish', { status: 'running', startedAt: new Date().toISOString() }); log(b, 'publish', 'Uploading 14 files'); await wait(2500); const d = deployment({ host: o.host, versionId: b.project.currentVersion!, publishedAt: new Date().toISOString(), ...(o.includeProposal ? {} : { proposalUrl: undefined as never }) }); b.project = { ...b.project, deployment: d }; log(b, 'publish', 'Preview is online', 'success'); setStage(b, 'publish', { status: 'done' }); return copy(d) },
      exportZip: () => answer(() => '/Users/sam/Desktop/tidewell-vets.zip'), exportProposal: () => answer(() => null)
    },
    golive: {
      prepare: async (id, domain) => { await wait(1800); const b = box(id); b.project = { ...b.project, golive: { ...copy(sample.golive), domain, checkedAt: new Date().toISOString() } }; setStage(b, 'golive', { status: 'done' }); return copy(b.project.golive!) },
      check: async id => { await wait(900); const b = box(id), g = b.project.golive!; const next = g.changes.findIndex(c => c.action !== 'keep' && !c.done), changes = g.changes.map((c, i) => i === next ? { ...c, done: true } : c), live = changes.every(c => c.action === 'keep' || c.done); b.project = { ...b.project, golive: { ...g, changes, status: live ? 'live' : 'partial', sslReady: live, checkedAt: new Date().toISOString() } }; push(b); return copy(b.project.golive!) },
      instructions: async () => 'Please make these changes to the DNS records for your domain.'
    },
    on: l => { listeners.add(l); return () => listeners.delete(l) }
  }
  return api
}
