import { createContext, useCallback, useContext, useEffect, useId, useRef, useState } from 'react'
import type { ButtonHTMLAttributes, KeyboardEvent, ReactNode, RefObject } from 'react'
import { AlertTriangle, Check, CircleCheck, CircleX, Copy, ExternalLink, ImageOff, Info, LoaderCircle, X } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { errorText, openLink } from './lib'

export const cx = (...c: (string | false | undefined | null)[]) => c.filter(Boolean).join(' ')

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & { kind?: 'primary' | 'plain' | 'quiet' | 'danger'; icon?: LucideIcon; busy?: boolean; big?: boolean; ref?: RefObject<HTMLButtonElement | null> }
export function Button({ kind = 'plain', icon: Icon, busy, big, className, children, disabled, onClick, ...rest }: ButtonProps) {
  // aria-disabled while busy keeps keyboard focus where it was.
  return <button type="button" {...rest} disabled={disabled} aria-disabled={busy || undefined} onClick={busy ? e => e.preventDefault() : onClick} className={cx('btn', `btn-${kind}`, big && 'btn-big', className)}>
    {busy ? <LoaderCircle className="spin" size={16} aria-hidden /> : Icon && <Icon size={16} aria-hidden />}{children}
  </button>
}
export function IconButton({ label, icon: Icon, className, ...rest }: Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> & { label: string; icon: LucideIcon; ref?: RefObject<HTMLButtonElement | null> }) {
  return <button type="button" {...rest} aria-label={label} title={label} className={cx('icon-btn', className)}><Icon size={16} aria-hidden /></button>
}
export function LinkOut({ href, children }: { href: string; children: ReactNode }) {
  return <button type="button" className="link" onClick={() => openLink(href)}>{children}<ExternalLink size={13} aria-hidden /></button>
}

export function Field({ label, hint, error, children }: { label: string; hint?: ReactNode; error?: string | undefined; children: (p: { id: string; 'aria-describedby'?: string; 'aria-invalid'?: boolean }) => ReactNode }) {
  const id = useId(), note = error || hint
  return <div className="field">
    <label htmlFor={id}>{label}</label>
    {children({ id, ...(note ? { 'aria-describedby': `${id}-n` } : {}), ...(error ? { 'aria-invalid': true } : {}) })}
    {note && <p id={`${id}-n`} className={error ? 'field-error' : 'hint'} role={error ? 'alert' : undefined}>{note}</p>}
  </div>
}
export function Segmented<T extends string>({ label, options, value, onChange, disabled }: { label: string; options: { value: T; label: string; icon?: LucideIcon }[]; value: T; onChange: (v: T) => void; disabled?: boolean }) {
  const name = useId()
  return <fieldset className="segmented" disabled={disabled}><legend className="sr">{label}</legend>
    {options.map(({ value: v, label: l, icon: Icon }) => <label key={v} title={Icon ? l : undefined}>
      <input type="radio" name={name} checked={v === value} onChange={() => onChange(v)} />
      <span>{Icon ? <><Icon size={16} aria-hidden /><i className="sr">{l}</i></> : l}</span>
    </label>)}
  </fieldset>
}
export function Toggle({ label, hint, checked, onChange, disabled }: { label: string; hint?: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  const id = useId()
  return <label className="toggle">
    <input type="checkbox" role="switch" checked={checked} disabled={disabled} aria-describedby={hint ? id : undefined} onChange={e => onChange(e.target.checked)} />
    <span><b>{label}</b>{hint && <small id={id}>{hint}</small>}</span>
  </label>
}

export function CopyButton({ text, label = 'Copy', children }: { text: string; label?: string; children?: ReactNode }) {
  const [done, setDone] = useState(false), toast = useToast()
  useEffect(() => { if (!done) return; const t = setTimeout(() => setDone(false), 1600); return () => clearTimeout(t) }, [done])
  const copy = () => navigator.clipboard.writeText(text).then(() => setDone(true), () => toast('Could not copy. Select the text and copy it by hand.', 'error'))
  const Icon = done ? Check : Copy
  return children
    ? <Button icon={Icon} onClick={copy}>{done ? 'Copied' : children}</Button>
    : <button type="button" className={cx('icon-btn', done && 'is-ok')} aria-label={done ? 'Copied' : label} title={done ? 'Copied' : label} onClick={copy}><Icon size={15} aria-hidden /></button>
}

const NOTE_ICON = { info: Info, warn: AlertTriangle, error: CircleX, ok: CircleCheck }
export function Note({ kind = 'info', title, children, action }: { kind?: keyof typeof NOTE_ICON; title?: string; children?: ReactNode; action?: ReactNode }) {
  const Icon = NOTE_ICON[kind]
  return <div className={`note note-${kind}`} role={kind === 'error' ? 'alert' : undefined}>
    <Icon size={18} aria-hidden /><div>{title && <strong>{title}</strong>}{children && <div>{children}</div>}</div>{action && <div className="note-action">{action}</div>}
  </div>
}
export const Spinner = ({ label = 'Loading' }: { label?: string }) => <div className="loading" role="status"><LoaderCircle className="spin" size={18} aria-hidden />{label}</div>
export function LoadError({ error, retry }: { error: string; retry: () => void }) {
  return <Note kind="error" title="This did not load" action={<Button onClick={retry}>Try again</Button>}>{error}</Note>
}
export function Shot({ src, alt, className }: { src?: string | undefined; alt: string; className?: string }) {
  const [bad, setBad] = useState<string>()
  if (!src || bad === src) return <div className={cx('shot-none', className)}><ImageOff size={20} aria-hidden /><span>No picture</span></div>
  return <img className={className} src={src} alt={alt} loading="lazy" onError={() => setBad(src)} />
}

/** Loads once per key and again on reload(). Late answers for an old key are dropped. */
export function useLoad<T>(load: () => Promise<T>, deps: unknown[]) {
  const [state, set] = useState<{ data?: T; error?: string; loading: boolean }>({ loading: true })
  const turn = useRef(0)
  const reload = useCallback(() => {
    const mine = ++turn.current
    set(s => ({ ...(s.data !== undefined ? { data: s.data } : {}), loading: true }))
    load().then(data => { if (mine === turn.current) set({ data, loading: false }) }, e => { if (mine === turn.current) set({ error: errorText(e), loading: false }) })
  }, deps)
  useEffect(() => { set({ loading: true }); reload(); return () => { turn.current++ } }, [reload])
  return { ...state, reload, set: (data: T) => { turn.current++; set({ data, loading: false }) } }
}
/** Runs one action at a time and keeps its error for display. */
export function useAction() {
  const [busy, setBusy] = useState(false), [error, setError] = useState<string>()
  const live = useRef(false), alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  const run = useCallback(async (fn: () => Promise<unknown>): Promise<boolean> => {
    if (live.current) return false
    live.current = true; setBusy(true); setError(undefined)
    try { await fn(); return true } catch (e) { if (alive.current) setError(errorText(e)); return false } finally { live.current = false; if (alive.current) setBusy(false) }
  }, [])
  return { busy, error, run, clear: () => setError(undefined) }
}

export function Dialog({ title, onClose, children, footer, wide }: { title: string; onClose: () => void; children: ReactNode; footer?: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null), id = useId()
  useEffect(() => { const d = ref.current!; if (!d.open) d.showModal(); return () => d.close() }, [])
  return <dialog ref={ref} aria-labelledby={id} className={cx('dialog', wide && 'dialog-wide')} onCancel={e => { if (e.target !== ref.current) return; e.preventDefault(); onClose() }} onMouseDown={e => { if (e.target === ref.current) onClose() }}>
    <div className="dialog-in"><header><h2 id={id}>{title}</h2><IconButton label="Close" icon={X} onClick={onClose} /></header><div className="dialog-body">{children}</div>{footer && <footer>{footer}</footer>}</div>
  </dialog>
}

export interface MenuItem { label: string; icon: LucideIcon; onSelect: () => void; danger?: boolean; disabled?: boolean }
export function Menu({ label, icon: Icon, items, children }: { label: string; icon: LucideIcon; items: MenuItem[]; children?: ReactNode }) {
  const [open, setOpen] = useState(false), box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    box.current?.querySelector<HTMLElement>('[role=menuitem]:not(:disabled)')?.focus()
    const away = (e: Event) => { if (!box.current?.contains(e.target as Node)) setOpen(false) }
    document.addEventListener('mousedown', away); document.addEventListener('focusin', away)
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('focusin', away) }
  }, [open])
  const close = () => { setOpen(false); box.current?.querySelector('button')?.focus() }
  const keys = (e: KeyboardEvent) => {
    if (!open) return
    if (e.key === 'Escape') { e.stopPropagation(); close() }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      const all = [...box.current!.querySelectorAll<HTMLElement>('[role=menuitem]:not(:disabled)')], i = all.indexOf(document.activeElement as HTMLElement)
      all[(i + (e.key === 'ArrowDown' ? 1 : -1) + all.length) % all.length]?.focus()
    }
  }
  return <div className="menu" ref={box} onKeyDown={keys}>
    <button type="button" className={children ? 'btn btn-plain' : 'icon-btn'} aria-label={children ? undefined : label} title={children ? undefined : label} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(o => !o)}><Icon size={16} aria-hidden />{children}</button>
    {open && <div role="menu" aria-label={label} className="menu-list">{items.map(({ label: l, icon: I, onSelect, danger, disabled }) =>
      <button key={l} type="button" role="menuitem" disabled={disabled} className={danger ? 'is-danger' : undefined} onClick={() => { close(); onSelect() }}><I size={15} aria-hidden />{l}</button>)}</div>}
  </div>
}

type Ask = { title: string; body: ReactNode; confirm: string; danger?: boolean }
type ToastFn = (text: string, kind?: 'ok' | 'error') => void
const Ctx = createContext<{ toast: ToastFn; confirm: (a: Ask) => Promise<boolean> }>({ toast: () => undefined, confirm: async () => false })
export const useToast = () => useContext(Ctx).toast
export const useConfirm = () => useContext(Ctx).confirm
export function Feedback({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<{ id: number; text: string; kind: 'ok' | 'error' }[]>([])
  const [ask, setAsk] = useState<Ask & { answer: (v: boolean) => void }>()
  const next = useRef(0)
  const drop = (id: number) => setToasts(t => t.filter(x => x.id !== id))
  const toast = useCallback<ToastFn>((text, kind = 'ok') => { const id = next.current++; setToasts(t => [...t.slice(-2), { id, text, kind }]); setTimeout(() => drop(id), kind === 'error' ? 9000 : 4000) }, [])
  const confirm = useCallback((a: Ask) => new Promise<boolean>(answer => setAsk({ ...a, answer })), [])
  const [value] = useState({ toast, confirm })
  const finish = (v: boolean) => { ask?.answer(v); setAsk(undefined) }
  return <Ctx value={value}>{children}
    {ask && <Dialog title={ask.title} onClose={() => finish(false)} footer={<><Button onClick={() => finish(false)}>Cancel</Button><Button kind={ask.danger ? 'danger' : 'primary'} onClick={() => finish(true)}>{ask.confirm}</Button></>}><div className="prose">{ask.body}</div></Dialog>}
    <div className="toasts" role="status" aria-live="polite">{toasts.map(t => <div key={t.id} className={`toast toast-${t.kind}`}>{t.kind === 'ok' ? <Check size={16} aria-hidden /> : <CircleX size={16} aria-hidden />}<span>{t.text}</span><IconButton label="Dismiss" icon={X} onClick={() => drop(t.id)} /></div>)}</div>
  </Ctx>
}
