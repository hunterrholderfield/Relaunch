import { useState } from 'react'
import { ArrowRight } from 'lucide-react'
import type { ScoreKey } from '../../../shared/types'
import { Button, Segmented } from '../ui'
import { Loading, RunAgain, StageEmpty, StageHead, StageNotice } from './frame'
import type { StageProps } from './frame'

const SCORE: Record<ScoreKey, string> = { design: 'Design', content: 'Content', mobile: 'On phones', speed: 'Speed', seo: 'Search', accessibility: 'Accessibility', conversion: 'Getting enquiries', trust: 'Trust' }
const IMPACT = { high: 'High impact', medium: 'Medium impact', low: 'Low impact' }
const band = (n: number) => n < 45 ? 'low' : n < 70 ? 'mid' : 'high'
export function ReviewStage({ ws }: StageProps) {
  const [show, setShow] = useState<'all' | 'high'>('all'), r = ws.review
  if (r === undefined) return <Loading ws={ws} />
  if (!r) return <StageEmpty ws={ws} stage="review" />
  const order = { high: 0, medium: 1, low: 2 }, highs = r.findings.filter(f => f.impact === 'high').length
  const findings = r.findings.filter(f => show === 'all' || f.impact === 'high').toSorted((a, b) => order[a.impact] - order[b.impact])
  return <div className="flow">
    <StageHead title={r.business.name} sub={[r.business.industry, r.business.location].filter(Boolean).join(', ')}><RunAgain ws={ws} stage="review" />{ws.plan && <Button kind="primary" onClick={() => ws.go('plan')}>See the plan<ArrowRight size={16} aria-hidden /></Button>}</StageHead>
    <StageNotice ws={ws} stage="review" />
    <div className="review-top">
      <p className="summary">{r.summary}</p>
      <dl className="who"><dt>Customers</dt><dd>{r.business.audience}</dd><dt>Offer</dt><dd>{r.business.offer}</dd><dt>The site should</dt><dd>{r.business.goal}</dd></dl>
    </div>
    <section aria-labelledby="scores-h"><h2 id="scores-h">Scores out of 100</h2>
      <ul className="scores">{(Object.keys(SCORE) as ScoreKey[]).filter(k => r.scores[k]).map(k => { const { score, note } = r.scores[k], n = Math.min(100, Math.max(0, Math.round(score))); return <li key={k} className={`band-${band(n)}`}><div><b>{SCORE[k]}</b><span className="num">{n}</span></div><div className="meter" aria-hidden><i style={{ width: `${n}%` }} /></div><p>{note}</p></li> })}</ul>
    </section>
    <section aria-labelledby="find-h"><div className="section-head"><h2 id="find-h">What to fix</h2>{highs > 0 && highs < r.findings.length && <Segmented label="Show" value={show} onChange={setShow} options={[{ value: 'all', label: `All ${r.findings.length}` }, { value: 'high', label: `High impact ${highs}` }]} />}</div>
      <ul className="findings">{findings.map((f, i) => <li key={i}><div className="finding-tag"><span className={`impact impact-${f.impact}`}>{IMPACT[f.impact]}</span>{f.page && <small>{f.page}</small>}</div><div><h3>{f.title}</h3><p>{f.detail}</p></div><div className="fix"><span className="label">Fix</span><p>{f.fix}</p></div></li>)}</ul>
    </section>
    <div className="pair-cols">
      <section><h2>Worth keeping</h2><ul className="ticks">{r.keep.map((k, i) => <li key={i}>{k}</li>)}</ul></section>
      <section><h2>Facts the new site repeats exactly</h2><ul className="exact">{r.facts.map((k, i) => <li key={i}>{k}</li>)}</ul></section>
    </div>
  </div>
}
