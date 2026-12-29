import type { ReactNode } from 'react'
import { RotateCw } from 'lucide-react'
import { aiName, type Stage } from '../../../shared/types'
import type { Nav } from '../App'
import { api } from '../api'
import { RUN_STAGES, STAGES, STAGE_DOING, STAGE_NAME, duration, runningStage, useNow, viewStatus } from '../lib'
import type { RunStage } from '../lib'
import { LogList, StreamText } from '../screens/Workspace'
import type { Workspace } from '../screens/workspace-data'
import { Button, Note, useAction, useConfirm } from '../ui'

export interface StageProps { ws: Workspace; nav: Nav }
const EXPECT: Record<Stage, { what: string }> = {
  capture: { what: 'Relaunch opens the current website, visits its pages, and saves screenshots, words, pictures and contact details.' },
  review: { what: 'The AI scores the current website and lists what to fix and what to keep.' },
  plan: { what: 'The AI writes a mock-up plan: colours, type, pages, and the words for every section. You can edit all of it.' },
  build: { what: 'The AI builds the new website from the plan. You see it here and can ask for changes.' },
  publish: { what: 'Put the new website online at a temporary address and send the link to the business.' },
  golive: { what: 'When the business agrees, move their domain to the new website.' }
}

export function StageHead({ title, sub, children }: { title: ReactNode; sub?: ReactNode; children?: ReactNode }) {
  return <header className="stage-head"><div><h1>{title}</h1>{sub && <p>{sub}</p>}</div>{children && <div className="row">{children}</div>}</header>
}

export function useRun(ws: Workspace) {
  const act = useAction(), confirm = useConfirm()
  const start = (from: RunStage) => act.run(async () => { ws.set({ stream: undefined }); await api.run.start(ws.project.id, from) })
  const again = async (from: RunStage) => {
    const later = RUN_STAGES.slice(RUN_STAGES.indexOf(from) + 1).filter(s => ws.project.stages[s].status === 'done').map(s => STAGE_NAME[s].toLowerCase())
    if (await confirm({ title: `Run ${STAGE_NAME[from].toLowerCase()} again?`, body: <p>{later.length ? `This replaces the current ${STAGE_NAME[from].toLowerCase()} and everything after it (${later.join(', ')}).` : `This replaces the current ${STAGE_NAME[from].toLowerCase()}.`}{from !== 'capture' || later.length ? ' It uses more tokens.' : ''}{ws.project.versions.length > 0 && ' Earlier versions of the new website are kept.'}</p>, confirm: 'Run again' })) await start(from)
  }
  return { ...act, start, again }
}
export function RunAgain({ ws, stage }: { ws: Workspace; stage: RunStage }) {
  const run = useRun(ws)
  return <>{run.error && <span className="field-error" role="alert">{run.error}</span>}<Button icon={RotateCw} busy={run.busy} disabled={!!runningStage(ws.project) || !!ws.revising} onClick={() => run.again(stage)}>Run again</Button></>
}

/** What a stage shows when it has no result yet. */
export function StageEmpty({ ws, stage }: { ws: Workspace; stage: RunStage }) {
  const { project: p } = ws, st = viewStatus(p, stage, ws.log), run = useRun(ws), running = runningStage(p)
  const at = STAGES.indexOf(stage), missing = RUN_STAGES.slice(0, at).find(s => p.stages[s].status !== 'done')
  if (st === 'running') return <Running ws={ws} stage={stage} />
  if (st === 'done') return <Blank title="The result is missing" text={`The saved ${STAGE_NAME[stage].toLowerCase()} could not be found in the project folder.`}><Button kind="primary" busy={run.busy} onClick={() => run.start(stage)}>Run {STAGE_NAME[stage].toLowerCase()} again</Button></Blank>
  if (st === 'error' || st === 'stopped') return <Blank title={st === 'error' ? `${STAGE_NAME[stage]} did not finish` : `${STAGE_NAME[stage]} was stopped`} text={st === 'error' ? p.stages[stage].error ?? 'Something went wrong.' : 'Nothing is lost. Earlier stages are saved, and this one starts from its beginning.'} error={st === 'error'}>
    <Button kind="primary" icon={RotateCw} busy={run.busy} disabled={!!running} onClick={() => run.start(stage)}>{st === 'error' ? 'Try again' : 'Start again'}</Button>{run.error && <p className="field-error" role="alert">{run.error}</p>}</Blank>
  return <Blank title={running ? `${STAGE_NAME[stage]} comes after ${STAGE_NAME[running].toLowerCase()}` : `${STAGE_NAME[stage]} has not started`} text={EXPECT[stage].what}>
    {running ? <Button onClick={() => ws.go(running)}>See {STAGE_NAME[running].toLowerCase()}</Button> : <Button kind="primary" busy={run.busy} onClick={() => run.start(missing ?? stage)}>Start {STAGE_NAME[missing ?? stage].toLowerCase()}</Button>}
    {run.error && <p className="field-error" role="alert">{run.error}</p>}</Blank>
}
export function Blank({ title, text, error, children }: { title: string; text: ReactNode; error?: boolean; children?: ReactNode }) {
  return <div className="blank"><div className="blank-in"><h1>{title}</h1><p className={error ? 'blank-error' : undefined}>{text}</p><div className="row">{children}</div></div></div>
}
export const notReached = (stage: Stage) => EXPECT[stage].what

function Running({ ws, stage }: { ws: Workspace; stage: RunStage }) {
  const started = ws.project.stages[stage].startedAt, now = useNow(1000)
  const mine = ws.log.filter(e => e.stage === stage && (!started || e.at >= started))
  return <div className="running">
    <StageHead title={STAGE_DOING[stage]} sub={EXPECT[stage].what}>{started && <span className="num elapsed">{duration(now - Date.parse(started))}</span>}</StageHead>
    <div className="sweep" aria-hidden><i /></div>
    <div className={stage === 'capture' ? 'running-one' : 'running-two'}><LogList log={mine} />{stage !== 'capture' && <StreamText running text={ws.stream?.stage === stage ? ws.stream.text : undefined} />}</div>
  </div>
}

/** Sits above an existing result when that stage is running again or its last run failed. */
export function StageNotice({ ws, stage }: { ws: Workspace; stage: RunStage }) {
  const st = viewStatus(ws.project, stage, ws.log), busy = runningStage(ws.project), run = useRun(ws)
  if (st === 'running' && !ws.revising) return <Note title={`${STAGE_DOING[stage]}`}>{stage === 'build' && !ws.project.currentVersion ? `The page below updates as ${aiName(ws.project.engine)} works.` : 'You are looking at the previous result until this finishes.'}</Note>
  if (st === 'error') return <Note kind="error" title={`The last ${STAGE_NAME[stage].toLowerCase()} did not finish`} action={<Button busy={run.busy} onClick={() => run.start(stage)}>Try again</Button>}>{run.error ?? ws.project.stages[stage].error}</Note>
  if (st === 'stopped') return <Note kind="warn" title={`The last ${STAGE_NAME[stage].toLowerCase()} was stopped`} action={<Button busy={run.busy} onClick={() => run.start(stage)}>Start again</Button>}>{run.error ?? 'This is the previous result.'}</Note>
  // An earlier stage ran again, so this result no longer matches it.
  if (st === 'idle') return busy && !ws.revising ? <Note title="This is the previous result">{STAGE_NAME[stage]} runs again after {STAGE_NAME[busy].toLowerCase()} finishes.</Note>
    : <Note kind="warn" title="This is from before the last changes" action={<Button busy={run.busy} onClick={() => run.start(stage)}>Run {STAGE_NAME[stage].toLowerCase()} again</Button>}>{run.error ?? 'An earlier stage has run since.'}</Note>
  return null
}
export function Loading({ ws }: { ws: Workspace }) { return ws.error ? <Note kind="error" action={<Button onClick={ws.load}>Try again</Button>}>{ws.error}</Note> : <div className="skeleton-page" role="status" aria-label="Loading"><i /><i /><i /></div> }
