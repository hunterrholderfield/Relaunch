import { useCallback, useEffect, useState } from 'react'
import { ChevronLeft, Settings as Gear } from 'lucide-react'
import type { SettingsView } from '../../shared/types'
import { api } from './api'
import { ChatGptWelcome } from './screens/EngineSetup'
import { Home } from './screens/Home'
import { NewProject } from './screens/NewProject'
import { SettingsScreen } from './screens/Settings'
import { Workspace } from './screens/Workspace'
import { Button, LoadError, Spinner, useLoad } from './ui'

export type Route = { at: 'home' } | { at: 'new'; url: string } | { at: 'project'; id: string } | { at: 'settings'; back: Route }
export interface Nav { go: (r: Route) => void; settings: SettingsView; setSettings: (s: SettingsView) => void; openSettings: () => void }

export function App() {
  const [route, setRoute] = useState<Route>({ at: 'home' })
  const [title, setTitle] = useState('')
  const settings = useLoad(() => api.settings.get(), [])
  const go = useCallback((r: Route) => { setTitle(''); setRoute(r) }, [])
  const openSettings = useCallback(() => setRoute(r => r.at === 'settings' ? r : { at: 'settings', back: r }), [])
  useEffect(() => { document.title = title ? `${title} - Relaunch` : 'Relaunch' }, [title])

  let body
  if (!settings.data) body = settings.error ? <main className="page"><LoadError error={settings.error} retry={settings.reload} /></main> : <main className="page"><Spinner label="Opening" /></main>
  else {
    const nav: Nav = { go, settings: settings.data, setSettings: settings.set, openSettings }
    body = route.at === 'home' ? <Home nav={nav} />
      : route.at === 'new' ? <NewProject key={route.url} nav={nav} url={route.url} />
      : route.at === 'settings' ? <SettingsScreen nav={nav} />
      : <Workspace key={route.id} nav={nav} id={route.id} onTitle={setTitle} />
  }
  const back = route.at === 'settings' ? route.back : { at: 'home' } as const
  return <div className="app">
    <header className="topbar">
      {route.at === 'home' ? <span className="wordmark"><Mark />Relaunch</span>
        : <Button kind="quiet" icon={ChevronLeft} onClick={() => go(back)}>{back.at === 'home' ? 'Projects' : back.at === 'project' ? 'Back to project' : 'Back'}</Button>}
      <span className="topbar-title">{route.at === 'project' ? title : route.at === 'settings' ? 'Settings' : route.at === 'new' ? 'New project' : ''}</span>
      {route.at !== 'settings' && <Button kind="quiet" icon={Gear} onClick={openSettings}>Settings</Button>}
    </header>
    {body}
    {settings.data && <ChatGptWelcome settings={settings.data} />}
  </div>
}
/** An old outline with the new page laid over it. */
const Mark = () => <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden><path d="M1.5 1.5h11v13h-11z" fill="none" stroke="var(--guide-strong)" strokeDasharray="2 1.6" /><path d="M7 5.5h11.5v13H7z" fill="var(--accent)" /></svg>
