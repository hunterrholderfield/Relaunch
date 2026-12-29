import { useState } from 'react'
import type { Nav } from '../App'
import { api } from '../api'
import { apexOf, domainOf, engineReady, errorText, nameFromUrl, parseAddress } from '../lib'
import { Button, Field, Note, Toggle, useAction, useLoad, useToast } from '../ui'
import { EnginePicker } from './ModelPicker'
import type { EngineChoice } from './ModelPicker'

export function NewProject({ nav, url }: { nav: Nav; url: string }) {
  const { settings } = nav, toast = useToast(), start = useAction()
  const [address, setAddress] = useState(url), [name, setName] = useState(() => nameFromUrl(url)), [named, setNamed] = useState(false)
  const [brief, setBrief] = useState(''), [pause, setPause] = useState(settings.pauseAfterPlan)
  const [choice, setChoice] = useState<EngineChoice>(() => {
    const other = settings.defaultEngine === 'api' ? 'claude-code' : 'api'
    return { engine: !engineReady(settings, settings.defaultEngine) && engineReady(settings, other) ? other : settings.defaultEngine, model: settings.defaultModel, effort: settings.defaultEffort }
  })
  const existing = useLoad(() => api.projects.list(), [])
  const parsed = parseAddress(address), same = parsed.url && existing.data?.find(p => !p.archived && apexOf(p.sourceUrl) === apexOf(parsed.url!))
  const ready = engineReady(settings, choice.engine) && !!choice.model && !!parsed.url
  const go = () => start.run(async () => {
    const p = await api.projects.create({ sourceUrl: parsed.url!, name: name.trim() || nameFromUrl(parsed.url!), brief: brief.trim(), ...choice, pauseAfterPlan: pause })
    nav.go({ at: 'project', id: p.id })
    // The project exists from here on, so a failed start is retried inside it.
    api.run.start(p.id, 'capture').catch(e => toast(errorText(e), 'error'))
  })
  return <form className="new" onSubmit={e => { e.preventDefault(); if (ready) void go() }}>
    <div className="new-scroll"><div className="new-in">
      <h1>{parsed.url ? domainOf(parsed.url) : 'New project'}</h1>
      {same && <Note title="You already have a project for this website" action={<Button onClick={() => nav.go({ at: 'project', id: same.id })}>Open {same.name}</Button>}>Starting again makes a second, separate project.</Note>}
      <div className="new-cols">
        <div className="stack">
          <Field label="Website address" error={parsed.error}>{p => <input {...p} type="text" inputMode="url" spellCheck={false} value={address} onChange={e => { setAddress(e.target.value); const u = parseAddress(e.target.value).url; if (!named && u) setName(nameFromUrl(u)) }} />}</Field>
          <Field label="Project name">{p => <input {...p} type="text" value={name} onChange={e => { setName(e.target.value); setNamed(true) }} />}</Field>
          <Field label="Anything Claude should know?" hint="Goals, tone, things to keep, things the owner dislikes. You can leave this empty.">{p => <textarea {...p} rows={6} value={brief} onChange={e => setBrief(e.target.value)} />}</Field>
          <Toggle label="Pause after the plan so I can edit it" hint={pause ? 'Claude waits for your approval before building.' : 'Claude goes straight from the plan to the build.'} checked={pause} onChange={setPause} />
        </div>
        <EnginePicker value={choice} onChange={setChoice} settings={settings} onSettings={nav.setSettings} />
      </div>
    </div></div>
    <footer className="actionbar">
      {start.error ? <p className="field-error" role="alert">{start.error}</p> : <p>{!engineReady(settings, choice.engine) ? 'Connect Claude to start.' : 'Starts by capturing the current website. Nothing is published until you say so.'}</p>}
      <Button type="submit" kind="primary" big busy={start.busy} disabled={!ready}>Start</Button>
    </footer>
  </form>
}
