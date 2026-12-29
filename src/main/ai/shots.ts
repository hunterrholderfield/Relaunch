import type { BrowserPage, PageBrowser } from '../contracts'
import { sleep, throwIfAborted } from './errors'

export type Viewport = 'desktop' | 'mobile'
export const VIEWPORTS = { desktop: { width: 1280, height: 800 }, mobile: { width: 390, height: 844, mobile: true } } as const
const MAX_SHOTS = { desktop: 8, mobile: 6 }

export interface PageLook { shots: { top: number; jpeg: Buffer }[]; height: number; next?: number; report: string }

/** Runs inside the page. Measures what a screenshot does not make obvious. */
const AUDIT = `(() => {
  const name = e => (e.tagName.toLowerCase() + (e.id ? '#' + e.id : '') + (typeof e.className === 'string' && e.className.trim() ? '.' + e.className.trim().split(/\\s+/).slice(0, 2).join('.') : '')).slice(0, 80)
  const vw = document.documentElement.clientWidth, seen = e => { const r = e.getBoundingClientRect(), s = getComputedStyle(e); return r.width > 1 && r.height > 1 && s.visibility !== 'hidden' && s.display !== 'none' }
  const all = [...document.body.querySelectorAll('*')].slice(0, 4000)
  const scrollWidth = Math.max(document.documentElement.scrollWidth, document.body.scrollWidth)
  const wide = scrollWidth > vw + 1 ? all.filter(e => seen(e) && e.getBoundingClientRect().right > vw + 1).slice(0, 6).map(name) : []
  const cv = document.createElement('canvas'); cv.width = cv.height = 1
  const g = cv.getContext('2d', { willReadFrequently: true })
  const rgba = c => { g.clearRect(0, 0, 1, 1); g.fillStyle = '#000'; g.fillStyle = c; g.fillRect(0, 0, 1, 1); return [...g.getImageData(0, 0, 1, 1).data] }
  const lum = c => { const f = c.slice(0, 3).map(v => { v /= 255; return v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4 }); return .2126 * f[0] + .7152 * f[1] + .0722 * f[2] }
  const low = []
  for (const e of all) {
    if (low.length >= 10) break
    if (![...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim().length > 1) || !seen(e) || e.closest('svg,[aria-hidden=true]')) continue
    let b = e, bg = null
    for (; b; b = b.parentElement) {
      const s = getComputedStyle(b)
      if (s.backgroundImage !== 'none' || s.position === 'absolute' || s.position === 'fixed' || +s.opacity < 1) { bg = null; break }
      const c = rgba(s.backgroundColor)
      if (c[3] === 255) { bg = c; break }
      if (c[3] > 0) { bg = null; break }
    }
    if (!b) bg = [255, 255, 255, 255]
    const s = getComputedStyle(e), fg = rgba(s.color)
    if (!bg || fg[3] < 255) continue
    const x = lum(fg), y = lum(bg), r = (Math.max(x, y) + .05) / (Math.min(x, y) + .05), px = parseFloat(s.fontSize)
    if (r < (px >= 24 || (px >= 18.66 && +s.fontWeight >= 700) ? 3 : 4.5)) low.push(name(e) + ' "' + e.textContent.trim().slice(0, 30) + '" ' + r.toFixed(1) + ':1')
  }
  const taps = vw < 600 ? all.filter(e => e.matches('button,nav a,input:not([type=hidden]),select,[class*=btn],[class*=button]') && seen(e) && e.getBoundingClientRect().height < 40).slice(0, 8).map(name) : []
  const broken = [...document.images].filter(i => i.complete && !i.naturalWidth && i.getAttribute('src')).map(i => i.getAttribute('src')).slice(0, 8)
  return { height: Math.max(document.documentElement.scrollHeight, document.body.scrollHeight), vw, scrollWidth, wide, low, taps, broken }
})()`
interface Audit { height: number; vw: number; scrollWidth: number; wide: string[]; low: string[]; taps: string[]; broken: string[] }

/** Opens a built page and photographs it screen by screen, so text stays readable for Claude. */
export async function lookAt(browser: PageBrowser, baseUrl: string, file: string, viewport: Viewport, from = 0, signal?: AbortSignal, maxShots = MAX_SHOTS[viewport]): Promise<PageLook> {
  const vp = VIEWPORTS[viewport]
  const url = new URL(file, baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`).href
  let page: BrowserPage | undefined
  try {
    page = await browser.open(url, { ...vp, timeoutMs: 30_000, signal })
    throwIfAborted(signal)
    const a = await page.evaluate<Audit | undefined>(AUDIT).catch(() => undefined)
    const height = Math.max(a?.height || vp.height, vp.height)
    const shots: PageLook['shots'] = []
    let top = Math.max(0, Math.min(Math.round(from), height - vp.height)), next: number | undefined
    for (;;) {
      await page.evaluate(`window.scrollTo({ top: ${top}, behavior: 'instant' })`).catch(() => {})
      await sleep(shots.length ? 350 : 700, signal) // let lazy images and entrance effects settle
      shots.push({ top, jpeg: await page.screenshot({ quality: 72 }) })
      if (top + vp.height >= height - 4) break
      const step = Math.min(top + vp.height, height - vp.height)
      if (shots.length >= maxShots) { next = step; break }
      top = step
    }
    const notes: string[] = []
    if (page.status >= 400) notes.push(`The page returned error ${page.status}.`)
    if (a) {
      if (a.scrollWidth > a.vw + 1) notes.push(`PROBLEM: scrolls sideways (${a.scrollWidth}px wide in a ${a.vw}px window). Too wide: ${a.wide.join(', ') || 'unknown element'}`)
      if (a.low.length) notes.push(`PROBLEM: low contrast: ${a.low.join('; ')}`)
      if (a.broken.length) notes.push(`PROBLEM: images that did not load: ${a.broken.join(', ')}`)
      if (a.taps.length) notes.push(`Small tap targets (under 40px high): ${a.taps.join(', ')}`)
    }
    if (page.stats.consoleErrors.length) notes.push(`Console errors: ${page.stats.consoleErrors.slice(0, 5).join(' | ').slice(0, 800)}`)
    if (page.stats.failed.length) notes.push(`Requests that failed: ${page.stats.failed.slice(0, 5).join(', ').slice(0, 800)}`)
    return { shots, height, next, report: notes.join('\n') || 'No layout, contrast or loading problems measured.' }
  } finally { await page?.close().catch(() => {}) }
}
