import { useCallback, useEffect, useReducer, useRef } from 'react'
import type { AppEvent, Capture, ChatMessage, LogEntry, Plan, Project, Review, Stage } from '../../../shared/types'
import { api } from '../api'
import { errorText } from '../lib'

const STREAM_MAX = 24_000
interface State {
  project?: Project; error?: string
  capture?: Capture | null; review?: Review | null; plan?: Plan | null
  log: LogEntry[]; chat: ChatMessage[]
  stream: { stage: Stage; text: string } | undefined
  /** Goes up whenever site/ changes, so the preview reloads. */
  siteTurn: number
  /** When the change request in progress was sent. */
  revising?: { since: number; sawRun: boolean } | undefined
}
type Patch = Partial<State> | ((s: State) => Partial<State>)
const lastIsReply = (c: ChatMessage[]) => c.at(-1)?.role === 'assistant'

export function useWorkspace(id: string) {
  const [state, set] = useReducer((s: State, p: Patch): State => ({ ...s, ...(typeof p === 'function' ? p(s) : p) }), { log: [], chat: [], stream: undefined, siteTurn: 0 })
  const now = useRef(state); now.current = state
  const pending = useRef({ stage: 'capture' as Stage, text: '', frame: 0 })

  const loadChat = useCallback(() => api.projects.chat(id).then(chat => set(s => {
    // Keep a message that was just sent and is not on disk yet.
    const waiting = s.chat.filter(m => m.id.startsWith('local-') && !chat.some(c => c.role === 'user' && c.text === m.text && Date.parse(c.at) >= Date.parse(m.at) - 5000))
    const merged = [...chat, ...waiting]
    return { chat: merged, ...(s.revising && lastIsReply(merged) && Date.parse(merged.at(-1)!.at) >= s.revising.since - 1000 ? { revising: undefined } : {}) }
  }), () => undefined), [id])
  const loadDocs = useCallback(() => Promise.all([api.projects.capture(id), api.projects.review(id), api.projects.plan(id)]).then(([capture, review, plan]) => set({ capture, review, plan })), [id])
  const load = useCallback(() => {
    set({ error: undefined as never })
    Promise.all([api.projects.get(id), api.projects.log(id), loadDocs(), loadChat()]).then(([project, log]) => set(s => ({
      project: s.project && s.project.updatedAt > project.updatedAt ? s.project : project,
      log: [...log, ...s.log.filter(e => !log.some(l => l.at === e.at && l.message === e.message))]
    })), e => set({ error: errorText(e) }))
  }, [id, loadDocs, loadChat])

  useEffect(() => {
    const flush = () => {
      const { stage, text } = pending.current
      pending.current.frame = 0; pending.current.text = ''
      set(s => ({ stream: { stage, text: ((s.stream?.stage === stage ? s.stream.text : '') + text).slice(-STREAM_MAX) } }))
    }
    const onEvent = (e: AppEvent) => {
      if (e.type === 'project') {
        if (e.project.id !== id) return
        const before = now.current.project, p = e.project
        set(s => {
          const run = p.stages.build.status === 'running', r = s.revising
          return { project: p, ...(r ? { revising: run ? { ...r, sawRun: true } : r.sawRun ? undefined : r } : {}) }
        })
        if (!before || (['capture', 'review', 'plan'] as const).some(k => before.stages[k].status !== p.stages[k].status)) void loadDocs().catch(() => undefined)
        if (before?.stages.build.status !== p.stages.build.status || before?.currentVersion !== p.currentVersion) void loadChat()
        return
      }
      if (e.projectId !== id) return
      if (e.type === 'log') set(s => ({ log: [...s.log.slice(-999), e.entry] }))
      else if (e.type === 'site-changed') { set(s => ({ siteTurn: s.siteTurn + 1 })); void loadChat() }
      else {
        const q = pending.current
        if (q.stage !== e.stage) { q.stage = e.stage; q.text = '' }
        q.text += e.text
        // A timer, not a frame callback: frames pause while the window is hidden.
        q.frame ||= window.setTimeout(flush, 80)
      }
    }
    const off = api.on(onEvent); load()
    return () => { off(); clearTimeout(pending.current.frame); pending.current.frame = 0 }
  }, [id, load, loadDocs, loadChat])

  const revise = useCallback(async (text: string) => {
    const at = new Date().toISOString()
    set(s => ({ chat: [...s.chat, { id: `local-${at}`, at, role: 'user', text }], revising: { since: Date.now(), sawRun: false } }))
    try { await api.run.revise(id, text) } catch (e) { set(s => ({ chat: s.chat.filter(m => m.id !== `local-${at}`), revising: undefined })); throw e }
  }, [id])
  return { ...state, set, load, revise }
}
export type Workspace = Omit<ReturnType<typeof useWorkspace>, 'project'> & { project: Project; go: (s: Stage) => void }
