import * as cheerio from 'cheerio'
import path from 'node:path'
import type { Capture } from '../../shared/types'
import type { SiteFile } from './files'

export interface Issue { level: 'error' | 'warning'; file: string; message: string }
export interface CheckInput {
  files: SiteFile[]
  contact?: Capture['contact']
  /** Host of the old website; links back to it break on go-live. */
  oldHost?: string
  /** Pages the plan promises. */
  expectedPages?: string[]
}

const FONT_HOSTS = new Set(['fonts.googleapis.com', 'fonts.gstatic.com'])
const PLACEHOLDER = /lorem ipsum|dolor sit amet|\[(?:your|insert|placeholder|todo|tbd)\b[^\]]*\]/i
const NOTE_TO_SELF = /\b(?:TODO|FIXME|TBD):/ // case-sensitive: "todo" is an everyday word in Spanish and Portuguese
const bare = (h: string) => h.toLowerCase().replace(/^www\./, '')
const digits = (s: string) => s.replace(/\D/g, '')

/** Deterministic quality gate. Pure: takes file contents, touches nothing. */
export function checkSite({ files, contact, oldHost, expectedPages = [] }: CheckInput): { ok: boolean; issues: Issue[] } {
  const issues: Issue[] = []
  const add = (level: Issue['level'], file: string, message: string) => { if (!issues.some(i => i.file === file && i.message === message)) issues.push({ level, file, message }) }
  const names = new Set(files.map(f => f.path))
  const docs = new Map(files.filter(f => f.path.endsWith('.html') && f.text !== undefined).map(f => [f.path, cheerio.load(f.text!)]))
  const ids = new Map([...docs].map(([f, $]) => [f, new Set($('[id],a[name]').map((_, e) => $(e).attr('id') ?? $(e).attr('name') ?? '').get())]))

  /** Resolves a local reference to a file in the site, the way static hosts do. */
  const find = (from: string, ref: string): string | undefined => {
    let p = ref.split(/[?#]/)[0]
    try { p = decodeURIComponent(p) } catch { /* keep as written */ }
    if (!p) return from
    const joined = path.posix.normalize(p.startsWith('/') ? p.slice(1) || '.' : path.posix.join(path.posix.dirname(from), p)).replace(/^\.$/, '')
    if (joined.startsWith('..')) return undefined
    const base = joined.replace(/\/$/, '')
    return [joined, `${base}.html`, base ? `${base}/index.html` : 'index.html'].find(c => names.has(c))
  }
  const remote = (ref: string) => {
    if (!/^(https?:)?\/\//i.test(ref)) return undefined
    try { return new URL(ref, 'https://x.invalid') } catch { return undefined }
  }
  const asset = (file: string, ref: string | undefined, what: string) => {
    const r = ref?.trim()
    if (!r || r.startsWith('data:') || r.startsWith('#')) return
    const url = remote(r)
    if (url) {
      if (!FONT_HOSTS.has(url.hostname)) add('error', file, `${what} is loaded from another website (${url.hostname}). Copy it into the site or remove it.`)
    } else if (!find(file, r)) add('error', file, `${what} points to a missing file: ${r}`)
  }
  const css = (file: string, text: string) => {
    for (const m of text.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/url\(\s*(['"]?)(.*?)\1\s*\)|@import\s+(['"])(.*?)\3/g)) asset(file, m[2] ?? m[4], 'A stylesheet reference')
  }
  const js = (file: string, text: string) => {
    if (/\beval\s*\(|new\s+Function\s*\(|document\.write\s*\(/.test(text)) add('error', file, 'Script uses eval, new Function or document.write. Rewrite it without them.')
    if (/\b(fetch|XMLHttpRequest|sendBeacon|WebSocket|EventSource|importScripts)\b/.test(text) && /(https?:|wss?:)?\/\/[\w-]+\.\w/.test(text.replace(/^\s*\/\/.*$/gm, ''))) add('error', file, 'Script talks to another website. Scripts must only affect the page itself.')
  }

  for (const f of files) {
    if (f.bytes > 5_000_000) add('error', f.path, `File is ${(f.bytes / 1e6).toFixed(1)} MB; the limit is 5 MB.`)
    else if (f.bytes > 600_000 && /\.(png|jpe?g|webp|avif)$/i.test(f.path)) add('warning', f.path, `Image is ${Math.round(f.bytes / 1024)} KB. Use a smaller max_width.`)
    if (f.path.endsWith('.css') && f.text) css(f.path, f.text)
    if (f.path.endsWith('.js') && f.text) js(f.path, f.text)
  }

  for (const needed of ['index.html', '404.html', 'sitemap.xml', 'robots.txt']) if (!names.has(needed)) add('error', needed, 'This file is missing.')
  for (const p of expectedPages) if (!names.has(p)) add('error', p, 'The plan includes this page but it has not been built.')

  const titles = new Map<string, string>()
  for (const [file, $] of docs) {
    const missing = (what: string) => add('error', file, `Missing ${what}.`)
    if (!$('html').attr('lang')?.trim()) missing('the lang attribute on <html>')
    const title = $('head > title').text().trim()
    if (!title) missing('a <title>')
    else if (titles.has(title)) add('warning', file, `Same title as ${titles.get(title)}.`)
    else titles.set(title, file)
    if (!$('meta[name="description"]').attr('content')?.trim() && file !== '404.html') missing('a meta description')
    if (!/width=device-width/.test($('meta[name="viewport"]').attr('content') ?? '')) missing('the viewport meta tag')
    const h1 = $('h1').length
    if (!h1) missing('an <h1>')
    else if (h1 > 1) add('warning', file, `Has ${h1} <h1> headings; use one.`)
    if (!$('main').length) add('warning', file, 'Has no <main> landmark.')

    $('a[href], area[href]').each((_, el) => {
      const href = $(el).attr('href')!.trim()
      if (/^(mailto|tel|sms|whatsapp):/i.test(href)) return
      if (/^javascript:/i.test(href)) return add('error', file, 'A link uses javascript:. Use a <button> with a script instead.')
      if (href === '#' || href === '') return add('error', file, `Link "${$(el).text().trim().slice(0, 40)}" goes nowhere.`)
      const url = remote(href)
      if (url) { if (oldHost && bare(url.hostname) === bare(oldHost)) add('error', file, `Link points at the old website (${href}). Link to the new page, or copy the file with use_asset.`); return }
      if (/^[a-z][a-z0-9+.-]*:/i.test(href)) return
      const target = find(file, href)
      if (!target) return add('error', file, `Broken link: ${href}`)
      let hash = href.split('#')[1]
      try { hash = hash && decodeURIComponent(hash) } catch { /* keep */ }
      if (hash && hash !== 'top' && ids.get(target)?.has(hash) === false) add('error', file, `Link ${href} points to an id that does not exist.`)
    })
    $('img').each((_, el) => {
      const src = $(el).attr('src')
      if (!src) add('error', file, 'An <img> has no src.')
      asset(file, src, 'An image')
      if ($(el).attr('alt') === undefined) add('error', file, `Image ${src} has no alt attribute (use alt="" if it is decoration).`)
      if (!$(el).attr('width') || !$(el).attr('height')) add('warning', file, `Image ${src} has no width and height, so the page will jump while loading.`)
    })
    $('img[srcset], source[srcset]').each((_, el) => { for (const part of $(el).attr('srcset')!.split(/,\s+/)) asset(file, part.trim().split(/\s+/)[0], 'An image') })
    $('video[src], audio[src], source[src], video[poster]').each((_, el) => { asset(file, $(el).attr('src'), 'Media'); asset(file, $(el).attr('poster'), 'Media') })
    $('script').each((_, el) => {
      const src = $(el).attr('src')
      if (src) { remote(src) ? add('error', file, `Loads an external script (${src}). Only the site's own scripts are allowed.`) : asset(file, src, 'A script') }
      else if (/json/.test($(el).attr('type') ?? '')) { try { JSON.parse($(el).text()) } catch { add('error', file, 'Structured data (JSON-LD) is not valid JSON.') } }
      else js(file, $(el).text())
    })
    $('link[href]').each((_, el) => {
      const rel = ($(el).attr('rel') ?? '').toLowerCase()
      if (!/canonical|alternate|preconnect|dns-prefetch|me\b/.test(rel)) asset(file, $(el).attr('href'), rel.includes('stylesheet') ? 'A stylesheet' : 'A linked file')
    })
    $('style').each((_, el) => css(file, $(el).text()))
    $('[style]').each((_, el) => css(file, $(el).attr('style')!))
    $('form').each((_, el) => {
      const form = $(el)
      if (form.attr('role') === 'search' || form.find('input[type=search]').length) return
      if (form.attr('data-netlify') !== 'true') add('error', file, 'A form has no data-netlify="true", so nothing would receive it.')
      else if (!form.attr('name') || (form.attr('method') ?? '').toLowerCase() !== 'post') add('error', file, 'A form needs a name and method="POST".')
    })
    $('input:not([type=hidden]):not([type=submit]):not([type=button]), select, textarea').each((_, el) => {
      const e = $(el), id = e.attr('id')
      if (!e.closest('label').length && !e.attr('aria-label') && !e.attr('aria-labelledby') && !(id && $('label').is((_i, l) => $(l).attr('for') === id))) {
        if (e.closest('[hidden]').length === 0) add('error', file, `Form field "${e.attr('name') ?? id ?? '?'}" has no label.`)
      }
    })
    const text = $('body').clone().find('script,style').remove().end().text()
    const ph = PLACEHOLDER.exec(text) ?? NOTE_TO_SELF.exec(text)
    if (ph) add('error', file, `Contains placeholder text: "${ph[0].slice(0, 60)}"`)
  }

  if (contact && docs.size) {
    const html = [...docs.keys()].map(k => files.find(f => f.path === k)!.text!).join('\n')
    const all = `${html}\n${[...docs.values()].map($ => $('body').text()).join('\n')}`.toLowerCase()
    const allDigits = digits(all.replace(/&nbsp;|&#160;/g, ' ').replace(/[\s().\-–/\u00a0]+/g, ''))
    // The first of each is the main one. A crawl can pick up stray extras, so those only warn.
    contact.phones.forEach((p, i) => { const d = digits(p).replace(/^0+/, ''); if (d.length >= 6 && !allDigits.includes(d) && !allDigits.includes(d.slice(-9))) add(i ? 'warning' : 'error', 'site', `Phone number ${p} from the old site is nowhere on the new one.`) })
    contact.emails.forEach((e, i) => { if (!all.includes(e.toLowerCase())) add(i ? 'warning' : 'error', 'site', `Email ${e} from the old site is nowhere on the new one.`) })
    const flat = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')
    const flatAll = flat(all)
    for (const a of contact.addresses) if (a.length < 200 && !flatAll.includes(flat(a)) && !flatAll.includes(flat(a.split(/[,\n]/)[0]))) add('warning', 'site', `Address "${a.replace(/\s+/g, ' ')}" from the old site is nowhere on the new one.`)
    for (const s of contact.socials) if (!all.includes(s.url.toLowerCase().replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, ''))) add('warning', 'site', `${s.platform} link from the old site is nowhere on the new one.`)
  }
  issues.sort((a, b) => a.level.localeCompare(b.level) || a.file.localeCompare(b.file))
  return { ok: !issues.some(i => i.level === 'error'), issues }
}

export function describeIssues(issues: Issue[], max = 60): string {
  if (!issues.length) return 'No problems found.'
  const lines = issues.slice(0, max).map(i => `${i.level.toUpperCase()} ${i.file}: ${i.message}`)
  if (issues.length > max) lines.push(`…and ${issues.length - max} more.`)
  return lines.join('\n')
}
