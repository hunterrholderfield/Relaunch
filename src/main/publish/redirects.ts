import type { Capture, Plan } from '../../shared/types'
import { cleanPath, safeDecode, sitePages, type SiteFiles } from './prepare'

export interface Redirect {
  /** URL-encoded path without a trailing slash. */
  from: string
  /** Query parameters that must match, for old addresses such as /?page_id=12. */
  query: [string, string][]
  to: string
}

/** Vercel accepts 2,048; Netlify and browsers are fine with that too. */
const MAX_REDIRECTS = 2000
const TRACKING = /^(utm_\w+|fbclid|gclid|gad_source|msclkid|mc_[ce]id|_ga)$/i

/**
 * Works out where every old address should go. Sources never match a file that exists, and
 * destinations are always real pages, so rules cannot chain or loop.
 */
export function buildRedirects(files: SiteFiles, plan: Plan | undefined, capture: Capture | undefined): Redirect[] {
  const pages = new Set(sitePages(files))
  const base = capture?.url ?? 'http://site.invalid/'
  const rules = new Map<string, Redirect>()
  const bySlug = new Map<string, string>()
  for (const p of pages) bySlug.set(slug(p), p)

  const add = (old: string, to: string) => {
    const src = parseOld(old, base)
    if (!src || !pages.has(to)) return
    const { path, query } = src
    if (path === encodeURI(to) || path.startsWith('/.well-known')) return
    for (const from of variants(path)) {
      if (from === encodeURI(to)) continue
      // Without a query, an existing page or file keeps its own address.
      if (!query.length && (pages.has(safeDecode(from)) || files.has(safeDecode(from).slice(1)))) continue
      const key = `${from}?${new URLSearchParams(query)}`
      if (!rules.has(key)) rules.set(key, { from, query, to: encodeURI(to) })
    }
  }

  for (const page of plan?.pages ?? []) {
    const file = page.file.replace(/^\.?\/+/, '')
    if (files.has(file)) for (const old of page.replaces ?? []) add(old, cleanPath(file))
  }

  const planned = [...rules.values()]
  for (const page of capture?.pages ?? []) {
    if (page.status >= 400) continue
    const src = parseOld(page.url || page.path, base)
    if (!src) continue
    const key = `${src.path}?${new URLSearchParams(src.query)}`
    if (rules.has(key)) continue
    add(page.url || page.path, bestMatch(src, pages, bySlug, planned))
  }

  // A page that other rules lead to must not be sent on again because of a query it was handed.
  const list = [...rules.values()]
  const handed = new Set(list.flatMap(r => r.query.map(([k, v]) => `${r.to}?${k}=${v}`)))
  return list
    .filter(r => !r.query.some(([k, v]) => handed.has(`${r.from}?${k}=${v}`)))
    .sort((a, b) => b.query.length - a.query.length)
    .slice(0, MAX_REDIRECTS)
}

function parseOld(old: string, base: string): { path: string; query: [string, string][] } | undefined {
  let u: URL
  try { u = new URL(old.trim(), base) } catch { return }
  if (!/^https?:$/.test(u.protocol) || bare(u.hostname) !== bare(new URL(base).hostname)) return
  const path = u.pathname.replace(/\/{2,}/g, '/').replace(/\/+$/, '') || '/'
  if (/[\s\\]/.test(path)) return
  return { path, query: [...u.searchParams].filter(([k]) => k && !TRACKING.test(k)) }
}
const bare = (h: string) => h.toLowerCase().replace(/^www\./, '')

/** Hosts drop ".html" and "/index.html" before looking at our rules, so cover both spellings. */
function variants(path: string): string[] {
  const short = path.replace(/\/index\.html?$/i, '').replace(/\.html?$/i, '') || '/'
  return short === path ? [path] : [path, short]
}

const slug = (p: string) => safeDecode(p).split('/').filter(Boolean).pop()?.toLowerCase().replace(/\.(html?|php|aspx?|jsp|cfm)$/, '').replace(/[^\p{L}\p{N}]+/gu, '-') ?? ''

/** Same name first, then wherever its parent section went, then the home page. */
function bestMatch(src: { path: string; query: [string, string][] }, pages: Set<string>, bySlug: Map<string, string>, planned: Redirect[]): string {
  if (/^\/(index|home|default)?(\.\w+)?$/i.test(src.path) && !src.query.length) return '/'
  const same = bySlug.get(slug(src.path))
  if (same && same !== '/') return same
  const parts = src.path.split('/').filter(Boolean)
  while (parts.pop() && parts.length) {
    const parent = `/${parts.join('/')}`
    const rule = planned.find(r => r.from === parent && !r.query.length)
    if (rule) return safeDecode(rule.to)
    if (pages.has(parent)) return parent
  }
  return '/'
}
