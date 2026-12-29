import { useState } from 'react'
import { Check, CircleAlert } from 'lucide-react'
import { media } from '../api'
import { bytes, count, domainOf, safeHex, seconds } from '../lib'
import { CopyButton, LinkOut, Note, Shot } from '../ui'
import { Loading, RunAgain, StageEmpty, StageHead, StageNotice } from './frame'
import type { StageProps } from './frame'

export function CaptureStage({ ws }: StageProps) {
  const [at, setAt] = useState(0), c = ws.capture, id = ws.project.id
  if (c === undefined) return <Loading ws={ws} />
  if (!c) return <StageEmpty ws={ws} stage="capture" />
  const page = c.pages[at] ?? c.pages[0], m = c.metrics, total = c.brand.colors.reduce((n, x) => n + x.weight, 0) || 1
  const checks: [boolean, string][] = [[m.https, m.https ? 'Secure connection' : 'No secure connection'], [m.mobileFriendly, m.mobileFriendly ? 'Fits phones' : 'Does not fit phones'], [!m.brokenLinks.length, m.brokenLinks.length ? count(m.brokenLinks.length, 'broken link') : 'No broken links']]
  return <div className="flow">
    <StageHead title="The current website" sub={<>{count(c.pages.length, 'page')} from {domainOf(c.url)}{c.platform ? `, made with ${c.platform}` : ''}</>}><RunAgain ws={ws} stage="capture" /></StageHead>
    <StageNotice ws={ws} stage="capture" />
    {c.warnings.length > 0 && <Note kind="warn" title="Some things could not be captured"><ul>{c.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul></Note>}
    <dl className="facts-strip">
      {m.homeLoadMs !== undefined && <div><dt>Home page loads in</dt><dd>{seconds(m.homeLoadMs)}</dd></div>}
      {m.homeBytes !== undefined && <div><dt>Page weight</dt><dd>{bytes(m.homeBytes)}</dd></div>}
      {m.homeRequests !== undefined && <div><dt>Files requested</dt><dd>{m.homeRequests}</dd></div>}
      <div className="checks"><dt className="sr">Checks</dt>{checks.map(([ok, text]) => <dd key={text} className={ok ? 'good' : 'bad'}>{ok ? <Check size={15} aria-hidden /> : <CircleAlert size={15} aria-hidden />}{text}</dd>)}</div>
    </dl>
    <div className="capture-cols">
      <section aria-labelledby="pages-h"><h2 id="pages-h">Pages</h2>
        <ul className="page-list">{c.pages.map((p, i) => <li key={p.url}><button type="button" aria-pressed={p === page} onClick={() => setAt(i)}><b>{p.title || p.path}</b><small>{p.path}{p.status >= 400 ? ` (error ${p.status})` : ''}</small></button></li>)}</ul>
      </section>
      {page && <section className="shots" aria-label={`Screenshots of ${page.title || page.path}`}>
        <figure className="crop shot-desktop"><div tabIndex={0} aria-label="Desktop screenshot, scrolls"><Shot src={page.screenshotFull || page.screenshotDesktop ? media(id, (page.screenshotFull ?? page.screenshotDesktop)!) : undefined} alt={`${page.title || page.path} on a computer`} /></div></figure>
        <figure className="crop shot-mobile"><div tabIndex={0} aria-label="Phone screenshot, scrolls"><Shot src={page.screenshotMobile ? media(id, page.screenshotMobile) : undefined} alt={`${page.title || page.path} on a phone`} /></div></figure>
      </section>}
    </div>
    <div className="capture-facts">
      <section><h2>Colours</h2>{c.brand.colors.length ? <><div className="color-bar" aria-hidden>{c.brand.colors.map(x => <i key={x.hex} style={{ backgroundColor: safeHex(x.hex), flexGrow: Math.max(x.weight / total, .04) }} />)}</div><p className="mono-list">{c.brand.colors.map(x => x.hex).join('  ')}</p></> : <p className="muted">None found</p>}
        <h2>Fonts</h2><p>{c.brand.fonts.join(', ') || <span className="muted">None found</span>}</p>
        {c.brand.logo && <><h2>Logo</h2><div className="logo-box"><Shot src={media(id, c.brand.logo)} alt="Logo of the current website" /></div></>}</section>
      <section><h2>Contact details</h2><ul className="contact">
        {[...c.contact.phones, ...c.contact.emails, ...c.contact.addresses, ...(c.contact.hours ? [c.contact.hours] : [])].map(x => <li key={x}><span>{x}</span><CopyButton text={x} label={`Copy ${x}`} /></li>)}
        {c.contact.socials.map(s => <li key={s.url}><LinkOut href={s.url}>{s.platform}</LinkOut></li>)}
        {!c.contact.phones.length && !c.contact.emails.length && !c.contact.addresses.length && !c.contact.socials.length && <li className="muted">None found. Add them to the project notes so the new site can show them.</li>}
      </ul></section>
      {m.brokenLinks.length > 0 && <section><h2>Broken links</h2><ul className="breaks">{m.brokenLinks.map(l => <li key={l}>{l}</li>)}</ul></section>}
    </div>
  </div>
}
