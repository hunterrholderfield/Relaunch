import { parse as parseHost } from 'tldts'

const BINARY = /\.(?:jpe?g|png|gif|webp|avif|svg|ico|bmp|tiff?|heic|pdf|docx?|xlsx?|pptx?|odt|csv|zip|rar|7z|gz|tar|dmg|exe|msi|apk|mp[34]|m4[av]|mov|avi|wmv|webm|og[gv]|wav|css|js|mjs|json|xml|rss|atom|txt|ics|vcf|woff2?|ttf|eot)$/i
/** Pages with nothing to learn from, or that change something when visited. */
const SKIP_PATH = /(?:^|\/)(?:wp-(?:admin|login|json|content|includes|cron)|admin(?:istrator)?|log-?in|log-?out|sign-?(?:in|up|out)|register|my-?account|account|cart|basket|checkout|wishlist|feed|rss|xmlrpc|cgi-bin|search|tags?|author|categor(?:y|ies)|trackback|password|cdn-cgi|unsubscribe|delete|remove)(?:\/|\.\w{2,5}$|$)/i
const SKIP_QUERY = /(?:^|&)(?:add-to-cart|add_to_cart|remove_item|action|logout|replytocom|s|share|print|download|attachment_id|preview|_wpnonce|sort|order|filter\w*)=/i
const PAGED = /\/page\/\d+\/?$/i
const BLOG = /(?:^|\/)(?:blog|news|articles?|posts?|stories|journal|press|events?|insights|resources)\/[^/]+|\/(?:19|20)\d\d\/\d{1,2}(?:\/|$)/i
const SKIP_SUB = /^(?:mail|webmail|cpanel|whm|webdisk|ftp|admin|portal|login|my|account|cdn|static|assets|img|images|autodiscover|remote|vpn|api)\./i
/** Old sites that route everything through one script: /index.php?page=services */
const ROUTER_KEYS = ['page', 'page_id', 'p', 'id', 'pid', 'pg', 'section', 'view', 'content', 'pageid']

export const toUrl = (value: string, base?: string): URL | undefined => {
  try { const u = new URL(value, base); return u.protocol === 'http:' || u.protocol === 'https:' ? u : undefined } catch { return undefined }
}
const bareHost = (h: string) => h.toLowerCase().replace(/^www\./, '')

/** Address to load: no hash, tracking parameters removed, router parameters kept. */
export function cleanUrl(value: string, base?: string): string | undefined {
  const u = toUrl(value, base)
  if (!u) return undefined
  u.hash = ''; u.username = ''; u.password = ''
  const keep = /\/$|\.(?:php\d?|aspx?|cfm|jsp|cgi|pl|html?)$/i.test(u.pathname)
    ? [...u.searchParams].filter(([k, v]) => ROUTER_KEYS.includes(k.toLowerCase()) && v && !(k.toLowerCase() === 'page' && /^\d+$/.test(v))) : []
  u.search = new URLSearchParams(keep).toString()
  return u.href
}
/** Two addresses with the same key are the same page. */
export function pageKey(value: string): string {
  const u = new URL(cleanUrl(value) ?? value)
  let path = u.pathname.replace(/\/{2,}/g, '/').replace(/\/(?:index|default|home)\.(?:html?|php\d?|aspx?|cfm|jsp)$/i, '/').replace(/\/+$/, '')
  try { path = decodeURIComponent(path) } catch { /* keep as is */ }
  return bareHost(u.host) + path.toLowerCase() + u.search
}
export function sameSite(a: string, b: string): boolean {
  const x = toUrl(a), y = toUrl(b)
  if (!x || !y) return false
  if (bareHost(x.host) === bareHost(y.host)) return true
  const opts = { allowPrivateDomains: true }
  const dx = parseHost(x.hostname, opts), dy = parseHost(y.hostname, opts)
  return !dx.isIp && !!dx.domain && dx.domain === dy.domain && !SKIP_SUB.test(x.hostname) && !SKIP_SUB.test(y.hostname)
}
export function isCrawlable(value: string): boolean {
  const u = toUrl(value)
  return !!u && !BINARY.test(u.pathname) && !SKIP_PATH.test(u.pathname) && !SKIP_QUERY.test(u.search.slice(1)) && !PAGED.test(u.pathname)
}
export const isBlogPost = (value: string) => BLOG.test(new URL(value).pathname)

/** Addresses to try for what the user typed, in order. */
export function startCandidates(source: string): string[] {
  const u = toUrl(source) ?? toUrl(`https://${source}`)
  if (!u) return []
  u.hash = ''
  if (u.port || parseHost(u.hostname).isIp || u.hostname === 'localhost') return [u.href]
  const host = u.hostname
  // "www.shop.example.com" rarely exists, so the www variant is only for bare domains
  const variant = host.startsWith('www.') ? host.slice(4) : parseHost(host).subdomain ? undefined : `www.${host}`
  return [host, variant].filter((h): h is string => !!h).flatMap((h) => ['https:', 'http:'].map((p) => `${p}//${h}${u.pathname}${u.search}`))
}

// ───────────── robots.txt & sitemaps ─────────────
export interface Robots { allowed(url: string): boolean; sitemaps: string[] }
export function parseRobots(text: string): Robots {
  const rules: { allow: boolean; re: RegExp; len: number }[] = []
  const sitemaps: string[] = []
  let agents: string[] = [], inRules = false
  for (const raw of text.split(/\r?\n/).slice(0, 5000)) {
    const m = /^\s*([a-z-]+)\s*:\s*(.*?)\s*$/i.exec(raw.replace(/#.*$/, ''))
    if (!m) continue
    const key = m[1]!.toLowerCase(), value = m[2]!
    if (key === 'sitemap') { sitemaps.push(value); continue }
    if (key === 'user-agent') { if (inRules) { agents = []; inRules = false } agents.push(value.toLowerCase()); continue }
    if (key !== 'allow' && key !== 'disallow') continue
    inRules = true
    if (!value || !agents.includes('*')) continue
    const src = value.replace(/\*{2,}/g, '*').replace(/[.+?^{}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\$$/, '\u0000').replace(/\$/g, '\\$').replace('\u0000', '$')
    rules.push({ allow: key === 'allow', re: new RegExp('^' + src), len: value.length })
  }
  rules.sort((a, b) => b.len - a.len || Number(b.allow) - Number(a.allow))
  return { sitemaps, allowed: (url) => { const u = new URL(url), p = u.pathname + u.search; return rules.find((r) => r.re.test(p))?.allow ?? true } }
}
export function parseSitemap(xml: string): { urls: string[]; sitemaps: string[] } {
  const locs = (s: string) => [...s.matchAll(/<(?:\w+:)?loc>\s*(?:<!\[CDATA\[)?\s*([^<\]]+?)\s*(?:\]\]>)?\s*<\/(?:\w+:)?loc>/gi)].map((m) => m[1]!.replace(/&amp;/g, '&'))
  const found = locs(xml.slice(0, 5_000_000).replace(/<image:[\s\S]*?<\/image:image>/gi, ''))
  return /<(?:\w+:)?sitemapindex/i.test(xml.slice(0, 5000)) ? { urls: [], sitemaps: found } : { urls: found, sitemaps: [] }
}

// ───────────── Crawl queue ─────────────
export interface QueueItem { url: string; label: string; score: number; order: number }
/** Picks what to read next: menu links, then other home page links, then shallow paths. */
export class CrawlQueue {
  private seen = new Set<string>()
  private items: QueueItem[] = []
  private blogs = 0
  private order = 0
  taken = 0
  constructor(private site: string, private max: number, private maxBlog: number, private allowed: (url: string) => boolean) {}
  /** Marks a page as already handled. Returns false when it was known. */
  mark(url: string): boolean { const k = pageKey(url); if (this.seen.has(k)) return false; this.seen.add(k); return true }
  add(href: string, label: string, from: 'nav' | 'home' | 'page' | 'sitemap'): void {
    const url = cleanUrl(href)
    if (!url || !sameSite(url, this.site) || !isCrawlable(url) || !this.allowed(url)) return
    const blog = isBlogPost(url)
    const depth = new URL(url).pathname.split('/').filter(Boolean).length
    const other = bareHost(new URL(url).host) === bareHost(new URL(this.site).host) ? 0 : 20
    const score = { nav: 0, home: 10, page: 15, sitemap: 18 }[from] + depth * 3 + other + (blog ? 25 : 0)
    const known = this.items.find((i) => pageKey(i.url) === pageKey(url))
    if (known) { if (score < known.score) known.score = score; if (!known.label) known.label = label; return }
    if (!this.mark(url)) return
    this.items.push({ url, label, score, order: this.order++ })
  }
  next(): QueueItem | undefined {
    while (this.taken < this.max) {
      this.items.sort((a, b) => a.score - b.score || a.order - b.order)
      const item = this.items.shift()
      if (!item) return undefined
      if (isBlogPost(item.url) && ++this.blogs > this.maxBlog) continue
      this.taken++
      return item
    }
    return undefined
  }
  /** Pages expected in total, for "3 of 9". */
  get total(): number {
    const blogs = this.items.filter((i) => isBlogPost(i.url)).length
    return Math.min(this.max, this.taken + this.items.length - blogs + Math.min(blogs, Math.max(0, this.maxBlog - this.blogs)))
  }
  get left(): string[] { return this.items.map((i) => i.url) }
}

/** Largest useful srcset candidate; very large originals are avoided when a smaller one is plenty. */
export function bestSrcset(srcset: string, maxWidth = 2600): string | undefined {
  const found: { url: string; size: number }[] = []
  let rest = srcset
  while ((rest = rest.replace(/^[\s,]+/, ''))) {
    const url = /^\S+/.exec(rest)![0]
    rest = rest.slice(url.length)
    if (url.endsWith(',')) { found.push({ url: url.replace(/,+$/, ''), size: 1 }); continue }
    const d = /^[^,]*/.exec(rest)![0]
    rest = rest.slice(d.length)
    const m = /([\d.]+)\s*([wx])/.exec(d)
    found.push({ url, size: m ? Number(m[1]) : 1 })
  }
  found.sort((a, b) => b.size - a.size)
  return (found.find((c) => c.size <= maxWidth) ?? found.at(-1))?.url
}

/** Loopback, private and link-local literals. A public page must not make us fetch from the user's network. */
export function isPrivateHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (h === 'localhost' || /\.(?:localhost|local|internal|lan|home|corp)$/.test(h)) return true
  if (h.includes(':')) return /^(?:::1?$|::ffff:|f[cd]|fe[89ab])/.test(h)
  const p = h.split('.').map(Number)
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n))) return !h.includes('.')
  const [a, b] = p as [number, number]
  return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b < 128) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b < 32) || (a === 192 && b === 168)
}

const RESERVED = /^(?:con|prn|aux|nul|com\d|lpt\d)$/i
/** File-system safe on Windows, macOS and Linux. */
export function slug(value: string, fallback = 'file'): string {
  let s = value
  try { s = decodeURIComponent(value) } catch { /* keep as is */ }
  s = s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '')
  return !s ? fallback : RESERVED.test(s) ? `${s}-file` : s
}
/** Returns names that never collide, also on case-insensitive disks. */
export function uniqueNames(): (base: string, ext: string) => string {
  const used = new Set<string>()
  return (base, ext) => { let name = base + ext; for (let i = 2; used.has(name); i++) name = `${base}-${i}${ext}`; used.add(name); return name }
}
