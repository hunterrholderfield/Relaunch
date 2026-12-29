import { useEffect, useRef, useState } from 'react'
import { ArrowRight, Check, ClipboardList, RotateCw } from 'lucide-react'
import type { DnsChange, DnsRecord, GoLive } from '../../../shared/types'
import { api } from '../api'
import { HOST_NAME, ago, apexOf, count, parseAddress, runningStage, useNow } from '../lib'
import { Button, CopyButton, Field, LinkOut, Note, useAction, useToast } from '../ui'
import { Blank, StageHead, notReached } from './frame'
import type { StageProps } from './frame'

const EVERY = 60_000
export function GoLiveStage({ ws }: StageProps) {
  const { project: p } = ws, g = p.golive, d = p.deployment, [changing, setChanging] = useState(false)
  if (!g && (!d || d.host === 'cloudflare-temp')) return <Blank title={d ? 'Publish somewhere permanent first' : 'Publish a preview first'} text={d ? 'Temporary links expire, so they cannot hold a real domain. Publish to Vercel or Netlify, then come back.' : notReached('golive')}><Button kind="primary" onClick={() => ws.go('publish')}>Go to publish</Button></Blank>
  return !g || changing ? <Prepare ws={ws} onDone={() => setChanging(false)} cancel={g ? () => setChanging(false) : undefined} /> : <Records ws={ws} g={g} onChange={() => setChanging(true)} />
}

function Prepare({ ws, onDone, cancel }: { ws: StageProps['ws']; onDone: () => void; cancel: (() => void) | undefined }) {
  const { project: p } = ws, [domain, setDomain] = useState(p.golive?.domain ?? apexOf(p.sourceUrl)), [agreed, setAgreed] = useState(false), prep = useAction()
  const parsed = parseAddress(domain), busy = prep.busy || p.stages.golive.status === 'running', host = p.deployment && p.deployment.host !== 'cloudflare-temp' ? HOST_NAME[p.deployment.host] : undefined
  const otherWork = !!ws.revising || (!!runningStage(p) && !busy), clean = parsed.url && new URL(parsed.url).hostname
  const go = async () => { if (await prep.run(async () => { const golive = await api.golive.prepare(p.id, clean!); ws.set(s => s.project ? { project: { ...s.project, golive } } : {}) })) onDone() }
  const error = prep.error ?? (!busy && p.stages.golive.status === 'error' ? p.stages.golive.error : undefined)
  return <form className="flow narrow" onSubmit={e => { e.preventDefault(); if (agreed && clean && !otherWork) void go() }}>
    <StageHead title="Go live on the real domain" sub="Nothing changes for visitors until the DNS records are changed. This step works out which ones." />
    {error && <Note kind="error" title="Could not prepare the domain">{error}</Note>}
    <Field label="Domain" error={parsed.error} hint="The address visitors type, without www.">{f => <input {...f} type="text" className="domain-input" spellCheck={false} value={domain} disabled={busy} onChange={e => setDomain(e.target.value)} />}</Field>
    <label className="agree"><input type="checkbox" checked={agreed} disabled={busy} onChange={e => setAgreed(e.target.checked)} /><span><b>The business has agreed to replace their website</b><small>Only the owner of the domain can approve this.</small></span></label>
    <div className="what-next"><h2>What happens next</h2><ol><li>{host ?? 'Your host'} is told to expect {clean ?? 'the domain'}.</li><li>The new website is published again without the concept ribbon, and search engines are allowed to list it.</li><li>Relaunch reads the current DNS records, saves a copy, and shows exactly what to change.</li></ol></div>
    <div className="row"><Button type="submit" kind="primary" big busy={busy} disabled={!agreed || !clean || otherWork}>{busy ? 'Preparing' : 'Prepare the domain'}</Button>{cancel && <Button onClick={cancel} disabled={busy}>Cancel</Button>}{otherWork && <p className="hint">Available when Claude has finished working.</p>}</div>
  </form>
}

function Records({ ws, g, onChange }: { ws: StageProps['ws']; g: GoLive; onChange: () => void }) {
  const id = ws.project.id, live = g.status === 'live', check = useAction(), text = useAction(), toast = useToast(), latest = useRef(() => {})
  latest.current = () => void check.run(async () => { const golive = await api.golive.check(id); ws.set(s => s.project ? { project: { ...s.project, golive } } : {}) })
  useEffect(() => { if (live) return; if (!g.checkedAt || Date.now() - Date.parse(g.checkedAt) > EVERY) latest.current(); const t = setInterval(() => latest.current(), EVERY); return () => clearInterval(t) }, [live])
  const now = useNow(5000), todo = g.changes.filter(c => c.action !== 'keep'), keep = g.changes.filter(c => c.action === 'keep'), done = todo.filter(c => c.done).length
  const copyText = () => text.run(async () => { await navigator.clipboard.writeText(await api.golive.instructions(id)); toast('Instructions copied. Paste them into an email.') })
  return <div className="flow">
    <StageHead title={live ? `${g.domain} is live` : `Point ${g.domain} at the new website`} sub={live ? 'Visitors now see the new website.' : `${done} of ${count(todo.length, 'change')} in place. DNS changes can take from a few minutes to a day to spread.`}>
      <Button onClick={onChange}>Use another domain</Button>{live ? <LinkOut href={`https://${g.domain}`}>Open {g.domain}</LinkOut> : <Button kind="primary" icon={RotateCw} busy={check.busy} onClick={() => latest.current()}>{check.busy ? 'Checking' : 'Check now'}</Button>}</StageHead>
    {live && <div className="live crop"><span className="live-mark"><Check size={26} aria-hidden /></span><div><strong>The switch is done</strong><p>{g.sslReady ? 'The domain points at the new website and the secure connection is working.' : 'The domain points at the new website. The secure connection is still being set up, which usually takes a few minutes.'} Keep the old hosting for a week or two in case something was missed.</p></div></div>}
    {check.error && <Note kind="error" title="The check did not work" action={<Button busy={check.busy} onClick={() => latest.current()}>Try again</Button>}>{check.error}</Note>}
    {text.error && <Note kind="error">{text.error}</Note>}
    {!live && g.warnings.length > 0 && <Note kind="warn" title="Before you change anything"><ul>{g.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul></Note>}
    <div className="provider"><div><span className="label">DNS is managed at</span><b>{g.dnsProvider.name}</b>{g.dnsProvider.url && <LinkOut href={g.dnsProvider.url}>Open {g.dnsProvider.name}</LinkOut>}<small>{g.dnsProvider.nameservers.join(', ')}</small></div>
      {!live && <Button icon={ClipboardList} busy={text.busy} onClick={copyText}>Copy instructions for the client</Button>}</div>
    <section aria-labelledby="todo-h"><div className="section-head"><h2 id="todo-h">{live ? 'What changed' : 'Change these'}</h2><p className="hint" role="status">{live ? '' : `Checks every minute while this page is open.${g.checkedAt ? ` Last checked ${ago(g.checkedAt, now)}.` : ''}`}</p></div>
      <DnsTable rows={todo} /></section>
    {keep.length > 0 && <section aria-labelledby="keep-h"><h2 id="keep-h">Leave these alone</h2><p className="hint">Email and other services depend on them.</p><DnsTable rows={keep} quiet /></section>}
    <details className="rollback"><summary>Old values, in case you need to go back</summary><p>These are the records from before any change. Putting them back brings the old website back.</p>
      <div className="table-wrap"><table className="dns"><thead><tr><th>Type</th><th>Name</th><th>Value</th></tr></thead><tbody>{g.current.map((r, i) => <tr key={i}><td><code>{r.type}</code></td><td><Value text={r.name} /></td><td><Value r={r} text={r.value} /></td></tr>)}</tbody></table></div>
      <CopyButton text={g.current.map(r => [r.type, r.name, r.priority ?? '', r.value].filter(x => x !== '').join('\t')).join('\n')}>Copy old values</CopyButton></details>
    {!live && <div className="row end"><Button kind="quiet" onClick={() => ws.go('publish')}>See the published site<ArrowRight size={16} aria-hidden /></Button></div>}
  </div>
}
const ACTION: Record<DnsChange['action'], string> = { add: 'Add', replace: 'Change', remove: 'Delete', keep: 'Keep' }
function Value({ text, r }: { text: string; r?: DnsRecord }) { return <span className="value"><code>{text}</code><CopyButton text={text} label={`Copy ${text}`} />{r?.priority !== undefined && <small>priority {r.priority}</small>}</span> }
function DnsTable({ rows, quiet }: { rows: DnsChange[]; quiet?: boolean }) {
  if (!rows.length) return <p className="empty">Nothing to change.</p>
  return <div className="table-wrap"><table className="dns"><thead><tr>{!quiet && <><th className="c-done">In place</th><th className="c-act">Do this</th></>}<th className="c-type">Type</th><th className="c-name">Name</th><th>Value</th><th className="c-why">Why</th></tr></thead>
    <tbody>{rows.map((c, i) => <tr key={i} className={c.done && !quiet ? 'is-done' : undefined}>
      {!quiet && <><td><span className={c.done ? 'done-mark on' : 'done-mark'} role="img" aria-label={c.done ? 'In place' : 'Not yet'}>{c.done && <Check size={13} aria-hidden />}</span></td><td><span className={`act act-${c.action}`}>{ACTION[c.action]}</span></td></>}
      <td><code>{c.record.type}</code></td><td><Value text={c.record.name} /></td>
      <td>{c.action === 'remove' ? <span className="value"><code>{c.record.value}</code></span> : <Value text={c.record.value} r={c.record} />}{c.action === 'replace' && c.previous && <span className="old-value">was <s>{c.previous.type !== c.record.type ? `${c.previous.type} ` : ''}{c.previous.value}</s></span>}{c.record.ttl !== undefined && !quiet && c.action !== 'remove' && <span className="old-value">TTL {c.record.ttl}</span>}</td><td className="why">{c.why}</td></tr>)}</tbody></table></div>
}
