import type { Capture, CapturedPage } from '../../shared/types'
import { toUrl } from './urls'

type Contact = Capture['contact']

// ───────────── Pages that are not the website ─────────────
const WALL = /just a moment|attention required|checking (?:your browser|if the site connection)|verify(?:ing)? (?:that )?you are (?:a )?human|pardon our interruption|access (?:to this page has been )?denied|are you a robot|enable javascript and cookies to continue|request unsuccessful|incapsula|sucuri website firewall|datadome|perimeterx|security check|unusual traffic|bot (?:protection|verification)|ddos protection|press (?:&|and) hold/i
const PARKED = /domain (?:name )?(?:is |may be )?(?:for sale|parked)|buy this domain|parked (?:free|domain)|this domain (?:has expired|is registered)|sedoparking|account (?:has been )?suspended/i
export type PageProblem = 'wall' | 'empty' | 'login' | 'error' | 'parked'
export function pageProblem(p: { status: number; title: string; text: string; images: number; frames?: number; links?: number }): PageProblem | undefined {
  const text = `${p.title}\n${p.text}`
  if (p.text.length < 1500 && WALL.test(text)) return 'wall'
  if (p.status === 401) return 'login'
  if ([403, 429].includes(p.status) && p.text.length < 1500) return 'wall'
  if (p.status >= 400) return 'error'
  if (p.text.length < 1500 && PARKED.test(text)) return 'parked'
  if (p.text.trim().length < 40 && p.images < 2 && !p.frames && (p.links ?? 0) < 3) return 'empty'
  return undefined
}

// ───────────── Platform ─────────────
const PLATFORMS: [string, RegExp][] = [
  ['Wix', /wix\.com|wixstatic|parastorage/i], ['Squarespace', /squarespace/i], ['Shopify', /cdn\.shopify|myshopify|shopifycdn/i],
  ['Webflow', /webflow/i], ['Weebly', /weebly|editmysite/i], ['GoDaddy Website Builder', /wsimg\.com|godaddy website builder|go daddy website builder/i],
  ['Duda', /dudaone|multiscreensite|dudamobile|cdn-website\.com/i], ['Framer', /framerusercontent|framer\.com/i], ['HubSpot', /hs-scripts|hubspotusercontent|\bhubspot\b/i],
  ['WordPress', /wp-content|wp-includes|\bwordpress\b/i], ['Joomla', /joomla|\/media\/jui\//i], ['Drupal', /\bdrupal\b|\/sites\/default\/files/i],
  ['Magento', /mage\/|magento/i], ['BigCommerce', /bigcommerce/i], ['PrestaShop', /prestashop/i], ['Ghost', /content="?ghost|^ghost \d/im], ['Blogger', /blogger\.com|blogspot/i],
  ['Google Sites', /sites\.google\.com|googleusercontent\.com\/sitesv/i], ['Jimdo', /jimdo/i], ['Strikingly', /strikingly/i], ['Site123', /site123/i], ['Yola', /yolasite|\byola\b/i],
  ['Vistaprint', /vistaprint|webs\.com/i], ['Carrd', /carrd\.co/i], ['Microsoft FrontPage', /frontpage/i], ['Adobe Dreamweaver', /MM_(?:swapImage|preloadImages)|InstanceBegin template|dreamweaver/i], ['Adobe Muse', /\bmuse(?:utils|config)|adobe muse/i], ['iWeb', /\biweb\b/i]
]
const BUILDERS: [string, RegExp][] = [['Elementor', /elementor/i], ['Divi', /themes\/divi|et_pb_/i], ['WPBakery', /js_composer/i], ['Beaver Builder', /bb-plugin|fl-builder/i], ['WooCommerce', /woocommerce/i]]
export function detectPlatform(signals: string): string | undefined {
  const name = PLATFORMS.find(([, re]) => re.test(signals))?.[0]
  const extra = name === 'WordPress' ? BUILDERS.find(([, re]) => re.test(signals))?.[0] : undefined
  return extra ? `${name} (${extra})` : name
}

// ───────────── Brand ─────────────
export function mergeColors(lists: { hex: string; weight: number }[][]): { hex: string; weight: number }[] {
  const sum = new Map<string, number>()
  lists.forEach((list, i) => {
    const total = list.reduce((n, c) => n + c.weight, 0) || 1
    for (const c of list) sum.set(c.hex, (sum.get(c.hex) ?? 0) + (c.weight / total) * (i === 0 ? 2 : 1)) // the home page counts double
  })
  const rgb = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16))
  const merged: { hex: string; weight: number }[] = []
  for (const [hex, weight] of [...sum].sort((a, b) => b[1] - a[1])) {
    const near = merged.find((m) => Math.hypot(...rgb(m.hex).map((v, i) => v - rgb(hex)[i]!)) < 14)
    if (near) near.weight += weight
    else merged.push({ hex, weight })
  }
  const total = merged.reduce((n, c) => n + c.weight, 0) || 1
  return merged.map((c) => ({ hex: c.hex, weight: Math.round((c.weight / total) * 1000) / 1000 })).filter((c) => c.weight >= 0.002).sort((a, b) => b.weight - a.weight).slice(0, 12)
}
const GENERIC = /^(?:serif|sans-serif|monospace|cursive|fantasy|system-ui|ui-[\w-]+|inherit|initial|-apple-system|BlinkMacSystemFont)$/i
const ICON_FONT = /icon|awesome|glyph|dashicons|eicons|etmodules|material symbols|swiper/i
export function mergeFonts(lists: { name: string; weight: number }[][]): string[] {
  const sum = new Map<string, number>()
  for (const f of lists.flat()) if (f.name && f.name.length < 60 && !GENERIC.test(f.name) && !ICON_FONT.test(f.name)) sum.set(f.name, (sum.get(f.name) ?? 0) + f.weight)
  return [...sum].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([n]) => n)
}

// ───────────── Contact details ─────────────
const SOCIALS: [string, RegExp][] = [
  ['Facebook', /(?:^|\.)(?:facebook|fb)\.com$/], ['Instagram', /(?:^|\.)instagram\.com$/], ['X', /(?:^|\.)(?:twitter|x)\.com$/], ['LinkedIn', /(?:^|\.)linkedin\.com$/],
  ['YouTube', /(?:^|\.)(?:youtube\.com|youtu\.be)$/], ['TikTok', /(?:^|\.)tiktok\.com$/], ['Pinterest', /(?:^|\.)pinterest\.[a-z.]+$/], ['Yelp', /(?:^|\.)yelp\.[a-z.]+$/],
  ['Google', /^(?:g\.page|maps\.app\.goo\.gl|g\.co)$/], ['Nextdoor', /(?:^|\.)nextdoor\.[a-z.]+$/], ['Tripadvisor', /(?:^|\.)tripadvisor\.[a-z.]+$/], ['WhatsApp', /^(?:wa\.me|api\.whatsapp\.com)$/],
  ['Threads', /(?:^|\.)threads\.(?:net|com)$/], ['Houzz', /(?:^|\.)houzz\.com$/], ['BBB', /(?:^|\.)bbb\.org$/], ['Angi', /(?:^|\.)(?:angi|angieslist)\.com$/], ['Vimeo', /(?:^|\.)vimeo\.com$/],
  ['Spotify', /^open\.spotify\.com$/], ['Apple Music', /^(?:music|itunes)\.apple\.com$/], ['SoundCloud', /(?:^|\.)soundcloud\.com$/], ['Bandcamp', /\.bandcamp\.com$/]
]
export function socialOf(href: string): { platform: string; url: string } | undefined {
  const u = toUrl(href)
  if (!u || u.pathname.length < 2 || /\/(?:sharer?|share-offsite|intent|dialog|shareArticle|pin\/create|plugins|embed|watch|tr)\b/i.test(u.pathname) || /^\/(?:home|login|wix|squarespace|wordpress|privacy|policies)\/?$/i.test(u.pathname)) return undefined
  const platform = SOCIALS.find(([, re]) => re.test(u.hostname.toLowerCase()))?.[0]
  return platform ? { platform, url: u.href } : undefined
}
const EMAIL = /[a-z0-9][a-z0-9._%+-]{0,63}@(?:[a-z0-9-]+\.)+[a-z]{2,24}/gi
const JUNK_EMAIL = /\.(?:png|jpe?g|gif|webp|svg|css|js)$|@(?:\dx|sentry|.*wixpress|(?:your)?domain\.|email\.com|example\.(?:com|org))|^(?:you|your|name|email|user|someone|johndoe)@/i
const PHONE = /(?<![\d/.-])(?:\+\d{1,3}[\s.-]?)?(?:\(0?\d{1,5}\)[\s.-]?)?\d{2,5}(?:[\s.-]\d{2,5}){1,4}(?![\d/-])/g
const US_ADDRESS = /\b\d{1,6}\s+(?:[NSEW]\.?\s+)?[A-Z0-9][\w.' -]{2,50}?(?:,\s*|\s*\n\s*|\s+)(?:(?:Suite|Ste\.?|Unit|Apt\.?|#|Floor)\s*[\w-]+(?:,\s*|\s*\n\s*|\s+))?[A-Z][A-Za-z.' -]{2,30},?\s+(?:[A-Z]{2})\.?\s+\d{5}(?:-\d{4})?\b/g
const UK_ADDRESS = /\b\d{1,5}[a-z]?\s+[A-Z][\w' -]{2,40}(?:[,\n]\s*[A-Z][\w' -]{2,40}){1,4}[,\n\s]\s*[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}\b/g
const digits = (s: string) => s.replace(/\D/g, '')

/** Structured data nodes, with @graph and nesting flattened. */
export function flattenJsonLd(nodes: unknown[], depth = 0): Record<string, unknown>[] {
  if (depth > 5) return []
  return nodes.flatMap((n) => {
    if (Array.isArray(n)) return flattenJsonLd(n, depth + 1)
    if (!n || typeof n !== 'object') return []
    const o = n as Record<string, unknown>
    return [o, ...flattenJsonLd(['@graph', 'location', 'department', 'mainEntity', 'publisher', 'provider', 'contactPoint', 'about'].map((k) => o[k]), depth + 1)]
  })
}
const strings = (v: unknown): string[] => (Array.isArray(v) ? v : [v]).filter((x): x is string => typeof x === 'string' && !!x.trim()).map((s) => s.trim())
const DAY = /\b(?:mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun)(?:day|sday|nesday|rsday|urday)?s?\b/i
const TIME = /\b\d{1,2}(?::\d{2})?\s*(?:[ap]\.?m\b|(?:-|–|to)\s*\d{1,2})|\b\d{1,2}:\d{2}\b|closed|24 hours|appointment|emergency/i

export function findHours(jsonLd: Record<string, unknown>[], text: string): string | undefined {
  // The business's own wording first when it is complete, because it includes notes such as "emergency only"
  const lines = text.split('\n').map((l) => l.trim())
  let best: string[] = []
  for (let i = 0; i < lines.length; i++) {
    const run: string[] = []
    for (let j = i; j < lines.length && run.length < 9; j++) {
      const l = lines[j]!
      if (!l) continue
      if (l.length < 90 && DAY.test(l) && TIME.test(l)) run.push(l.replace(/^- /, '').replace(/\s*\|\s*/g, ' ').replace(/::?\s*/, (m) => m.trim() + ' '))
      else if (l.length < 14 && DAY.test(l) && lines[j + 1] && TIME.test(lines[j + 1]!) && lines[j + 1]!.length < 40) run.push(`${l} ${lines[++j]}`)
      else break
    }
    if (run.length > best.length) best = run
  }
  const spec: string[] = []
  for (const n of jsonLd) {
    spec.push(...strings(n.openingHours))
    for (const s of [n.openingHoursSpecification].flat()) {
      const o = s as Record<string, unknown> | undefined
      if (o && typeof o === 'object' && o.opens && o.closes) spec.push(`${strings(o.dayOfWeek).map((d) => d.replace(/^.*\//, '')).join(', ')} ${o.opens}-${o.closes}`.trim())
    }
  }
  if (best.length >= 2 || (best.length && !spec.length)) return best.join('\n')
  return spec.length ? [...new Set(spec)].join('\n') : undefined
}

export function findContact(pages: Pick<CapturedPage, 'text' | 'links' | 'jsonLd'>[], addressBlocks: string[] = []): Contact {
  const nodes = flattenJsonLd(pages.flatMap((p) => p.jsonLd))
  const text = pages.map((p) => p.text).join('\n\n')
  const links = pages.flatMap((p) => p.links)
  const emails = new Map<string, string>(), phones = new Map<string, string>(), addresses = new Map<string, string>(), socials = new Map<string, { platform: string; url: string }>()
  const addEmail = (e: string) => { const v = e.replace(/^mailto:/i, '').split('?')[0]!.trim().replace(/[.,]+$/, ''); if (/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(v) && !JUNK_EMAIL.test(v) && !emails.has(v.toLowerCase())) emails.set(v.toLowerCase(), v) }
  const addPhone = (p: string) => {
    const v = p.trim(), d = digits(v)
    if (d.length < 7 || d.length > 15) return
    const key = d.slice(-10), pretty = /[\s().-]/.test(v)
    const old = phones.get(key)
    // The way the business writes its own number is better than a bare tel: link
    if (old === undefined || (pretty && (!/[\s().-]/.test(old) || (/^\+1-/.test(old) && v.startsWith('('))))) phones.set(key, v)
  }
  const addAddress = (a: string) => {
    const v = a.replace(/\s*\n\s*/g, ', ').replace(/\s+/g, ' ').replace(/,\s*,/g, ',').trim()
    const key = v.toLowerCase().replace(/[^a-z0-9]/g, '')
    if (v.length < 10 || v.length > 200 || !/\d/.test(v)) return
    if ([...addresses.keys()].some((k) => k.includes(key) || key.includes(k) || k.slice(0, 14) === key.slice(0, 14))) return
    addresses.set(key, v)
  }
  for (const n of nodes) {
    strings(n.email).forEach(addEmail)
    strings(n.telephone).forEach(addPhone)
    for (const a of [n.address].flat()) {
      if (typeof a === 'string') addAddress(a)
      else if (a && typeof a === 'object') {
        const o = a as Record<string, unknown>, s = (k: string) => strings(o[k])[0] ?? ''
        if (s('streetAddress')) addAddress([s('streetAddress'), s('addressLocality'), [s('addressRegion'), s('postalCode')].filter(Boolean).join(' ')].filter(Boolean).join(', '))
      }
    }
  }
  for (const l of links) {
    if (/^mailto:/i.test(l.href)) { let h = l.href; try { h = decodeURIComponent(h) } catch { /* keep as is */ } addEmail(h) }
    else if (/^(?:tel|callto):/i.test(l.href)) addPhone(digits(l.text).length >= 7 && digits(l.text).length <= 15 ? l.text.replace(/^[^\d+(]+|[^\d)]+$/g, '') : decodeURIComponent(l.href.replace(/^\w+:(?:\/\/)?/, '').replace(/%(?![\da-f]{2})/gi, '')))
  }
  const social = (url: string) => { const s = socialOf(url); if (s) { const k = s.url.toLowerCase().replace(/^https?:\/\/(?:www\.|m\.)?/, '').replace(/[/?#]+$/, ''); if (!socials.has(k)) socials.set(k, s) } }
  nodes.flatMap((n) => strings(n.sameAs)).forEach(social)
  links.forEach((l) => social(l.href))
  for (const m of text.matchAll(EMAIL)) addEmail(m[0])
  for (const line of text.split('\n')) for (const m of line.matchAll(PHONE)) {
    const d = digits(m[0]), before = line.slice(Math.max(0, m.index - 25), m.index)
    const looksUs = /^(?:\+?1[\s.-]?)?(?:\(\d{3}\)\s?|\d{3}[\s.-])\d{3}[\s.-]\d{4}$/.test(m[0].trim())
    const told = /(?:tel|phone|call|mobile|cell|office|ph|t|m)\.?\s*[:#]?\s*$/i.test(before)
    if (/\bfax|\bf[:.]\s*$|\blicen[cs]e|\b(?:vat|abn|reg)\b/i.test(before)) continue
    if (looksUs || ((told || /^\+|^\(?0/.test(m[0].trim())) && d.length >= 9 && d.length <= 14)) addPhone(m[0])
  }
  addressBlocks.filter((a) => /\d/.test(a) && /[A-Z]{2}\.?\s+\d{5}|[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}|\b\d{4,6}\b/.test(a) && !/@/.test(a)).forEach(addAddress)
  const flat = text.replace(/^[-#]+ /gm, '').replace(/ \| /g, '\n')
  for (const re of [US_ADDRESS, UK_ADDRESS]) for (const m of flat.matchAll(re)) addAddress(m[0])
  const hours = findHours(nodes, text)
  return { emails: [...emails.values()].slice(0, 8), phones: [...phones.values()].slice(0, 6), addresses: [...addresses.values()].slice(0, 8), socials: [...socials.values()].slice(0, 12), ...(hours ? { hours } : {}) }
}

/** Menus and footers repeat on every page. Keeps them on the first page only, so models do not read them 25 times. */
export function dropRepeatedLines(texts: string[]): string[] {
  if (texts.length < 3) return texts
  const count = new Map<string, number>()
  for (const t of texts) for (const l of new Set(t.split('\n').map((s) => s.trim()))) if (l) count.set(l, (count.get(l) ?? 0) + 1)
  const first = new Set(texts[0]!.split('\n').map((s) => s.trim()))
  const common = (l: string) => first.has(l) && (count.get(l) ?? 0) >= Math.max(3, Math.ceil(texts.length * 0.6))
  return texts.map((t, i) => i === 0 ? t : t.split('\n').filter((l) => !common(l.trim())).join('\n').replace(/\n{3,}/g, '\n\n').trim())
}
