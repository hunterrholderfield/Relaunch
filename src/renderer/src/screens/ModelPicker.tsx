import { useEffect, useId } from 'react'
import { onPlan } from '../../../shared/types'
import type { Effort, EngineKind, SettingsView } from '../../../shared/types'
import { api } from '../api'
import { EFFORTS, ENGINE_NAME, LINKS, engineReady, enginesFor } from '../lib'
import { LinkOut, LoadError, Segmented, Spinner, useLoad } from '../ui'
import { EngineSetup } from './EngineSetup'

export interface EngineChoice { engine: EngineKind; model: string; effort: Effort }
const price = (n: number) => `$${Number.isInteger(n) ? n : n.toFixed(2)}`

export function EnginePicker({ value, onChange, settings, onSettings, setup = true }: { /** false where the ways to connect are already on the page. */ setup?: boolean; value: EngineChoice; onChange: (c: EngineChoice) => void; settings: SettingsView; onSettings: (s: SettingsView) => void }) {
  const ready = engineReady(settings, value.engine)
  return <div className="stack">
    <div className="labelled"><span className="label">Run with</span>
      <Segmented label="Run with" options={enginesFor(settings, value.engine).map(v => ({ value: v, label: ENGINE_NAME[v] }))} value={value.engine} onChange={engine => onChange({ ...value, engine })} />
    </div>
    {ready ? <Models value={value} onChange={onChange} />
      : !setup ? <p className="hint">{value.engine === 'claude-code' ? 'Claude Code is not ready on this computer. Pick another way.' : value.engine === 'chatgpt' ? 'Sign in to ChatGPT above to choose a model.' : `Add a ${ENGINE_NAME[value.engine]} key above to choose a model.`}</p>
      : <EngineSetup only={value.engine} settings={settings} onSettings={onSettings} onReady={s => { onSettings(s); if (engineReady(s, s.defaultEngine)) onChange({ ...value, engine: s.defaultEngine }) }} />}
    {ready && value.engine === 'chatgpt' && <p className="hint">Using your ChatGPT plan. <LinkOut href={LINKS.chatgptUsage}>Manage usage</LinkOut></p>}
    {ready && <div className="labelled"><span className="label">Effort</span>
      <Segmented label="Effort" options={EFFORTS} value={value.effort} onChange={effort => onChange({ ...value, effort })} />
      <p className="hint">Higher effort thinks longer. It takes more time and {onPlan(value.engine) ? 'uses more of your plan' : 'costs more'}.</p>
    </div>}
  </div>
}

function Models({ value, onChange }: { value: EngineChoice; onChange: (c: EngineChoice) => void }) {
  const name = useId(), models = useLoad(() => api.models.list(value.engine), [value.engine])
  const list = models.data
  useEffect(() => {
    if (list?.length && !list.some(m => m.id === value.model)) onChange({ ...value, model: (list.find(m => m.recommended) ?? list[0]!).id })
  }, [list, value.model])
  if (models.error) return <LoadError error={models.error} retry={models.reload} />
  if (!list) return <Spinner label="Loading models" />
  if (!list.length) return <LoadError error="No models are available for this account." retry={models.reload} />
  return <fieldset className="models"><legend className="label">Model</legend>
    {list.map(m => <label key={m.id} className="model">
      <input type="radio" name={name} checked={m.id === value.model} onChange={() => onChange({ ...value, model: m.id })} />
      <span className="model-name">{m.name}{m.recommended && <em>Recommended</em>}</span>
      <span className="model-blurb">{m.blurb}</span>
      {m.inputPrice !== undefined && m.outputPrice !== undefined && <span className="model-price" aria-label={`${price(m.inputPrice)} in and ${price(m.outputPrice)} out per million tokens`}>{price(m.inputPrice)} in<br />{price(m.outputPrice)} out</span>}
    </label>)}
    {list.some(m => m.inputPrice !== undefined) && <p className="hint">Prices are in US dollars per million tokens.</p>}
  </fieldset>
}
