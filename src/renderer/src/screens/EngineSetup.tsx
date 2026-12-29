import { useEffect, useRef, useState } from 'react'
import { KeyRound, LogIn } from 'lucide-react'
import { ENGINES, isSignIn, type EngineKind, type SettingsView, type SignInEngine } from '../../../shared/types'
import { api } from '../api'
import { ENGINE_NAME, LINKS } from '../lib'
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

const SIGN_IN = {
  'claude-code': {
    ai: 'Claude', program: 'Claude Code', by: 'Anthropic', docs: LINKS.claudeCode, plan: 'Uses your own Claude plan and its limits. No API key.',
    windows: 'irm https://claude.ai/install.ps1 | iex', other: 'curl -fsSL https://claude.ai/install.sh | bash'
  },
  codex: {
    ai: 'ChatGPT', program: 'Codex', by: 'OpenAI', docs: LINKS.codex, plan: 'Uses your own ChatGPT plan and its limits. No API key.',
    windows: 'irm https://chatgpt.com/codex/install.ps1 | iex', other: 'curl -fsSL https://chatgpt.com/codex/install.sh | sh'
  }
} as const
const isWindows = /Windows/i.test(navigator.userAgent)

/** Install, sign in, use: whichever step comes next. The sign-in itself happens in the browser, on the vendor's own page. */
export function SignIn({ engine, settings, onSettings, onUse, primary }: { engine: SignInEngine; settings: SettingsView; onSettings: (s: SettingsView) => void; /** Left out where there is nothing to choose, as in Settings. */ onUse?: (s: SettingsView) => void; primary?: boolean }) {
  const t = SIGN_IN[engine], st = engine === 'codex' ? settings.codex : settings.claudeCode
  const act = useAction(), look = useAction(), [waiting, setWaiting] = useState(false), [checked, setChecked] = useState(false)
  const kind = primary ? 'primary' as const : 'plain' as const
  const done = async (s: SettingsView) => { if (onUse) onUse(await api.settings.save({ defaultEngine: engine })); else onSettings(s) }
  const signIn = async () => { setWaiting(true); await act.run(async () => done(await api.settings.signIn(engine))); setWaiting(false) }
  // Leaving the page ends a sign-in nobody is waiting for any more.
  const pending = useRef(false); pending.current = waiting
  useEffect(() => () => { if (pending.current) void api.settings.cancelSignIn().catch(() => undefined) }, [])
  const again = <Button kind="quiet" busy={look.busy} onClick={() => look.run(async () => { act.clear(); onSettings(await api.settings.recheck()); setChecked(true) })}>Check again</Button>
  return <>
    {!st.found ? <>
      <p>{t.plan} It works through {t.program}, {t.by}’s own free program, which is not on this computer yet. {isWindows ? 'Open PowerShell' : 'Open a terminal'}, paste this line and press Enter:</p>
      <div className="command"><code>{isWindows ? t.windows : t.other}</code><CopyButton text={isWindows ? t.windows : t.other} /></div>
      <div className="row"><Button busy={look.busy} onClick={() => look.run(async () => { onSettings(await api.settings.recheck()); setChecked(true) })}>Check again</Button><LinkOut href={t.docs}>Installation help</LinkOut></div>
      {checked && !look.busy && <p className="hint" role="status">Still not found. If you just installed it, restart Curbpeal.</p>}
    </> : waiting ? <>
      <p role="status">Your browser is opening. Finish signing in to {t.ai} there, then come back.</p>
      <div className="row"><Button busy>Waiting for sign-in</Button><Button kind="quiet" onClick={() => void api.settings.cancelSignIn()}>Cancel</Button></div>
    </> : st.signedIn === false ? <>
      <p>{t.plan} You sign in on {t.by}’s own page in your browser; Curbpeal never sees your password.</p>
      <div className="row"><Button kind={kind} onClick={signIn}>Sign in with {t.ai}</Button>{again}</div>
    </> : <>
      <p>{st.signedIn ? `You are signed in to ${t.ai}.` : `${t.program} is installed.`} {t.plan}</p>
      <div className="row">{onUse && <Button kind={kind} busy={act.busy} onClick={() => act.run(() => done(settings))}>Use {t.ai}</Button>}
        <Button kind={onUse ? 'quiet' : 'plain'} onClick={signIn}>{st.signedIn ? 'Switch account' : `Sign in with ${t.ai}`}</Button></div>
    </>}
    {act.error && act.error !== 'Sign-in cancelled.' && <Note kind="error">{act.error}</Note>}
    {look.error && <Note kind="error">{look.error}</Note>}
  </>
}

const KEY = {
  api: { secret: 'anthropic', name: 'Claude API key', placeholder: 'sk-ant-', link: LINKS.anthropicKeys, text: 'Pay Anthropic for what you use. Each project shows its running cost.' },
  openai: { secret: 'openai', name: 'ChatGPT API key', placeholder: 'sk-', link: LINKS.openaiKeys, text: 'Pay OpenAI for what you use, separately from any ChatGPT plan. Each project shows its running cost.' }
} as const

/** Shown wherever work would otherwise stop because nothing is connected. `only` shows a single way, where one has been picked. */
export function EngineSetup({ settings, onSettings, onReady, only }: { settings: SettingsView; onSettings: (s: SettingsView) => void; onReady: (s: SettingsView) => void; only?: EngineKind }) {
  const way = (engine: EngineKind) => <div key={engine}>
    <h3>{isSignIn(engine) ? <LogIn size={17} aria-hidden /> : <KeyRound size={17} aria-hidden />}{ENGINE_NAME[engine]}</h3>
    {isSignIn(engine) ? <SignIn engine={engine} settings={settings} onSettings={onSettings} onUse={onReady} primary={engine === 'claude-code' || !!only} />
      : <><p>{KEY[engine].text}</p>
        <TokenForm label="API key" placeholder={KEY[engine].placeholder} onSave={async v => { await api.settings.setSecret(KEY[engine].secret, v); onReady(await api.settings.save({ defaultEngine: engine })) }}><LinkOut href={KEY[engine].link}>Create a key</LinkOut></TokenForm></>}
  </div>
  if (only) return <section className="setup setup-one" aria-label={`Connect ${ENGINE_NAME[only]}`}>{way(only)}</section>
  return <section className="setup" aria-labelledby="setup-h">
    <h2 id="setup-h">First, connect Claude or ChatGPT</h2>
    <p className="lede">It does the reviewing, planning and building. Pick one way to start. You can add others in settings and choose per project.</p>
    <div className="setup-ways">{ENGINES.map(way)}</div>
  </section>
}
