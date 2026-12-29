import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ArrowRight, ExternalLink, History, MessageSquare, Monitor, RotateCw, Send, Smartphone, Tablet } from 'lucide-react'
import { aiName } from '../../../shared/types'
import { api, media } from '../api'
import { ago, errorText, openLink, runningStage } from '../lib'
import { Button, IconButton, LoadError, Segmented, Shot, Spinner, useAction, useConfirm, useLoad, useToast } from '../ui'
import { StageEmpty, StageNotice } from './frame'
import type { StageProps } from './frame'

const WIDTH = { desktop: 1280, tablet: 820, mobile: 390 }
type Size = keyof typeof WIDTH
export function BuildStage({ ws }: StageProps) {
  const { project: p } = ws, building = p.stages.build.status === 'running' && !ws.revising
  // While the first build runs, pages show up as soon as they are written.
  if (!p.versions.length && !(building && ws.siteTurn > 0)) return <StageEmpty ws={ws} stage="build" />
  return <Built ws={ws} />
}

function Built({ ws }: { ws: StageProps['ws'] }) {
  const { project: p } = ws
  const pages = p.versions.find(v => v.id === p.currentVersion)?.pages ?? ws.plan?.pages.map(x => x.file) ?? ['index.html']
  const [file, setFile] = useState('index.html'), [size, setSize] = useState<Size>('desktop'), [side, setSide] = useState<'new' | 'old'>('new'), [tab, setTab] = useState<'chat' | 'versions'>('chat'), [turn, setTurn] = useState(0)
  const page = pages.includes(file) ? file : pages[0] ?? 'index.html', base = useLoad(() => api.preview.url(p.id), [p.id])
  const href = base.data && new URL(page, base.data.endsWith('/') ? base.data : `${base.data}/`).href
  const planned = ws.plan?.pages.find(x => x.file === page), old = ws.capture?.pages.find(c => planned?.replaces.includes(c.path)) ?? ws.capture?.pages[0]
  const oldShot = old && (size === 'mobile' ? old.screenshotMobile : old.screenshotFull ?? old.screenshotDesktop)
  return <div className="build">
    <div className="build-main">
      <h1 className="sr">The new website</h1>
      <div className="build-bar">
        <select aria-label="Page" value={page} onChange={e => setFile(e.target.value)}>{pages.map(f => <option key={f} value={f}>{ws.plan?.pages.find(x => x.file === f)?.title ?? f}</option>)}</select>
        <Segmented label="Compare" value={side} onChange={setSide} options={[{ value: 'old', label: 'Before' }, { value: 'new', label: 'After' }]} />
        <Segmented label="Screen size" value={size} onChange={setSize} options={[{ value: 'desktop', label: 'Computer', icon: Monitor }, { value: 'tablet', label: 'Tablet', icon: Tablet }, { value: 'mobile', label: 'Phone', icon: Smartphone }]} />
        <span className="push" /><IconButton label="Reload preview" icon={RotateCw} onClick={() => setTurn(t => t + 1)} />
        <IconButton label="Open in browser" icon={ExternalLink} disabled={!href} onClick={() => href && openLink(href)} />
        {p.versions.length > 0 && <Button kind="primary" onClick={() => ws.go('publish')}>Publish<ArrowRight size={16} aria-hidden /></Button>}
      </div>
      <StageNotice ws={ws} stage="build" />
      {base.error ? <LoadError error={base.error} retry={base.reload} />
        : <Stage width={WIDTH[size]}>{side === 'old'
          ? <div className="old-shot" tabIndex={0} aria-label="Current website, scrolls"><Shot src={oldShot ? media(p.id, oldShot) : undefined} alt="The current website" /></div>
          : href ? <iframe key={`${ws.siteTurn}-${turn}-${p.currentVersion}`} title="Preview of the new website" src={href} sandbox="allow-scripts allow-forms allow-same-origin" referrerPolicy="no-referrer" /> : <Spinner label="Opening preview" />}</Stage>}
    </div>
    <aside className="build-side">
      <div role="tablist" aria-label="Changes and versions" className="tabs" onKeyDown={e => { if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { const t = tab === 'chat' ? 'versions' : 'chat'; setTab(t); document.getElementById(`tab-${t}`)?.focus() } }}>
        {([['chat', 'Changes', MessageSquare], ['versions', 'Versions', History]] as const).map(([k, l, I]) => <button key={k} id={`tab-${k}`} role="tab" type="button" aria-selected={tab === k} aria-controls="side-panel" tabIndex={tab === k ? 0 : -1} onClick={() => setTab(k)}><I size={15} aria-hidden />{l}</button>)}</div>
      <div id="side-panel" role="tabpanel" aria-labelledby={`tab-${tab}`}>{tab === 'chat' ? <Chat ws={ws} page={page} /> : <Versions ws={ws} />}</div>
    </aside>
  </div>
}

/** Draws its child at a real device width and scales it to fit, so breakpoints behave as they would for a visitor. */
function Stage({ width, children }: { width: number; children: React.ReactNode }) {
  const box = useRef<HTMLDivElement>(null), [room, setRoom] = useState({ w: 0, h: 0 })
  useLayoutEffect(() => { const el = box.current!, read = () => setRoom({ w: el.clientWidth, h: el.clientHeight }); read(); const o = new ResizeObserver(read); o.observe(el); return () => o.disconnect() }, [])
  const pad = 28, scale = Math.min(1, Math.max(.1, (room.w - pad * 2) / width)), h = Math.max(100, room.h - pad * 2)
  return <div className="viewport" ref={box}><div className="viewport-size num">{width} px{scale < .995 ? ` at ${Math.round(scale * 100)}%` : ''}</div>
    {room.w > 0 && <div className="crop viewport-frame" style={{ width: width * scale, height: h }}><div style={{ width, height: h / scale, transform: `scale(${scale})` }}>{children}</div></div>}</div>
}

function Chat({ ws, page }: { ws: StageProps['ws']; page: string }) {
  const [text, setText] = useState(''), send = useAction(), end = useRef<HTMLDivElement>(null), working = !!ws.revising
  const busy = working || !!runningStage(ws.project)
  useEffect(() => { end.current?.scrollIntoView({ block: 'nearest' }) }, [ws.chat.length, working])
  const submit = async () => { const t = text.trim(); if (!t || busy) return; setText(''); if (!await send.run(() => ws.revise(t))) setText(t) }
  return <div className="chat">
    <div className="chat-list" role="log" aria-label="Changes you asked for" tabIndex={0}>
      {!ws.chat.length && <div className="chat-empty"><p>Ask for a change in your own words.</p>{['Make the phone number bigger on phones', 'Use a calmer tone on the home page', 'Move the reviews higher up'].map(s => <button key={s} type="button" onClick={() => setText(s)}>{s}</button>)}</div>}
      {ws.chat.map(m => <div key={m.id} className={`msg msg-${m.role}`}><span className="sr">{m.role === 'user' ? 'You' : aiName(ws.project.engine)}</span><p>{m.text}</p><time dateTime={m.at}>{ago(m.at)}</time></div>)}
      {working && <div className="msg msg-assistant msg-busy" role="status"><p>{ws.log.at(-1)?.stage === 'build' && Date.parse(ws.log.at(-1)!.at) >= ws.revising!.since - 1000 ? ws.log.at(-1)!.message : 'Working on it'}</p><div className="sweep"><i /></div></div>}
      <div ref={end} />
    </div>
    <form onSubmit={e => { e.preventDefault(); void submit() }}>
      {send.error && <p className="field-error" role="alert">{send.error}</p>}
      <label className="sr" htmlFor="ask">Ask for a change</label>
      <textarea id="ask" rows={3} placeholder={page === 'index.html' ? 'Ask for a change' : `Ask for a change. You are looking at ${page}`} value={text} onChange={e => setText(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void submit() } }} />
      <div className="row"><span className="hint">{busy && !working ? 'Available when the build finishes' : 'Shift and Enter for a new line'}</span><Button type="submit" kind="primary" icon={Send} disabled={busy || !text.trim()}>Send</Button></div>
    </form>
  </div>
}

function Versions({ ws }: { ws: StageProps['ws'] }) {
  const { project: p } = ws, confirm = useConfirm(), toast = useToast(), [busy, setBusy] = useState<string>()
  const restore = async (id: string, label: string) => {
    if (!await confirm({ title: 'Go back to this version?', body: <p>The preview changes to "{label}". The version you have now stays in this list.</p>, confirm: 'Restore' })) return
    setBusy(id)
    try { ws.set({ project: await api.run.restoreVersion(p.id, id) }); toast('Version restored') } catch (e) { toast(errorText(e), 'error') } finally { setBusy(undefined) }
  }
  if (!p.versions.length) return <p className="empty">Versions show up here after the first build.</p>
  return <ol className="versions">{p.versions.toSorted((a, b) => b.createdAt.localeCompare(a.createdAt)).map(v => <li key={v.id} aria-current={v.id === p.currentVersion || undefined}>
    <div><b>{v.label}</b><small>{ago(v.createdAt)}{p.deployment?.versionId === v.id ? ', published' : ''}</small></div>
    {v.id === p.currentVersion ? <span className="chip chip-on">Showing</span> : <Button busy={busy === v.id} disabled={!!runningStage(p) || !!ws.revising} onClick={() => restore(v.id, v.label)}>Restore</Button>}</li>)}</ol>
}
