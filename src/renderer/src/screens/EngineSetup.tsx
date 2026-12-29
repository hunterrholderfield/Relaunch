import { useEffect, useRef, useState } from 'react'
import { KeyRound, LogIn } from 'lucide-react'
import { isCli, type EngineKind, type SettingsView } from '../../../shared/types'
import { api } from '../api'
import { ENGINE_NAME, LINKS, enginesFor } from '../lib'
import { Button, CopyButton, Field, LinkOut, Note, useAction } from '../ui'

/** Not a form element, because it also appears inside the new project form. */
export function TokenForm({ label, placeholder, button = 'Check and save', onSave, children }: { label: string; placeholder?: string; button?: string; onSave: (value: string) => Promise<unknown>; children?: React.ReactNode }) {
  const [value, setValue] = useState(''), save = useAction()
  const submit = async () => { if (value.trim() && await save.run(() => onSave(value.trim()))) setValue('') }
  return <div className="token-form">
    <Field label={label} hint={children} error={save.error}>{p => <div className="input-row"><input {...p} type="password" autoComplete="off" spellCheck={false} placeholder={placeholder} value={value} onChange={e => { setValue(e.target.value); save.clear() }} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); void submit() } }} /><Button onClick={submit} busy={save.busy} disabled={!value.trim()}>{save.busy ? 'Checking' : button}</Button></div>}</Field>
    {save.error && children && <p className="hint">{children}</p>}
  </div>
}

const INSTALL = /Windows/i.test(navigator.userAgent)
  ? { open: 'Open PowerShell', line: 'irm https://chatgpt.com/codex/install.ps1 | iex' }
  : { open: 'Open a terminal', line: 'curl -fsSL https://chatgpt.com/codex/install.sh | sh' }
const PLAN = 'Uses your own ChatGPT plan and its limits. No API key.'
interface WayProps { settings: SettingsView; onSettings: (s: SettingsView) => void; /** Left out where there is nothing to choose, as in Settings. */ onUse?: (s: SettingsView) => void }

/** Install, sign in, use: whichever step comes next. The sign-in itself happens in the browser, on OpenAI's own page. */
export function ChatGptSignIn({ settings, onSettings, onUse }: WayProps) {
  const st = settings.codex, act = useAction(), look = useAction(), [waiting, setWaiting] = useState(false), [checked, setChecked] = useState(false)
  const done = async (s: SettingsView) => { if (onUse) onUse(await api.settings.save({ defaultEngine: 'codex' })); else onSettings(s) }
  const signIn = async () => { setWaiting(true); await act.run(async () => done(await api.settings.signInChatGPT())); setWaiting(false) }
  // Leaving the page ends a sign-in nobody is waiting for any more.
  const pending = useRef(false); pending.current = waiting
  useEffect(() => () => { if (pending.current) void api.settings.cancelSignIn().catch(() => undefined) }, [])
  const again = <Button kind={st.found ? 'quiet' : 'plain'} busy={look.busy} onClick={() => look.run(async () => { act.clear(); onSettings(await api.settings.recheck()); setChecked(true) })}>Check again</Button>
  return <>
    {!st.found ? <>
      <p>{PLAN} It works through Codex, OpenAI’s own free program, which is not on this computer yet. {INSTALL.open}, paste this line and press Enter:</p>
      <div className="command"><code>{INSTALL.line}</code><CopyButton text={INSTALL.line} /></div>
      <div className="row">{again}<LinkOut href={LINKS.codex}>Installation help</LinkOut></div>
      {checked && !look.busy && <p className="hint" role="status">Still not found. If you just installed it, restart Relaunch.</p>}
    </> : waiting ? <>
      <p role="status">Your browser is opening. Finish signing in to ChatGPT there, then come back.</p>
      <div className="row"><Button busy>Waiting for sign-in</Button><Button kind="quiet" onClick={() => void api.settings.cancelSignIn()}>Cancel</Button></div>
    </> : st.signedIn === false ? <>
      <p>{PLAN} You sign in on OpenAI’s own page in your browser; Relaunch never sees your password.</p>
      <div className="row"><Button kind="primary" onClick={signIn}>Sign in with ChatGPT</Button>{again}</div>
    </> : <>
      <p>{st.signedIn ? 'You are signed in to ChatGPT.' : 'Codex is installed.'} {PLAN}</p>
      <div className="row">{onUse && <Button kind="primary" busy={act.busy} onClick={() => act.run(() => done(settings))}>Use ChatGPT</Button>}
        <Button kind={onUse ? 'quiet' : 'plain'} onClick={signIn}>{st.signedIn ? 'Switch account' : 'Sign in with ChatGPT'}</Button></div>
    </>}
    {act.error && act.error !== 'Sign-in cancelled.' && <Note kind="error">{act.error}</Note>}
    {look.error && <Note kind="error">{look.error}</Note>}
  </>
}

/** Reports on a Claude Code the person already has. It never starts a Claude login: Anthropic does not let other apps offer one. */
export function ClaudeCode({ settings, onSettings, onUse }: WayProps) {
  const st = settings.claudeCode, act = useAction(), ready = st.found && st.signedIn !== false
  return <>
    <p>{!st.found ? 'Claude Code was not found on this computer. Pick another way to connect.'
      : !ready ? 'Claude Code is on this computer but not signed in. Relaunch cannot sign you in to it. Pick another way, or check again if that has changed.'
        : 'Runs the Claude Code already set up on this computer, with the account and limits it has there.'}</p>
    <div className="row">{ready && onUse && <Button kind="primary" busy={act.busy} onClick={() => act.run(async () => onUse(await api.settings.save({ defaultEngine: 'claude-code' })))}>Use Claude Code</Button>}
      {!ready && <Button busy={act.busy} onClick={() => act.run(async () => onSettings(await api.settings.recheck()))}>Check again</Button>}</div>
    {act.error && <Note kind="error">{act.error}</Note>}
  </>
}

const KEY = {
  api: { secret: 'anthropic', name: 'Claude API key', placeholder: 'sk-ant-', link: LINKS.anthropicKeys, text: 'Pay Anthropic for what you use. Each project shows its running cost.' },
  openai: { secret: 'openai', name: 'ChatGPT API key', placeholder: 'sk-', link: LINKS.openaiKeys, text: 'Pay OpenAI for what you use, separately from any ChatGPT plan. Each project shows its running cost.' }
} as const

/** Shown wherever work would otherwise stop because nothing is connected. `only` shows a single way, where one has been picked. */
export function EngineSetup({ settings, onSettings, onReady, only }: { settings: SettingsView; onSettings: (s: SettingsView) => void; onReady: (s: SettingsView) => void; only?: EngineKind }) {
  const way = (engine: EngineKind) => <div key={engine}>
    <h3>{isCli(engine) ? <LogIn size={17} aria-hidden /> : <KeyRound size={17} aria-hidden />}{ENGINE_NAME[engine]}</h3>
    {engine === 'codex' ? <ChatGptSignIn settings={settings} onSettings={onSettings} onUse={onReady} />
      : engine === 'claude-code' ? <ClaudeCode settings={settings} onSettings={onSettings} onUse={onReady} />
      : <><p>{KEY[engine].text}</p>
        <TokenForm label="API key" placeholder={KEY[engine].placeholder} onSave={async v => { await api.settings.setSecret(KEY[engine].secret, v); onReady(await api.settings.save({ defaultEngine: engine })) }}><LinkOut href={KEY[engine].link}>Create a key</LinkOut></TokenForm></>}
  </div>
  if (only) return <section className="setup setup-one" aria-label={`Connect ${ENGINE_NAME[only]}`}>{way(only)}</section>
  return <section className="setup" aria-labelledby="setup-h">
    <h2 id="setup-h">First, connect Claude or ChatGPT</h2>
    <p className="lede">It does the reviewing, planning and building. Pick one way to start. You can add others in settings and choose per project.</p>
    <div className="setup-ways">{enginesFor(settings).map(way)}</div>
  </section>
}
