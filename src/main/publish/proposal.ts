import { readFile, realpath } from 'node:fs/promises'
import { extname, join, resolve, sep } from 'node:path'
import { load } from 'cheerio'
import type { Capture, Plan, Project, Review, ScoreKey, Settings } from '../../shared/types'
import { cleanPath, safeDecode, type SiteFiles } from './prepare'

export interface ProposalInput {
  project: Project
  dir: string
  capture?: Capture
  review?: Review
  plan?: Plan
  agency: Settings['agency']
  site: SiteFiles
}

/** For the preview site: /proposal/ plus its images under _proposal/. The new site is shown live in a frame. */
export async function hostedProposal(input: ProposalInput): Promise<SiteFiles> {
  const files: SiteFiles = new Map()
  const shots = await screenshots(input)
  const image = (data: Shot | undefined, name: string) => {
    if (!data) return
    const path = `_proposal/${name}${data.ext}`
    files.set(path, data.bytes)
    return `/${path}`
  }
  files.set('proposal/index.html', Buffer.from(render(input, {
    before: image(shots.desktop, 'before-desktop'), beforeMobile: image(shots.mobile, 'before-mobile'),
    frame: 'src="/"', siteUrl: '/',
  })))
  return files
}

/** One file that works offline: images and the new home page are inside it. */
export async function singleFileProposal(input: ProposalInput): Promise<string> {
  const shots = await screenshots(input)
  const uri = (s: Shot | undefined) => s && `data:${MIME[s.ext] ?? 'image/jpeg'};base64,${s.bytes.toString('base64')}`
  const d = input.project.deployment
  const online = d && (!d.expiresAt || Date.parse(d.expiresAt) > Date.now()) ? d.url : undefined
  const home = input.site.get('index.html')
  return render(input, {
    before: uri(shots.desktop), beforeMobile: uri(shots.mobile),
    frame: home ? `sandbox="allow-scripts" srcdoc="${esc(inlineHome(home.toString('utf8'), input.site))}"` : undefined,
    siteUrl: online,
  })
}

// ── Images ──

interface Shot { bytes: Buffer; ext: string }
const MIME: Record<string, string> = {
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif', '.avif': 'image/avif', '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.otf': 'font/otf',
}

async function screenshots({ capture, dir }: ProposalInput): Promise<{ desktop?: Shot; mobile?: Shot }> {
  const home = capture?.pages.find(p => p.path === '/' || p.url === capture.url) ?? capture?.pages[0]
  const read = async (rel?: string): Promise<Shot | undefined> => {
    if (!rel) return
    try {
      const root = await realpath(dir)
      const abs = await realpath(resolve(join(root, rel)))
      const ext = extname(abs).toLowerCase()
      if (!abs.startsWith(root + sep) || !['.jpg', '.jpeg', '.png', '.webp'].includes(ext)) return
      return { bytes: await readFile(abs), ext }
    } catch { return }
  }
  return { desktop: await read(home?.screenshotDesktop ?? home?.screenshotFull), mobile: await read(home?.screenshotMobile) }
}

const MAX_INLINE = 12 * 1024 * 1024

/** Folds the home page's own styles, scripts, images and fonts into the document. */
function inlineHome(html: string, site: SiteFiles): string {
  const $ = load(html)
  let budget = MAX_INLINE
  const find = (ref: string, from: string): { path: string; data: Buffer } | undefined => {
    if (/^([a-z][a-z0-9+.-]*:|\/\/|#)/i.test(ref.trim())) return
    try {
      const path = safeDecode(new URL(ref.trim(), `http://site.invalid/${from}`).pathname).slice(1)
      const data = site.get(path)
      return data && { path, data }
    } catch { return }
  }
  const dataUri = (ref: string, from: string): string | undefined => {
    const f = find(ref, from)
    const mime = f && MIME[extname(f.path).toLowerCase()]
    if (!f || !mime || f.data.length > budget) return
    budget -= f.data.length
    return `data:${mime};base64,${f.data.toString('base64')}`
  }
  const css = (text: string, from: string) => text.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g, (m, _q, u: string) => { const d = dataUri(u, from); return d ? `url("${d}")` : m })

  $('link[rel~="stylesheet"][href]').each((_, el) => {
    const f = find($(el).attr('href')!, 'index.html')
    if (f) $(el).replaceWith($('<style></style>').text(css(f.data.toString('utf8'), f.path).replace(/<\/style/gi, '<\\/style')))
  })
  $('style').each((_, el) => { const t = $(el).text(); if (/url\((?!["']?data:)/.test(t)) $(el).text(css(t, 'index.html')) })
  $('[style*="url("]').each((_, el) => { $(el).attr('style', css($(el).attr('style')!, 'index.html')) })
  $('script[src]').each((_, el) => {
    const f = find($(el).attr('src')!, 'index.html')
    if (!f) return
    const wasDeferred = $(el).is('[defer]')
    $(el).removeAttr('src').removeAttr('defer').text(f.data.toString('utf8').replace(/<\/script/gi, '<\\/script'))
    if (wasDeferred) $('body').append($(el)) // inline scripts ignore "defer"
  })
  $('img[src], source[src]').each((_, el) => { const d = dataUri($(el).attr('src')!, 'index.html'); if (d) $(el).attr('src', d) })
  $('img[srcset]').removeAttr('srcset')
  $('picture source[srcset]').remove()
  $('meta[http-equiv="Content-Security-Policy" i]').remove()
  return $.html()
}

// ── Page ──

export const esc = (s: unknown) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')

const SCORES: [ScoreKey, string][] = [['design', 'Design'], ['content', 'Content'], ['mobile', 'Phones'], ['speed', 'Speed'], ['seo', 'Search visibility'], ['accessibility', 'Accessibility'], ['conversion', 'Turning visits into enquiries'], ['trust', 'Trust']]
const IMPACT = { high: 0, medium: 1, low: 2 } as const

interface Media { before?: string; beforeMobile?: string; frame?: string; siteUrl?: string }

function render({ project, capture, review, plan, agency }: ProposalInput, media: Media): string {
  const business = review?.business?.name || capture?.title || project.name
  const accent = readable(plan?.design?.colors?.find(c => c.role === 'primary')?.hex ?? plan?.design?.colors?.find(c => c.role === 'accent')?.hex)
  const findings = [...review?.findings ?? []].sort((a, b) => IMPACT[a.impact] - IMPACT[b.impact]).slice(0, 6)
  const site = media.siteUrl
  const openSite = site ? `<a class="btn" href="${esc(site)}" target="_blank" rel="noopener">Open the new website</a>` : ''
  const both = media.before && media.frame
  const iframe = (cls: string) => media.frame ? `<iframe class="${cls}" ${media.frame} title="New website for ${esc(business)}" tabindex="-1" inert></iframe>` : ''
  const contact = [
    agency.email && `<a href="mailto:${esc(encodeURI(agency.email))}">${esc(agency.email)}</a>`,
    agency.phone && `<a href="tel:${esc(agency.phone.replace(/[^\d+]/g, ''))}">${esc(agency.phone)}</a>`,
    webLink(agency.website),
  ].filter(Boolean)

  const stage = media.before || media.frame ? `
<section class="stage-wrap" aria-label="Before and after">
  <div class="stage${both ? '' : ' single'}" data-stage>
    ${iframe('after')}
    ${media.before ? `<picture class="before">${media.beforeMobile ? `<source media="(max-width: 700px)" srcset="${esc(media.beforeMobile)}">` : ''}<img src="${esc(media.before)}" alt="The current home page of ${esc(business)}"></picture>` : ''}
    ${both ? `<span class="handle" aria-hidden="true"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 7l-5 5 5 5M15 7l5 5-5 5"/></svg></span>
    <input type="range" min="0" max="100" value="36" step="0.5" aria-label="Compare today's website with the proposed one">` : ''}
  </div>
  ${both ? '<div class="hint"><b>Today</b><span>Drag to compare</span><b>Proposed</b></div>' : ''}
</section>` : ''

  const phones = media.beforeMobile && media.frame ? `
<section class="phones">
  <div class="phones-text"><h2>On a phone</h2><p>Many people will first meet ${esc(business)} on a small screen, so the new site is designed for that too.</p></div>
  <figure><div class="phone"><img src="${esc(media.beforeMobile)}" alt="Current home page on a phone"></div><figcaption>Today</figcaption></figure>
  <figure><div class="phone" data-phone>${iframe('mini')}</div><figcaption>Proposed</figcaption></figure>
</section>` : ''

  const measured = capture ? [
    capture.metrics.homeLoadMs ? `Home page loaded in ${(capture.metrics.homeLoadMs / 1000).toFixed(1)} seconds` : '',
    capture.metrics.homeBytes ? `${(capture.metrics.homeBytes / 1_048_576).toFixed(1)} MB downloaded` : '',
    capture.pages.length ? `${capture.pages.length} ${capture.pages.length === 1 ? 'page' : 'pages'} reviewed` : '',
  ].filter(Boolean).join(', ') : ''

  const scores = review ? `
<section class="two">
  <div class="aside"><h2>Where the site is today</h2><p>Our review of the current website, out of 100. The lower the number, the more there is to gain.</p>${measured ? `<p class="small">${esc(measured)} on ${esc(date(capture!.capturedAt))}.</p>` : ''}</div>
  <dl class="scores">${SCORES.map(([k, label]) => {
    const s = review.scores?.[k]
    if (!s) return ''
    const n = Math.max(0, Math.min(100, Math.round(Number(s.score) || 0)))
    return `<div><dt>${label}</dt><dd><span class="num">${n}</span><span class="bar" aria-hidden="true"><i style="width:${n}%"></i></span><span class="note">${esc(s.note)}</span></dd></div>`
  }).join('')}</dl>
</section>` : ''

  const fixes = findings.length ? `
<section>
  <h2>What changes, and why</h2>
  <div class="fixes">
    ${findings.map(f => `<article><div><h3>${esc(f.title)}</h3><p>${esc(f.detail)}</p></div><div class="fix"><p class="lbl">In the new site</p><p>${esc(f.fix)}</p></div></article>`).join('')}
  </div>
</section>` : ''

  const keep = review?.keep?.length ? `
<section class="two">
  <div class="aside"><h2>What stays</h2><p>What already works for ${esc(business)} carries over.</p></div>
  <ul class="keep">${review.keep.slice(0, 8).map(k => `<li>${esc(k)}</li>`).join('')}</ul>
</section>` : ''

  const pages = plan?.pages?.length ? `
<section class="two">
  <div class="aside"><h2>The new pages</h2>${plan.strategy ? `<p>${esc(plan.strategy)}</p>` : ''}</div>
  <ul class="pages">${plan.pages.map(p => {
    const title = site ? `<a href="${esc(site.replace(/\/$/, '') + encodeURI(cleanPath(p.file)))}" target="_blank" rel="noopener">${esc(p.title)}</a>` : esc(p.title)
    return `<li><h3>${title}</h3><p>${esc(p.purpose)}</p></li>`
  }).join('')}</ul>
</section>` : ''

  const next = `
<section class="two">
  <div class="aside"><h2>What happens next</h2><p>Nothing about your current website changes until you say so.</p></div>
  <ol class="steps">
    <li><h3>You tell us what to adjust</h3><p>Wording, photos, prices, pages. We make the changes and update the preview.</p></li>
    <li><h3>You approve it</h3><p>We remove the concept label and prepare the final version. Links to your old pages are sent to the matching new ones.</p></li>
    <li><h3>We point your domain at it</h3><p>You keep your domain name. We send the exact records to change, for you or your IT person. Your email settings are listed separately and protected.</p></li>
    <li><h3>We check it is live</h3><p>We confirm the site loads securely on your address. The old site can be switched back on quickly if anything is wrong, and you cancel the old hosting only when you are happy.</p></li>
  </ol>
</section>`

  const questions = plan?.openQuestions?.length ? `
<section class="two">
  <div class="aside"><h2>Questions for you</h2><p>Your answers will make the site more accurate.</p></div>
  <ul class="qs">${plan.openQuestions.slice(0, 8).map(q => `<li>${esc(q)}</li>`).join('')}</ul>
</section>` : ''

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<title>A new website for ${esc(business)}</title>
<style>${style(accent)}</style>
</head>
<body>
<header class="top"><span>${agency.name ? esc(agency.name) : 'Website proposal'}</span><span>${esc(date(project.deployment?.publishedAt ?? project.updatedAt))}</span></header>
<main>
<section class="hero">
  <h1>A new website for ${esc(business)}</h1>
  <div class="lead">${plan?.headline ? `<p>${esc(plan.headline)}</p>` : ''}${openSite}</div>
</section>
${stage}
${plan?.improvements?.length ? `<section class="swap"><h2>In short</h2><ul>${plan.improvements.slice(0, 4).map(i => `<li><span>${esc(i.from)}</span><strong>${esc(i.to)}</strong></li>`).join('')}</ul></section>` : ''}
${phones}${fixes}${scores}${keep}${pages}${next}${questions}
</main>
<footer>
  <div class="end">
    <h2>${contact.length ? 'Tell us what you think' : 'Thank you for looking'}</h2>
    <div>${agency.name ? `<p>${esc(agency.name)}</p>` : ''}${contact.map(c => `<p>${c}</p>`).join('')}${openSite}</div>
  </div>
  <p class="small">This is a concept prepared for ${esc(business)}. It is not the official website, and names, logos and photos belong to their owners.</p>
</footer>
<script>${SCRIPT}</script>
</body>
</html>
`
}

function webLink(url: string): string {
  if (!url) return ''
  try {
    const u = new URL(/^https?:\/\//i.test(url) ? url : `https://${url}`)
    return `<a href="${esc(u.href)}" target="_blank" rel="noopener">${esc(u.host + u.pathname.replace(/\/$/, ''))}</a>`
  } catch { return '' }
}

function date(iso: string): string {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })
}

/** The redesign's own colour, darkened until white text on it (and it on white) is easy to read. */
function readable(hex: string | undefined): string {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex ?? '')
  let h = m ? m[1]! : '1f3a5f'
  if (h.length === 3) h = [...h].map(c => c + c).join('')
  let rgb = [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16))
  const lum = (c: number[]) => c.map(v => { const s = v / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4 }).reduce((a, v, i) => a + v * [0.2126, 0.7152, 0.0722][i]!, 0)
  while (1.05 / (lum(rgb) + 0.05) < 5.5) rgb = rgb.map(v => Math.floor(v * 0.94))
  return `#${rgb.map(v => v.toString(16).padStart(2, '0')).join('')}`
}

const SCRIPT = `(function(){
var s=document.querySelector('[data-stage]'),p=document.querySelector('[data-phone]');
function fit(box,w){var f=box&&box.querySelector('iframe');if(!f||!box.clientWidth)return;var k=box.clientWidth/w;f.style.width=w+'px';f.style.height=Math.ceil(box.clientHeight/k)+'px';f.style.transform='scale('+k+')'}
function all(){if(s)fit(s,window.innerWidth<=700?390:1440);fit(p,390)}
all();addEventListener('resize',all);
var r=s&&s.querySelector('input');if(r){var set=function(){s.style.setProperty('--x',r.value+'%')};r.addEventListener('input',set);set()}
})()`

const style = (accent: string) => `
:root{--accent:${accent};--ink:#14171c;--mute:#5a616c;--line:#dfe3e8;--soft:#f3f5f7;color-scheme:light}
*{box-sizing:border-box;margin:0}
html{-webkit-text-size-adjust:100%}
body{background:#fff;color:var(--ink);font:400 17px/1.6 system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",sans-serif;-webkit-font-smoothing:antialiased;overflow-wrap:break-word}
main,.top,footer{max-width:1240px;margin:0 auto;padding-inline:clamp(20px,4vw,48px)}
.top{display:flex;justify-content:space-between;gap:20px;padding-block:22px;font-size:15px;color:var(--mute)}
.top span:first-child{color:var(--ink);font-weight:600}
h1,h2{font-weight:650;letter-spacing:-.028em;line-height:1.06;text-wrap:balance}
h1{font-size:clamp(40px,5.2vw,70px);max-width:19ch}
h2{font-size:clamp(27px,3vw,38px)}
h3{font-size:19px;font-weight:620;line-height:1.35;letter-spacing:-.008em}
p{text-wrap:pretty}
a{color:var(--accent);text-underline-offset:3px}
a:focus-visible,input:focus-visible+*,.btn:focus-visible{outline:3px solid var(--accent);outline-offset:3px}
ul,ol,dl{list-style:none;padding:0}
.small{font-size:14px;color:var(--mute)}
.hero{display:grid;grid-template-columns:minmax(0,1.65fr) minmax(0,1fr);gap:28px 56px;align-items:end;padding-block:clamp(32px,4vw,56px) clamp(30px,3.4vw,48px)}
.lead p{font-size:20px;line-height:1.5;color:var(--mute);margin-bottom:22px}
.btn{display:inline-block;background:var(--accent);color:#fff;text-decoration:none;font-weight:600;font-size:16px;line-height:1.2;padding:14px 20px;border-radius:8px}
.btn:hover{filter:brightness(1.12)}
.stage{--x:36%;position:relative;aspect-ratio:1440/860;overflow:hidden;border-radius:12px;background:var(--soft);box-shadow:0 0 0 1px var(--line),0 30px 60px -30px rgba(20,23,28,.35)}
.stage iframe,.phone iframe{position:absolute;top:0;left:0;border:0;transform-origin:0 0;background:#fff}
.before{position:absolute;inset:0;clip-path:inset(0 calc(100% - var(--x)) 0 0)}
.stage.single .before{clip-path:none}
.before img{display:block;width:100%;height:100%;object-fit:cover;object-position:top;background:#fff}
.stage input{position:absolute;inset:0;width:100%;height:100%;margin:0;opacity:0;cursor:ew-resize;touch-action:pan-y}
.handle{position:absolute;top:0;bottom:0;left:var(--x);width:3px;margin-left:-1.5px;background:#fff;box-shadow:0 0 0 1px rgba(20,23,28,.18);pointer-events:none}
.handle svg{position:absolute;top:50%;left:50%;width:46px;height:46px;padding:12px;margin:-23px 0 0 -23px;border-radius:50%;background:#fff;color:var(--ink);box-shadow:0 2px 14px rgba(20,23,28,.3)}
.stage:has(input:focus-visible) .handle svg{outline:3px solid var(--accent)}
.hint{display:flex;justify-content:space-between;margin-top:18px;font-size:15px;color:var(--mute)}
.hint b{font-weight:620;color:var(--ink)}.hint b:last-child{color:var(--accent)}
main>section:not(.hero,.stage-wrap){padding-block:clamp(52px,6.5vw,92px);border-top:1px solid var(--line)}
.stage-wrap{padding-bottom:clamp(44px,5vw,72px)}
.swap{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,2.4fr);gap:24px 56px}
.swap ul{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:30px 44px}
.swap li span{display:block;color:var(--mute);font-size:16px;margin-bottom:5px}
.swap strong{display:block;font-size:20px;line-height:1.35;font-weight:620;letter-spacing:-.01em}
.two{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,2.4fr);gap:28px 56px;align-items:start}
.aside p{margin-top:14px;color:var(--mute);max-width:34ch}
.phones{display:grid;grid-template-columns:minmax(0,1fr) 270px 270px;gap:28px 56px;align-items:center}
.phones-text p{margin-top:14px;color:var(--mute);max-width:36ch}
.phone{position:relative;aspect-ratio:390/800;overflow:hidden;border-radius:30px;border:7px solid var(--ink);background:#fff}
.phone img{display:block;width:100%;height:100%;object-fit:cover;object-position:top}
figcaption{margin-top:14px;text-align:center;font-size:15px;font-weight:600}
.fixes{margin-top:34px;display:grid;gap:14px}
.fixes article{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);border-radius:12px;overflow:hidden;background:var(--soft)}
.fixes article>div{padding:28px 32px}
.fixes h3+p{margin-top:8px;color:var(--mute)}
.fix{background:color-mix(in srgb,var(--accent) 9%,#fff)}
.lbl{font-size:15px;font-weight:620;color:var(--accent);margin-bottom:6px}
.scores>div{display:grid;grid-template-columns:minmax(0,170px) minmax(0,1fr);gap:4px 28px;padding-block:18px;border-top:1px solid var(--line)}
.scores>div:first-child{border-top:0;padding-top:4px}
.scores dt{font-weight:620;line-height:1.35}
.scores dd{display:grid;grid-template-columns:38px minmax(0,1fr);gap:7px 12px;align-items:center}
.num{font-weight:620;font-variant-numeric:tabular-nums}
.bar{height:8px;border-radius:4px;background:var(--line);overflow:hidden}
.bar i{display:block;height:100%;border-radius:4px;background:var(--accent)}
.note{grid-column:1/-1;font-size:16px;line-height:1.5;color:var(--mute)}
.keep,.qs{display:grid;gap:0}
.keep li,.qs li{padding-block:15px;border-top:1px solid var(--line);font-size:18px;line-height:1.5}
.keep li:first-child,.qs li:first-child{border-top:0;padding-top:4px}
.pages{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:30px 44px}
.pages p{margin-top:5px;color:var(--mute);font-size:16px}
.steps{counter-reset:n;display:grid;gap:30px}
.steps li{counter-increment:n;position:relative;padding-left:58px}
.steps li:before{content:counter(n);position:absolute;left:0;top:-3px;width:36px;height:36px;border-radius:50%;display:grid;place-items:center;background:var(--accent);color:#fff;font-weight:620;font-size:16px}
.steps p{margin-top:5px;color:var(--mute);max-width:62ch}
footer{padding-bottom:36px}
.end{display:grid;grid-template-columns:minmax(0,1.4fr) minmax(0,1fr);gap:28px 56px;padding:clamp(32px,5vw,64px);border-radius:14px;background:var(--ink);color:#fff}
.end h2{font-size:clamp(32px,4.4vw,56px)}
.end p{font-size:18px;margin-bottom:4px}
.end p:first-child{font-weight:620}
.end p a{color:#fff}
.end .btn{margin-top:22px;background:#fff;color:var(--ink)}
footer>.small{margin-top:26px;max-width:80ch}
@media (max-width:960px){
.hero,.two,.swap{grid-template-columns:minmax(0,1fr)}
.aside p{max-width:60ch}
.phones{grid-template-columns:repeat(2,minmax(0,270px))}
.phones-text{grid-column:1/-1}
}
@media (max-width:700px){
body{font-size:16px}
.phones{display:none}
.stage{aspect-ratio:390/680}
.fixes article,.pages,.swap ul,.end,.scores>div{grid-template-columns:minmax(0,1fr)}
.fixes article>div{padding:22px}
}
@media print{.btn,.hint{display:none}section{break-inside:avoid}}
`
