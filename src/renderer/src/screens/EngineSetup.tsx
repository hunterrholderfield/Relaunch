import { useState } from 'react'
import { KeyRound, Terminal } from 'lucide-react'
import type { SettingsView } from '../../../shared/types'
import { api } from '../api'
import { LINKS } from '../lib'
import { Button, Field, LinkOut, Note, useAction } from '../ui'

/** Not a form element, because it also appears inside the new project form. */
export function TokenForm({ label, placeholder, button = 'Check and save', onSave, children }: { label: string; placeholder?: string; button?: string; onSave: (value: string) => Promise<unknown>; children?: React.ReactNode }) {
  const [value, setValue] = useState(''), save = useAction()
  const submit = async () => { if (value.trim() && await save.run(() => onSave(value.trim()))) setValue('') }
  return <div className="token-form">
    <Field label={label} hint={children} error={save.error}>{p => <div className="input-row"><input {...p} type="password" autoComplete="off" spellCheck={false} placeholder={placeholder} value={value} onChange={e => { setValue(e.target.value); save.clear() }} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); void submit() } }} /><Button onClick={submit} busy={save.busy} disabled={!value.trim()}>{save.busy ? 'Checking' : button}</Button></div>}</Field>
    {save.error && children && <p className="hint">{children}</p>}
  </div>
}

/** Shown wherever work would otherwise stop because Claude is not connected. */
export function EngineSetup({ settings, onReady }: { settings: SettingsView; onReady: (s: SettingsView) => void }) {
  const code = useAction(), [checked, setChecked] = useState(false)
  const useCode = () => code.run(async () => onReady(await api.settings.save({ defaultEngine: 'claude-code' })))
  const again = () => code.run(async () => { const s = await api.settings.get(); setChecked(true); onReady(s) })
  return <section className="setup" aria-labelledby="setup-h">
    <h2 id="setup-h">First, connect Claude</h2>
    <p className="lede">Claude does the reviewing, planning and building. Pick either way to connect it. You can change this later in settings.</p>
    <div className="setup-ways">
      <div><h3><KeyRound size={17} aria-hidden />Anthropic API key</h3>
        <p>Pay for what you use. Each project shows its running cost.</p>
        <TokenForm label="API key" placeholder="sk-ant-" onSave={async v => { await api.settings.setSecret('anthropic', v); onReady(await api.settings.save({ defaultEngine: 'api' })) }}><LinkOut href={LINKS.anthropicKeys}>Create a key</LinkOut></TokenForm>
      </div>
      <div><h3><Terminal size={17} aria-hidden />Claude Code on this computer</h3>
        {settings.claudeCode.found
          ? <><p>Found{settings.claudeCode.version ? ` version ${settings.claudeCode.version}` : ''}. Uses the account you are already signed in to.</p><Button kind="primary" busy={code.busy} onClick={useCode}>Use Claude Code</Button></>
          : <><p>Not found here. Install it, sign in once, then check again.</p><div className="row"><Button busy={code.busy} onClick={again}>Check again</Button><LinkOut href={LINKS.claudeCode}>How to install it</LinkOut></div>{checked && !code.busy && <p className="hint" role="status">Still not found. If you just installed it, restart Curbpeal.</p>}</>}
        {code.error && <Note kind="error">{code.error}</Note>}
      </div>
    </div>
  </section>
}
