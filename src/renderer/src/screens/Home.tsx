import { useEffect, useMemo, useState } from 'react'
import { Archive, ArchiveRestore, ArrowRight, EllipsisVertical, FolderOpen, Search, Trash2 } from 'lucide-react'
import { ENGINES, type ProjectSummary } from '../../../shared/types'
import type { Nav } from '../App'
import { api } from '../api'
import { STAGES, STAGE_DOING, STAGE_NAME, ago, domainOf, engineReady, errorText, parseAddress } from '../lib'
import { LoadError, Menu, Segmented, Shot, useConfirm, useLoad, useToast } from '../ui'
import { EngineSetup } from './EngineSetup'

export function Home({ nav }: { nav: Nav }) {
  const { settings } = nav
  const [address, setAddress] = useState(''), [error, setError] = useState<string>()
  const projects = useLoad(() => api.projects.list(), [])
  const connected = ENGINES.some(k => engineReady(settings, k))
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | undefined
    const off = api.on(e => { if (e.type !== 'project') return; clearTimeout(t); t = setTimeout(projects.reload, 250) })
    return () => { clearTimeout(t); off() }
  }, [projects.reload])
  const submit = () => { const r = parseAddress(address); if (r.url) nav.go({ at: 'new', url: r.url }); else setError(r.error) }

  return <main className="home">
    <section className="ask">
      <form className="ask-in" noValidate onSubmit={e => { e.preventDefault(); submit() }}>
        <h1><label htmlFor="address">What website are we replacing?</label></h1>
        <div className="address">
          <input id="address" autoFocus type="text" inputMode="url" autoComplete="off" autoCapitalize="off" spellCheck={false} placeholder="example.com" value={address} aria-invalid={!!error} aria-describedby="address-n" onChange={e => { setAddress(e.target.value); setError(undefined) }} />
          <button type="submit" className="btn btn-primary btn-big">Continue<ArrowRight size={18} aria-hidden /></button>
        </div>
        <p id="address-n" className={error ? 'field-error' : 'ask-note'} role={error ? 'alert' : undefined}>{error ?? 'Curbpeal looks at the site, plans a better one, then builds it for you to share.'}</p>
      </form>
    </section>
    <div className="home-rest">
      {!connected && <EngineSetup settings={settings} onSettings={nav.setSettings} onReady={nav.setSettings} />}
      <Projects projects={projects} nav={nav} connected={connected} />
    </div>
  </main>
}

function Projects({ projects, nav, connected }: { connected: boolean; projects: ReturnType<typeof useLoad<ProjectSummary[]>>; nav: Nav }) {
  const [query, setQuery] = useState(''), [shelf, setShelf] = useState<'open' | 'archived'>('open')
  const confirm = useConfirm(), toast = useToast(), all = projects.data
  const shown = useMemo(() => (all ?? [])
    .filter(p => !!p.archived === (shelf === 'archived') && `${p.name} ${domainOf(p.sourceUrl)}`.toLowerCase().includes(query.trim().toLowerCase()))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)), [all, query, shelf])
  if (!all) return projects.error ? <LoadError error={projects.error} retry={projects.reload} /> : <div className="cards" role="status" aria-label="Loading projects">{[0, 1, 2].map(i => <div key={i} className="card skeleton" />)}</div>
  if (!all.length) return connected ? <p className="empty">Your projects will show up here.</p> : null
  const act = (fn: () => Promise<unknown>, done?: string) => fn().then(() => { projects.reload(); if (done) toast(done) }, e => toast(errorText(e), 'error'))
  const remove = async (p: ProjectSummary) => {
    if (await confirm({ title: `Delete ${p.name}?`, body: <p>The project folder moves to your computer's trash. Anything already published stays online until you remove it at the host.</p>, confirm: 'Delete project', danger: true })) act(() => api.projects.remove(p.id), 'Project moved to the trash')
  }
  const hasArchive = all.some(p => p.archived)
  return <section aria-labelledby="projects-h">
    <div className="shelf-head">
      <h2 id="projects-h">Projects</h2>
      {hasArchive && <Segmented label="Show" options={[{ value: 'open', label: 'Open' }, { value: 'archived', label: 'Archived' }]} value={shelf} onChange={setShelf} />}
      <div className="search"><Search size={15} aria-hidden /><input type="search" aria-label="Search projects" placeholder="Search" value={query} onChange={e => setQuery(e.target.value)} /></div>
    </div>
    {projects.error && <LoadError error={projects.error} retry={projects.reload} />}
    {!shown.length && <p className="empty">{query ? `No projects match "${query}".` : shelf === 'archived' ? 'Nothing is archived.' : 'Every project is archived.'}</p>}
    <ul className="cards">{shown.map(p => <li key={p.id} className="card">
      <button type="button" className="card-open" onClick={() => nav.go({ at: 'project', id: p.id })}>
        <span className="card-shot"><Shot src={p.thumbnail} alt="" /></span>
        <span className="card-text"><b>{p.name}</b><span className="card-domain">{domainOf(p.sourceUrl)}</span>
          <span className="track" aria-hidden>{STAGES.map((s, i) => <i key={s} className={i < STAGES.indexOf(p.stage) ? 'done' : s === p.stage ? p.status : ''} />)}</span>
          <span className="card-foot"><span className={`stage-text is-${p.status}`}>{stageLine(p)}</span><span>{ago(p.updatedAt)}</span></span></span>
      </button>
      <Menu label={`More for ${p.name}`} icon={EllipsisVertical} items={[
        { label: 'Open folder', icon: FolderOpen, onSelect: () => act(() => api.projects.openFolder(p.id)) },
        p.archived ? { label: 'Move out of archive', icon: ArchiveRestore, onSelect: () => act(() => api.projects.update(p.id, { archived: false }), 'Project restored') }
          : { label: 'Archive', icon: Archive, disabled: p.status === 'running', onSelect: () => act(() => api.projects.update(p.id, { archived: true }), 'Project archived') },
        { label: 'Delete', icon: Trash2, danger: true, disabled: p.status === 'running', onSelect: () => void remove(p) }
      ]} />
    </li>)}</ul>
  </section>
}
const DONE = { capture: 'Captured', review: 'Reviewed', plan: 'Plan ready', build: 'Built', publish: 'Preview online', golive: 'Live' }
const stageLine = (p: ProjectSummary) => p.status === 'running' ? STAGE_DOING[p.stage] : p.status === 'error' ? `${STAGE_NAME[p.stage]} needs attention` : p.status === 'done' ? DONE[p.stage] : p.stage === 'capture' ? 'Not started' : STAGE_NAME[p.stage]
