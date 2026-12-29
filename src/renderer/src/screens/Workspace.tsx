import { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, ChevronUp, FolderOpen, SlidersHorizontal, Square } from 'lucide-react'
import { aiName, isSignIn } from '../../../shared/types'
import type { Project, Stage } from '../../../shared/types'
import type { Nav } from '../App'
import { api } from '../api'
import { ENGINE_NAME, EFFORTS, RUN_STAGES, STAGES, STAGE_DOING, STAGE_NAME, clock, compact, currentStage, domainOf, duration, engineReady, errorText, money, runningStage, useNow, viewStatus } from '../lib'
import { BuildStage } from '../stages/Build'
import { CaptureStage } from '../stages/Capture'
import { GoLiveStage } from '../stages/GoLive'
import { PlanStage } from '../stages/Plan'
import { PublishStage } from '../stages/Publish'
import { ReviewStage } from '../stages/Review'
import { Button, Dialog, Field, IconButton, LinkOut, LoadError, Spinner, Toggle, cx, useAction, useLoad, useToast } from '../ui'
import type { ViewStatus } from '../lib'
import { EnginePicker } from './ModelPicker'
import type { EngineChoice } from './ModelPicker'
import { useWorkspace } from './workspace-data'
import type { Workspace as Ws } from './workspace-data'

export function Workspace({ nav, id, onTitle }: { nav: Nav; id: string; onTitle: (t: string) => void }) {
  const data = useWorkspace(id), { project } = data
  const [picked, go] = useState<Stage>(), [options, setOptions] = useState(false)
  const running = project && runningStage(project), wasRunning = useRef(running)
  // While Claude moves from stage to stage, the view follows unless the person has gone to look at something else.
  useEffect(() => {
    if (!project) return
    if (!picked) go(currentStage(project, data.log))
    else if (running && running !== wasRunning.current && (!wasRunning.current || picked === wasRunning.current) && RUN_STAGES.includes(running as never) && !data.revising) go(running)
    wasRunning.current = running ?? wasRunning.current
  }, [project, running])
  useEffect(() => { if (project) onTitle(project.name) }, [project?.name])

  if (!project || !picked) return <main className="page">{data.error ? <LoadError error={data.error} retry={data.load} /> : <Spinner label="Opening project" />}</main>
  const ws: Ws = { ...data, project, go }
  const Stage = { capture: CaptureStage, review: ReviewStage, plan: PlanStage, build: BuildStage, publish: PublishStage, golive: GoLiveStage }[picked]
  return <div className="work">
    <aside className="rail">
      <div className="rail-id"><b>{project.name}</b><LinkOut href={project.sourceUrl}>{domainOf(project.sourceUrl)}</LinkOut></div>
      <nav aria-label="Stages"><ol className="stages">{STAGES.map(s => {
        const st = s === 'golive' && project.golive?.status === 'live' ? 'done' : viewStatus(project, s, data.log)
        return <li key={s} className={`st-${st}`}><button type="button" aria-current={picked === s ? 'step' : undefined} onClick={() => go(s)}><i className="tick" aria-hidden /><span>{STAGE_NAME[s]}<small>{stageNote(project, s, st)}</small></span></button></li>
      })}</ol></nav>
      <div className="rail-foot">
        <button type="button" className="engine" onClick={() => setOptions(true)} aria-haspopup="dialog"><SlidersHorizontal size={15} aria-hidden /><span><ModelName project={project} ready={engineReady(nav.settings, project.engine)} /><small>{ENGINE_NAME[project.engine]}, {EFFORTS.find(e => e.value === project.effort)?.label.toLowerCase()} effort</small></span></button>
      </div>
    </aside>
    <div className="work-main">
      <main className={cx('stage-view', `stage-${picked}`)} key={picked} aria-label={STAGE_NAME[picked]}><Stage ws={ws} nav={nav} /></main>
      <Activity ws={ws} />
    </div>
    {options && <Options project={project} nav={nav} onClose={() => setOptions(false)} />}
  </div>
}

function stageNote(p: Project, s: Stage, st: ViewStatus): string {
  if (s === 'golive' && p.golive && st !== 'running') return p.golive.status === 'live' ? 'Live' : 'Waiting for DNS'
  if (s === 'publish' && st === 'done' && p.deployment && p.deployment.versionId !== p.currentVersion) return 'Newer version ready'
  return { idle: 'Not started', running: 'Working', done: 'Done', error: 'Needs attention', stopped: 'Stopped' }[st]
}
function ModelName({ project, ready }: { project: Project; ready: boolean }) {
  const list = useLoad(async () => ready ? await api.models.list(project.engine) : [], [project.engine, ready])
  return <b>{list.data?.find(m => m.id === project.model)?.name ?? project.model}</b>
}

function Options({ project, nav, onClose }: { project: Project; nav: Nav; onClose: () => void }) {
  const [choice, setChoice] = useState<EngineChoice>({ engine: project.engine, model: project.model, effort: project.effort })
  const [name, setName] = useState(project.name), [brief, setBrief] = useState(project.brief), [pause, setPause] = useState(project.pauseAfterPlan)
  const save = useAction(), toast = useToast()
  const submit = async () => { if (await save.run(() => api.projects.update(project.id, { ...choice, name: name.trim() || project.name, brief: brief.trim(), pauseAfterPlan: pause }))) onClose() }
  return <Dialog wide title="Project settings" onClose={onClose} footer={<>
    <Button kind="quiet" icon={FolderOpen} onClick={() => void api.projects.openFolder(project.id).catch(e => toast(errorText(e), 'error'))}>Open project folder</Button>
    {save.error ? <p className="field-error" role="alert">{save.error}</p> : <p className="hint">Changes apply from the next thing {aiName(choice.engine)} does.</p>}
    <Button kind="primary" busy={save.busy} disabled={!engineReady(nav.settings, choice.engine)} onClick={submit}>Save</Button></>}>
    <div className="stack">
      <EnginePicker value={choice} onChange={setChoice} settings={nav.settings} onSettings={nav.setSettings} />
      <Field label="Project name">{p => <input {...p} type="text" value={name} onChange={e => setName(e.target.value)} />}</Field>
      <Field label={`Anything ${aiName(choice.engine)} should know?`}>{p => <textarea {...p} rows={4} value={brief} onChange={e => setBrief(e.target.value)} />}</Field>
      <Toggle label="Pause after the plan so I can edit it" checked={pause} onChange={setPause} />
    </div>
  </Dialog>
}

function Activity({ ws }: { ws: Ws }) {
  const { project: p, log, stream } = ws, [open, setOpen] = useState(false), stop = useAction()
  const running = runningStage(p), now = useNow(1000, !!running), last = log.at(-1)
  const used = p.usage.inputTokens + p.usage.outputTokens + p.usage.cacheReadTokens + p.usage.cacheWriteTokens
  const startedAt = running && p.stages[running].startedAt
  return <section className="activity" aria-label="Activity">
    {open && <div className="activity-panel" id="activity-panel"><LogList log={log} /><StreamText text={stream?.text} running={!!running} /></div>}
    <div className="activity-bar">
      <i className={cx('dot', running && 'is-on')} aria-hidden />
      <span className="activity-text"><span className="activity-now">{running ? (last?.stage === running ? last.message : STAGE_DOING[running]) : last ? last.message : 'Nothing has run yet'}</span></span>
      {stop.error && <span className="field-error" role="alert">{stop.error}</span>}
      {startedAt && <span className="num" title="Time on this stage">{duration(now - Date.parse(startedAt))}</span>}
      {used > 0 && <span className="num" title={`${p.usage.inputTokens.toLocaleString('en')} in, ${p.usage.outputTokens.toLocaleString('en')} out, ${p.usage.cacheReadTokens.toLocaleString('en')} read from cache`}>{compact(used)} tokens</span>}
      {!isSignIn(p.engine) && (p.usage.costUsd > 0 || used > 0) && <span className="num cost" title="Cost of this project so far">{money(p.usage.costUsd)}</span>}
      {running && <Button icon={Square} busy={stop.busy} onClick={() => stop.run(() => api.run.stop(p.id))}>Stop</Button>}
      <IconButton label={open ? 'Hide activity' : 'Show activity'} aria-expanded={open} aria-controls="activity-panel" icon={open ? ChevronDown : ChevronUp} onClick={() => setOpen(o => !o)} />
    </div>
    <span className="sr" role="status" aria-live="polite">{last?.message}</span>
  </section>
}

function useStickyScroll<T extends HTMLElement>(dep: unknown) {
  const ref = useRef<T>(null), stuck = useRef(true)
  useEffect(() => { const el = ref.current; if (el && stuck.current) el.scrollTop = el.scrollHeight }, [dep])
  return { ref, onScroll: () => { const el = ref.current; if (el) stuck.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40 } }
}
export function LogList({ log }: { log: Ws['log'] }) {
  const stick = useStickyScroll<HTMLOListElement>(log.length)
  const rows = useMemo(() => log.map((e, i) => <li key={i} className={`log-${e.level}`}><time dateTime={e.at}>{clock(e.at)}</time><span>{e.message}</span></li>), [log])
  return <ol className="log" {...stick} tabIndex={0} aria-label="Log">{rows.length ? rows : <li><span>Nothing yet</span></li>}</ol>
}
export function StreamText({ text, running }: { text: string | undefined; running: boolean }) {
  const stick = useStickyScroll<HTMLPreElement>(text)
  return <pre className="stream" {...stick} tabIndex={0} aria-label="What is being written">{text ? <>{text}{running && <i className="caret" aria-hidden />}</> : <span className="muted">{running ? 'Waiting for the first words' : 'What Claude writes shows up here while it works.'}</span>}</pre>
}
