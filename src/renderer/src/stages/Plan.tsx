import { useEffect, useRef, useState } from 'react'
import type { TextareaHTMLAttributes } from 'react'
import { ArrowDown, ArrowRight, ArrowUp, Check, EllipsisVertical, Hammer, Plus, Trash2 } from 'lucide-react'
import { aiName, type Plan, type PlanPage } from '../../../shared/types'
import { api } from '../api'
import { count, errorText, fullHex, inkOn, runningStage } from '../lib'
import { Button, IconButton, Menu, Note, useConfirm } from '../ui'
import { Loading, RunAgain, StageEmpty, StageHead, StageNotice, useRun } from './frame'
import type { StageProps } from './frame'
import { LAYOUTS, Wire, wireVars } from './Wire'
import type { Layout } from './Wire'

export function PlanStage({ ws }: StageProps) {
  if (ws.plan === undefined) return <Loading ws={ws} />
  if (!ws.plan) return <StageEmpty ws={ws} stage="plan" />
  return <PlanEditor ws={ws} plan={ws.plan} />
}

type Save = 'saved' | 'waiting' | { error: string }
/** Saves shortly after typing stops, before building, and when the view closes. */
function useAutosave(id: string, onSaved: (p: Plan) => void) {
  const [state, setState] = useState<Save>(), next = useRef<Plan>(undefined), timer = useRef<ReturnType<typeof setTimeout>>(undefined), chain = useRef(Promise.resolve())
  const saved = useRef(onSaved); saved.current = onSaved
  const flush = () => {
    clearTimeout(timer.current)
    const plan = next.current
    if (!plan) return chain.current
    next.current = undefined
    const job = chain.current.catch(() => undefined).then(() => api.projects.savePlan(id, plan)).then(() => { saved.current(plan); if (!next.current) setState('saved') }, e => { next.current ??= plan; setState({ error: errorText(e) }); throw e })
    chain.current = job
    return job
  }
  const queue = (p: Plan) => { next.current = p; setState('waiting'); clearTimeout(timer.current); timer.current = setTimeout(() => void flush().catch(() => undefined), 700) }
  useEffect(() => () => { void flush().catch(() => undefined) }, [])
  return { state, queue, flush }
}

function Text({ label, className = '', ...rest }: { label: string } & TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea {...rest} rows={1} aria-label={label} className={`inline ${className}`} />
}

function PlanEditor({ ws, plan: saved }: { ws: StageProps['ws']; plan: Plan }) {
  const [plan, setPlan] = useState(saved), [at, setAt] = useState(0)
  const auto = useAutosave(ws.project.id, p => ws.set({ plan: p })), run = useRun(ws), confirm = useConfirm(), mine = useRef(saved)
  // A plan that Claude rewrote replaces the draft; our own saves coming back do not.
  useEffect(() => { if (auto.state !== 'waiting' && JSON.stringify(saved) !== JSON.stringify(mine.current)) { mine.current = saved; setPlan(saved); setAt(0) } }, [saved])
  const running = runningStage(ws.project), locked = !!running || !!ws.revising, built = ws.project.versions.length > 0
  const edit = (p: Plan) => { mine.current = p; setPlan(p); auto.queue(p) }
  const design = (d: Partial<Plan['design']>) => edit({ ...plan, design: { ...plan.design, ...d } })
  const put = <T,>(list: T[], i: number, v: T) => list.map((x, n) => n === i ? v : x), cut = <T,>(list: T[], i: number) => list.filter((_, n) => n !== i)
  const page = plan.pages[at] ?? plan.pages[0], i = page ? plan.pages.indexOf(page) : 0
  const setPage = (p: PlanPage) => edit({ ...plan, pages: put(plan.pages, i, p) })
  const build = async () => {
    if (built && !await confirm({ title: 'Build again from this plan?', body: <p>{aiName(ws.project.engine)} makes a new version from the plan. Changes you asked for after the last build are not carried over. The current version is kept.</p>, confirm: 'Build again' })) return
    await run.run(async () => { await auto.flush(); ws.set({ stream: undefined }); await api.run.start(ws.project.id, 'build') })
  }
  const vars = wireVars(plan.design.colors)

  return <div className="with-bar"><div className="flow plan">
    <StageHead title={<Text label="Headline" value={plan.headline} disabled={locked} onChange={e => edit({ ...plan, headline: e.target.value })} />}><RunAgain ws={ws} stage="plan" /></StageHead>
    <StageNotice ws={ws} stage="plan" />
    <Text label="Strategy" className="summary" value={plan.strategy} disabled={locked} onChange={e => edit({ ...plan, strategy: e.target.value })} />

    <section aria-labelledby="look-h"><h2 id="look-h">Look and feel</h2>
      <ul className="swatches">{plan.design.colors.map((c, n) => <li key={n} style={{ backgroundColor: fullHex(c.hex), color: inkOn(c.hex) }}>
        <label title="Change colour"><span className="sr">{c.name}, {c.role}</span><input type="color" value={fullHex(c.hex)} disabled={locked} onChange={e => design({ colors: put(plan.design.colors, n, { ...c, hex: e.target.value }) })} /></label>
        <b>{c.name}</b><span>{c.role}</span><code>{fullHex(c.hex)}</code></li>)}</ul>
      <div className="look">
        <div className="type"><span className="label">Headings</span><Text label="Heading font" className="type-name" value={plan.design.fonts.heading} disabled={locked} onChange={e => design({ fonts: { ...plan.design.fonts, heading: e.target.value } })} />
          <span className="label">Body</span><Text label="Body font" className="type-name type-body" value={plan.design.fonts.body} disabled={locked} onChange={e => design({ fonts: { ...plan.design.fonts, body: e.target.value } })} />
          <Text label="Why these fonts" className="muted" value={plan.design.fonts.rationale} disabled={locked} onChange={e => design({ fonts: { ...plan.design.fonts, rationale: e.target.value } })} /></div>
        <dl className="notes">{([['direction', 'Direction'], ['signature', 'What people remember'], ['imagery', 'Pictures']] as const).map(([k, l]) => <div key={k}><dt>{l}</dt><dd><Text label={l} value={plan.design[k]} disabled={locked} onChange={e => design({ [k]: e.target.value })} /></dd></div>)}</dl>
      </div>
    </section>

    <section aria-labelledby="map-h"><h2 id="map-h">Pages</h2>
      <div className="sitemap">{plan.pages.map((p, n) => <button key={p.file} type="button" aria-pressed={p === page} onClick={() => setAt(n)} style={vars}>
        <span className="mini" aria-hidden>{p.sections.slice(0, 9).map((s, k) => <i key={k} className={`mini-${s.layout}`} />)}</span><b>{p.title}</b><small>{p.file}</small></button>)}</div>
      {page && <div className="mock">
        <div className="mock-head"><div><Text label="Page title" className="mock-title" value={page.title} disabled={locked} onChange={e => setPage({ ...page, title: e.target.value })} /><Text label="Page purpose" className="muted" value={page.purpose} disabled={locked} onChange={e => setPage({ ...page, purpose: e.target.value })} /></div>
          {page.replaces.length > 0 && <p className="replaces"><span className="label">Replaces</span>{page.replaces.map(r => <code key={r}>{r}</code>)}</p>}</div>
        <ol className="sections" style={vars}>{page.sections.map((s, n) => {
          const set = (v: Partial<typeof s>) => setPage({ ...page, sections: put(page.sections, n, { ...s, ...v }) })
          const move = (d: number) => { const list = cut(page.sections, n); list.splice(n + d, 0, s); setPage({ ...page, sections: list }) }
          return <li key={n}>
            <Wire layout={s.layout} name={s.name} />
            <div className="section-copy"><div className="section-top"><Text label="Section name" className="section-name" value={s.name} disabled={locked} onChange={e => set({ name: e.target.value })} />
              <select aria-label={`Layout of ${s.name}`} value={s.layout} disabled={locked} onChange={e => set({ layout: e.target.value as Layout })}>{Object.entries(LAYOUTS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
              {!locked && <Menu label={`More for ${s.name}`} icon={EllipsisVertical} items={[{ label: 'Move up', icon: ArrowUp, disabled: n === 0, onSelect: () => move(-1) }, { label: 'Move down', icon: ArrowDown, disabled: n === page.sections.length - 1, onSelect: () => move(1) }, { label: 'Remove section', icon: Trash2, danger: true, onSelect: () => setPage({ ...page, sections: cut(page.sections, n) }) }]} />}</div>
              <Text label={`Words for ${s.name}`} placeholder="What goes here" value={s.content} disabled={locked} onChange={e => set({ content: e.target.value })} /></div></li>
        })}</ol>
        {!locked && <Button icon={Plus} className="add-section" onClick={() => { const list = [...page.sections], end = list.at(-1)?.layout === 'footer' ? list.length - 1 : list.length; list.splice(end, 0, { name: 'New section', layout: 'text', content: '' }); setPage({ ...page, sections: list }) }}>Add section</Button>}
      </div>}
    </section>

    <section aria-labelledby="better-h"><h2 id="better-h">What gets better</h2>
      <ul className="better">{plan.improvements.map((x, n) => <li key={n}><Text label="Now" className="was" value={x.from} disabled={locked} onChange={e => edit({ ...plan, improvements: put(plan.improvements, n, { ...x, from: e.target.value }) })} /><ArrowRight size={16} aria-label="becomes" /><Text label="Becomes" value={x.to} disabled={locked} onChange={e => edit({ ...plan, improvements: put(plan.improvements, n, { ...x, to: e.target.value }) })} />{!locked && <IconButton label="Remove" icon={Trash2} onClick={() => edit({ ...plan, improvements: cut(plan.improvements, n) })} />}</li>)}</ul>
    </section>
    {plan.openQuestions.length > 0 && <section aria-labelledby="ask-h"><h2 id="ask-h">Questions for the business</h2><p className="hint">These do not block building. Remove one once you have the answer and have put it in the plan.</p>
      <ul className="questions">{plan.openQuestions.map((q, n) => <li key={n}><Text label="Question" value={q} disabled={locked} onChange={e => edit({ ...plan, openQuestions: put(plan.openQuestions, n, e.target.value) })} />{!locked && <IconButton label="Remove question" icon={Check} onClick={() => edit({ ...plan, openQuestions: cut(plan.openQuestions, n) })} />}</li>)}</ul></section>}
  </div>
  <footer className="actionbar">
    {typeof auto.state === 'object' ? <Note kind="error" action={<Button onClick={() => void auto.flush().catch(() => undefined)}>Save again</Button>}>Your changes are not saved. {auto.state.error}</Note>
      : run.error ? <p className="field-error" role="alert">{run.error}</p>
      : <p role="status">{locked ? `The plan can be edited once ${aiName(ws.project.engine)} has finished working.` : auto.state === 'waiting' ? 'Saving' : auto.state === 'saved' ? 'Changes saved' : `${count(plan.pages.length, 'page')}. Click any words to change them.`}</p>}
    {running === 'build' || ws.revising ? <Button onClick={() => ws.go('build')}>See the build</Button> : <Button kind="primary" big icon={Hammer} busy={run.busy} disabled={locked || !plan.pages.length} onClick={build}>{built ? 'Build again from this plan' : 'Approve and build'}</Button>}
  </footer></div>
}
