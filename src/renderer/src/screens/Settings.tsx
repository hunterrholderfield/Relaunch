import { useEffect, useRef, useState } from 'react'
import { Check, FolderOpen } from 'lucide-react'
import type { HostKind, SecretKey, Settings, SettingsView } from '../../../shared/types'
import type { Nav } from '../App'
import { api } from '../api'
import { ENGINE_NAME, HOST_NAME, LINKS, errorText } from '../lib'
import { Button, Field, LinkOut, Note, Segmented, Toggle, useAction, useConfirm, useToast } from '../ui'
import { ChatGptSignIn, ClaudeCode, TokenForm } from './EngineSetup'
import { EnginePicker } from './ModelPicker'

const SECRETS: Record<SecretKey, { name: string; link: string; linkText: string; use: string }> = {
  anthropic: { name: 'Claude API key', link: LINKS.anthropicKeys, linkText: 'Create a key', use: 'Projects set to the Claude API stop working until you add a new one.' },
  openai: { name: 'ChatGPT API key', link: LINKS.openaiKeys, linkText: 'Create a key', use: 'Projects set to the ChatGPT API stop working until you add a new one.' },
  vercel: { name: 'Vercel token', link: LINKS.vercelTokens, linkText: 'Create a token', use: 'You will not be able to publish to Vercel until you add a new one. Published sites stay online.' },
  netlify: { name: 'Netlify token', link: LINKS.netlifyTokens, linkText: 'Create a token', use: 'You will not be able to publish to Netlify until you add a new one. Published sites stay online.' }
}
function Secret({ kind, nav }: { kind: SecretKey; nav: Nav }) {
  const { name, link, linkText, use } = SECRETS[kind], set = nav.settings.secrets[kind]
  const [editing, setEditing] = useState(false), confirm = useConfirm(), toast = useToast(), drop = useAction()
  const remove = async () => { if (await confirm({ title: `Remove the ${name}?`, body: <p>{use}</p>, confirm: 'Remove', danger: true })) await drop.run(async () => { nav.setSettings(await api.settings.setSecret(kind, '')); toast(`${name} removed`) }) }
  return <div className="secret">
    <div className="secret-head"><span className="label">{name}</span><span className={set ? 'chip chip-ok' : 'chip'}>{set ? 'Saved' : 'Not set'}</span>
      {set && !editing && <><Button onClick={() => setEditing(true)}>Replace</Button><Button kind="quiet" busy={drop.busy} onClick={remove}>Remove</Button></>}
      {editing && <Button kind="quiet" onClick={() => setEditing(false)}>Cancel</Button>}</div>
    {drop.error && <Note kind="error">{drop.error}</Note>}
    {(!set || editing) && <TokenForm label={set ? `New ${name}` : `Paste your ${name}`} onSave={async v => { nav.setSettings(await api.settings.setSecret(kind, v)); setEditing(false); toast(`${name} checked and saved`) }}><LinkOut href={link}>{linkText}</LinkOut></TokenForm>}
  </div>
}

const JUMPS = [['s-ai', 'Claude and ChatGPT'], ['s-publish', 'Publishing'], ['s-agency', 'Your details'], ['s-folder', 'Projects folder']] as const
export function SettingsScreen({ nav }: { nav: Nav }) {
  const { settings: s, setSettings } = nav, toast = useToast(), folder = useAction()
  const patch = async (p: Partial<Settings>) => {
    setSettings({ ...s, ...p })
    try { setSettings(await api.settings.save(p)) } catch (e) { setSettings(s); toast(errorText(e), 'error') }
  }
  return <div className="settings">
    <nav aria-label="Settings sections">{JUMPS.map(([id, label]) => <button key={id} type="button" onClick={() => { const h = document.getElementById(id); h?.scrollIntoView({ block: 'start' }); h?.focus({ preventScroll: true }) }}>{label}</button>)}</nav>
    <main><div className="settings-in">
      {!s.secureStorage && <Note kind="warn" title="Keys are kept for this session only">This computer has no keychain that Relaunch can use, so you will need to enter keys again next time. On Linux, installing GNOME Keyring or KWallet fixes this.</Note>}
      <section><h2 id="s-ai" tabIndex={-1}>Claude and ChatGPT</h2>
        <div className="secret">
          <div className="secret-head"><span className="label">{ENGINE_NAME.chatgpt}</span><span className={s.chatgpt.signedIn ? 'chip chip-ok' : 'chip'}>{s.chatgpt.signedIn ? 'Signed in' : 'Not signed in'}</span></div>
          <ChatGptSignIn settings={s} onSettings={setSettings} /></div>
        {s.claudeCode.found && <div className="secret">
          <div className="secret-head"><span className="label">{ENGINE_NAME['claude-code']}</span><span className={s.claudeCode.signedIn !== false ? 'chip chip-ok' : 'chip'}>{s.claudeCode.signedIn ? 'Signed in' : s.claudeCode.signedIn === false ? 'Signed out' : 'Installed'}</span></div>
          <ClaudeCode settings={s} onSettings={setSettings} /></div>}
        <Secret kind="anthropic" nav={nav} />
        <Secret kind="openai" nav={nav} />
        <h3>Defaults for new projects</h3>
        <EnginePicker setup={false} value={{ engine: s.defaultEngine, model: s.defaultModel, effort: s.defaultEffort }} settings={s} onSettings={setSettings} onChange={c => void patch({ defaultEngine: c.engine, defaultModel: c.model, defaultEffort: c.effort })} />
        <Toggle label="Pause after the plan so I can edit it" checked={s.pauseAfterPlan} onChange={pauseAfterPlan => void patch({ pauseAfterPlan })} />
      </section>
      <section><h2 id="s-publish" tabIndex={-1}>Publishing</h2>
        <div className="labelled"><span className="label">Usual host</span><Segmented<HostKind> label="Usual host" value={s.defaultHost} onChange={defaultHost => void patch({ defaultHost })} options={(['vercel', 'netlify', 'cloudflare-temp'] as const).map(value => ({ value, label: HOST_NAME[value] }))} /></div>
        <Secret kind="vercel" nav={nav} />
        <AutoText label="Vercel team ID" hint="Only needed if you publish to a team instead of your own account." value={s.vercelTeamId ?? ''} save={v => api.settings.save({ vercelTeamId: v }).then(setSettings)} />
        <Secret kind="netlify" nav={nav} />
        {!s.npxFound && <Note>Temporary links need Node.js on this computer. <LinkOut href={LINKS.node}>Get Node.js</LinkOut></Note>}
      </section>
      <section><h2 id="s-agency" tabIndex={-1}>Your details</h2><p className="lede">Shown on the proposal page, so the business knows who to reply to.</p>
        <div className="pair">{(['name', 'email', 'phone', 'website'] as const).map(k => <Agency key={k} k={k} s={s} set={setSettings} />)}</div>
      </section>
      <section><h2 id="s-folder" tabIndex={-1}>Projects folder</h2><p className="path">{s.projectsDir}</p>
        <div className="row"><Button icon={FolderOpen} busy={folder.busy} onClick={() => folder.run(async () => setSettings(await api.settings.chooseProjectsDir()))}>Choose another folder</Button></div>
        <p className="hint">Relaunch shows the projects it finds in this folder. Changing it does not move existing projects.</p>{folder.error && <Note kind="error">{folder.error}</Note>}
      </section>
    </div></main>
  </div>
}
const AGENCY = { name: 'Name or business', email: 'Email', phone: 'Phone', website: 'Website' }
function Agency({ k, s, set }: { k: keyof Settings['agency']; s: SettingsView; set: (s: SettingsView) => void }) {
  // Each field saves on its own, so read the stored details first and change only this one.
  return <AutoText label={AGENCY[k]} value={s.agency[k]} save={async v => { const { agency } = await api.settings.get(); set(await api.settings.save({ agency: { ...agency, [k]: v } })) }} />
}
function AutoText({ label, hint, value, save }: { label: string; hint?: string; value: string; save: (v: string) => Promise<unknown> }) {
  const [text, setText] = useState(value), act = useAction(), [saved, setSaved] = useState(false)
  const last = useRef({ text, value, save }); last.current = { text, value, save }
  const commit = async () => { if (text !== value && await act.run(() => save(text))) setSaved(true) }
  useEffect(() => () => { const l = last.current; if (l.text !== l.value) void l.save(l.text) }, [])
  return <Field label={label} error={act.error} hint={saved ? <span className="saved" role="status"><Check size={13} aria-hidden />Saved</span> : hint}>{p => <input {...p} type="text" value={text} onChange={e => { setText(e.target.value); setSaved(false) }} onBlur={commit} onKeyDown={e => { if (e.key === 'Enter') void commit() }} />}</Field>
}
