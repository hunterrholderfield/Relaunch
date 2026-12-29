import { useEffect, useRef, useState } from 'react'
import { KeyRound, LogIn } from 'lucide-react'
import { onPlan, type EngineKind, type SettingsView } from '../../../shared/types'
import { api } from '../api'
import { ENGINE_NAME, LINKS, enginesFor } from '../lib'
import { Button, Dialog, Field, LinkOut, Note, useAction, useToast } from '../ui'

/** Not a form element, because it also appears inside the new project form. */
export function TokenForm({ label, placeholder, button = 'Check and save', onSave, children }: { label: string; placeholder?: string; button?: string; onSave: (value: string) => Promise<unknown>; children?: React.ReactNode }) {
  const [value, setValue] = useState(''), save = useAction()
  const submit = async () => { if (value.trim() && await save.run(() => onSave(value.trim()))) setValue('') }
  return <div className="token-form">
    <Field label={label} hint={children} error={save.error}>{p => <div className="input-row"><input {...p} type="password" autoComplete="off" spellCheck={false} placeholder={placeholder} value={value} onChange={e => { setValue(e.target.value); save.clear() }} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); void submit() } }} /><Button onClick={submit} busy={save.busy} disabled={!value.trim()}>{save.busy ? 'Checking' : button}</Button></div>}</Field>
    {save.error && children && <p className="hint">{children}</p>}
  </div>
}

interface WayProps { settings: SettingsView; onSettings: (s: SettingsView) => void; /** Left out where there is nothing to choose, as in Settings. */ onUse?: (s: SettingsView) => void }

/** OpenAI's sign-in for open-source apps. It happens in the browser, on OpenAI's own page. */
export function ChatGptSignIn({ settings, onSettings, onUse }: WayProps) {
  const st = settings.chatgpt, act = useAction(), out = useAction(), toast = useToast(), [waiting, setWaiting] = useState(false)
  const use = async () => onUse?.(await api.settings.save({ defaultEngine: 'chatgpt' }))
  const signIn = async (another: boolean) => {
    setWaiting(true)
    await act.run(async () => { const s = await api.settings.signInChatGPT(another); if (onUse) await use(); else onSettings(s) })
    setWaiting(false)
  }
  const signOut = () => out.run(async () => {
    const { settings: s, confirmed } = await api.settings.signOutChatGPT()
    onSettings(s)
    toast(confirmed ? 'Signed out of ChatGPT' : 'Signed out on this computer, but OpenAI could not be told. You can disconnect Relaunch in your ChatGPT settings.', confirmed ? undefined : 'error')
  })
  // Leaving the page ends a sign-in nobody is waiting for any more.
  const pending = useRef(false); pending.current = waiting
  useEffect(() => () => { if (pending.current) void api.settings.cancelSignIn().catch(() => undefined) }, [])
  return <>
    {waiting ? <>
      <p role="status">Your browser is opening. Finish signing in to ChatGPT there, then come back.</p>
      <div className="row"><Button busy>Waiting for sign-in</Button><Button kind="quiet" onClick={() => void api.settings.cancelSignIn()}>Cancel</Button></div>
    </> : !st.signedIn ? <>
      <p>Uses your own ChatGPT plan and its limits. No API key and nothing to install. You sign in on OpenAI’s own page; Relaunch never sees your password.</p>
      <div className="row"><Button kind="primary" data-oai-siwc-button="" onClick={() => signIn(false)}>Continue with ChatGPT</Button><LinkOut href={LINKS.chatgptHelp}>How this works</LinkOut></div>
    </> : <>
      <p>Signed in{st.email ? ` as ${st.email}` : ''}. Projects count toward your ChatGPT plan. <LinkOut href={LINKS.chatgptUsage}>Manage usage</LinkOut></p>
      <div className="row">{onUse && <Button kind="primary" busy={act.busy} onClick={() => act.run(use)}>Use ChatGPT</Button>}
        <Button kind={onUse ? 'quiet' : 'plain'} onClick={() => signIn(true)}>Use another account</Button><Button kind="quiet" busy={out.busy} onClick={signOut}>Sign out</Button></div>
    </>}
    {act.error && act.error !== 'Sign-in cancelled.' && <Note kind="error">{act.error}</Note>}
    {out.error && <Note kind="error">{out.error}</Note>}
  </>
}

const WELCOMED = 'chatgpt-welcomed'
/** Shown once, after the first sign-in, as OpenAI asks of apps that use a person's plan. */
export function ChatGptWelcome({ settings }: { settings: SettingsView }) {
  const [seen, setSeen] = useState(() => localStorage.getItem(WELCOMED) === 'yes')
  if (seen || !settings.chatgpt.signedIn) return null
  const close = () => { localStorage.setItem(WELCOMED, 'yes'); setSeen(true) }
  return <Dialog title="You're using your ChatGPT plan" onClose={close} footer={<Button kind="primary" onClick={close}>Got it</Button>}>
    <p>Work that Relaunch does with ChatGPT counts toward the usage in your plan. You can see it, or set a limit for this app, in your ChatGPT settings.</p>
    <p><LinkOut href={LINKS.chatgptUsage}>Manage usage</LinkOut></p>
  </Dialog>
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
    <h3>{onPlan(engine) ? <LogIn size={17} aria-hidden /> : <KeyRound size={17} aria-hidden />}{ENGINE_NAME[engine]}</h3>
    {engine === 'chatgpt' ? <ChatGptSignIn settings={settings} onSettings={onSettings} onUse={onReady} />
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
