import type { CSSProperties, ReactNode } from 'react'
import type { Plan, PlanPage } from '../../../shared/types'
import { inkOn, safeHex } from '../lib'

export type Layout = PlanPage['sections'][number]['layout']
export const LAYOUTS: Record<Layout, string> = { hero: 'Opening', split: 'Text and picture', grid: 'Grid', list: 'List', gallery: 'Gallery', quote: 'Quote', stats: 'Numbers', steps: 'Steps', faq: 'Questions', form: 'Form', map: 'Map', cta: 'Call to action', text: 'Text', footer: 'Footer' }

/** The plan's own colours as variables, so every drawing on the page follows an edited swatch. */
export function wireVars(colors: Plan['design']['colors']): CSSProperties {
  const c = (role: string, fallback: string) => safeHex(colors.find(x => x.role === role)?.hex, fallback)
  const bg = c('background', '#ffffff'), primary = c('primary', '#30566a'), accent = c('accent', primary)
  return { '--w-bg': bg, '--w-surface': c('surface', '#eef1f2'), '--w-text': c('text', '#1a2226'), '--w-muted': c('muted', '#7c878c'), '--w-primary': primary, '--w-on-primary': inkOn(primary), '--w-accent': accent, '--w-on-accent': inkOn(accent) } as CSSProperties
}
const Lines = ({ w }: { w: number[] }) => <>{w.map((x, i) => <i key={i} className="w-line" style={{ width: `${x}%` }} />)}</>
const Pic = ({ className = '' }: { className?: string }) => <i className={`w-pic ${className}`} />
const Btn = () => <i className="w-btn" />
const Col = ({ children, className = '' }: { children: ReactNode; className?: string }) => <div className={`w-col ${className}`}>{children}</div>
const each = (n: number, f: (i: number) => ReactNode) => Array.from({ length: n }, (_, i) => f(i))

export function Wire({ layout, name }: { layout: Layout; name: string }) {
  const head = <b className="w-head">{name}</b>
  const body: Record<Layout, ReactNode> = {
    hero: <><Col><b className="w-head w-big">{name}</b><Lines w={[92, 70]} /><Btn /></Col><Pic className="w-tall" /></>,
    split: <><Pic className="w-tall" /><Col>{head}<Lines w={[96, 90, 60]} /></Col></>,
    grid: <Col>{head}<div className="w-row">{each(3, i => <Col key={i} className="w-card"><Lines w={[60]} /><Lines w={[95, 80]} /></Col>)}</div></Col>,
    list: <Col>{head}{each(3, i => <div key={i} className="w-item"><Lines w={[38]} /><Lines w={[16]} /></div>)}</Col>,
    gallery: <Col>{head}<div className="w-row">{each(4, i => <Pic key={i} />)}</div></Col>,
    quote: <Col className="w-center"><i className="w-mark">“</i>{head}<Lines w={[70, 52]} /></Col>,
    stats: <div className="w-row">{each(3, i => <Col key={i} className="w-stat"><i className="w-num" /><Lines w={[70]} /></Col>)}</div>,
    steps: <Col>{head}<div className="w-row w-steps">{each(3, i => <Col key={i}><i className="w-dot" /><Lines w={[70, 90]} /></Col>)}</div></Col>,
    faq: <Col>{head}{each(3, i => <div key={i} className="w-item"><Lines w={[56 + i * 8]} /><i className="w-plus" /></div>)}</Col>,
    form: <><Col>{head}<Lines w={[88, 66]} /></Col><Col><i className="w-input" /><i className="w-input" /><Btn /></Col></>,
    map: <><Col>{head}<Lines w={[80, 62, 50]} /></Col><i className="w-map" /></>,
    cta: <><Col>{head}<Lines w={[70]} /></Col><Btn /></>,
    text: <Col className="w-text">{head}<Lines w={[100, 96, 98, 60]} /></Col>,
    footer: <div className="w-row"><Col>{head}<Lines w={[70, 55]} /></Col><Col><Lines w={[60, 50, 55]} /></Col><Col><Lines w={[60, 45]} /></Col></div>
  }
  return <div className={`wire wire-${layout}`} aria-hidden>{body[layout] ?? body.text}</div>
}
