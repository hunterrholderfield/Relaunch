import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import type { BrowserPage, CaptureSite, JobContext, PageBrowser } from '../contracts'
import type { Capture, CapturedAsset, CapturedPage } from '../../shared/types'
import { detectPlatform, dropRepeatedLines, findContact, flattenJsonLd, mergeColors, mergeFonts, pageProblem, type PageProblem } from './detect'
import { fetchLimited, sanitizeSvg, sniff, TooLarge } from './files'
import { CERT_PREFIX, EXTRACT_SCRIPT, MOBILE_CHECK_SCRIPT, type RawPage } from './page-scripts'
import { bestSrcset, cleanUrl, CrawlQueue, isBlogPost, isCrawlable, isPrivateHost, pageKey, parseRobots, parseSitemap, sameSite, slug, startCandidates, toUrl, uniqueNames, type Robots } from './urls'

const MAX_PAGES = 25, MAX_POSTS = 5, MAX_SCREENS = 8, MAX_FULL = 4, PARALLEL = 3
const MAX_IMAGES = 80, MAX_IMAGE_BYTES = 8 << 20, MAX_DOCS = 10, MAX_DOC_BYTES = 10 << 20, MAX_LINK_CHECKS = 40
const DESKTOP = { width: 1440, height: 900 }, MOBILE = { width: 390, height: 844, mobile: true }
const str = (v: unknown, max: number) => (typeof v === 'string' ? v : '').slice(0, max)
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v) : 0)
const list = <T>(v: unknown, max: number, f: (x: Record<string, unknown>) => T): T[] => (Array.isArray(v) ? v : []).slice(0, max).map((x) => f(x && typeof x === 'object' ? x : {}))
const strs = (v: unknown, n: number, max: number) => (Array.isArray(v) ? v : []).slice(0, n).map((x) => str(x, max)).filter(Boolean)

/** The script runs inside an untrusted page, so its answer is rebuilt field by field. */
function normalise(v: unknown): RawPage {
  const r = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>
  const logo = r.logo as Record<string, unknown> | null
  return {
    title: str(r.title, 300), description: str(r.description, 1000), lang: str(r.lang, 20), text: str(r.text, 30_000), ogImage: str(r.ogImage, 2000), signals: str(r.signals, 60_000),
    headings: list(r.headings, 120, (h) => ({ level: Math.min(6, num(h.level) || 2), text: str(h.text, 300) })),
    links: list(r.links, 400, (l) => ({ href: str(l.href, 2000), text: str(l.text, 200), nav: l.nav === true })).filter((l) => l.href),
    images: list(r.images, 260, (i) => ({ src: str(i.src, 4000), srcset: strs(i.srcset, 5, 20_000), alt: str(i.alt, 300), width: num(i.width), height: num(i.height), background: i.background === true })).filter((i) => i.src),
    forms: list(r.forms, 10, (f) => ({ action: str(f.action, 2000), method: str(f.method, 10), fields: list(f.fields, 40, (x) => ({ name: str(x.name, 100), type: str(x.type, 30), label: str(x.label, 200), required: x.required === true })) })),
    embeds: strs(r.embeds, 30, 2000), frames: strs(r.frames, 10, 2000), jsonLd: strs(r.jsonLd, 20, 100_000), addresses: strs(r.addresses, 10, 250),
    colors: list(r.colors, 40, (c) => ({ hex: str(c.hex, 7), weight: Number(c.weight) || 0 })).filter((c) => /^#[0-9a-f]{6}$/.test(c.hex)),
    fonts: list(r.fonts, 12, (f) => ({ name: str(f.name, 60), weight: Number(f.weight) || 0 })),
    logo: logo && typeof logo === 'object' ? { src: str(logo.src, 200_000), srcset: strs(logo.srcset, 5, 20_000), svg: str(logo.svg, 300_000), alt: str(logo.alt, 300) } : null,
    icons: list(r.icons, 12, (i) => ({ href: str(i.href, 200_000), size: num(i.size) })).filter((i) => i.href)
  }
}
const parseLd = (blocks: string[]): unknown[] => {
  let room = 60_000
  return blocks.flatMap((b) => { try { const v: unknown = JSON.parse(b.replace(/[\u0000-\u001f]+/g, ' ')); room -= b.length; return room > 0 ? [v] : [] } catch { return [] } })
}

async function pool<T>(items: T[], size: number, work: (item: T) => Promise<void>): Promise<void> {
  const queue = [...items]
  await Promise.all(Array.from({ length: size }, async () => { for (let i = queue.shift(); i !== undefined; i = queue.shift()) await work(i) }))
}
const sleep = (ms: number, signal: AbortSignal) => new Promise<void>((ok, bad) => {
  const stop = () => { clearTimeout(t); bad(signal.reason) }
  const t = setTimeout(() => { signal.removeEventListener('abort', stop); ok() }, ms)
  signal.addEventListener('abort', stop, { once: true })
})
const certError = (p: BrowserPage) => p.stats.consoleErrors.find((e) => e.startsWith(CERT_PREFIX))?.slice(CERT_PREFIX.length)

interface Loaded { page: BrowserPage; raw: RawPage; problem?: PageProblem }
async function load(browser: PageBrowser, url: string, signal: AbortSignal, timeoutMs: number): Promise<Loaded> {
  const page = await browser.open(url, { ...DESKTOP, timeoutMs, signal })
  try {
    const raw = normalise(await page.evaluate(EXTRACT_SCRIPT))
    return { page, raw, problem: pageProblem({ status: page.status, title: raw.title, text: raw.text, images: raw.images.length, frames: raw.frames.length, links: raw.links.length }) }
  } catch (e) { await page.close(); throw e }
}

function unreachable(host: string, errors: string[]): Error {
  const all = errors.join(' ')
  if (/NAME_NOT_RESOLVED|ENOTFOUND|DNS/i.test(all) && !/TIMED_OUT|timed out|REFUSED/i.test(all)) return new Error(`No website was found at ${host}. Check the spelling of the address and try again.`)
  if (/INTERNET_DISCONNECTED|NETWORK_CHANGED/i.test(all)) return new Error('This computer is offline. Connect to the internet and try again.')
  if (/TIMED_OUT|timed out|too long/i.test(all)) return new Error(`${host} took too long to answer. The website may be down. Open it in your own browser to check, then try again.`)
  if (/REFUSED|RESET|EMPTY_RESPONSE|CLOSED/i.test(all)) return new Error(`${host} did not accept the connection. The website may be down or blocking visitors. Open it in your own browser to check, then try again.`)
  return new Error(`${host} could not be opened. Open it in your own browser to check that it works, then try again.`)
}
function problemError(host: string, problem: PageProblem, status: number): Error {
  switch (problem) {
    case 'wall': return new Error(`${host} showed a security check instead of the website, so there was nothing to read. Wait a few minutes and try again, or ask the business to allow your visit or switch the check off for a moment.`)
    case 'login': return new Error(`${host} asks for a password before it shows anything. Try the address of a public page.`)
    case 'empty': return new Error(`${host} opened, but the page was blank. Open it in your own browser. If it looks fine there, try again, or enter the address of a specific page.`)
    case 'parked': return new Error(`${host} shows a placeholder for an unused, expired or suspended domain, not a business website. Check the address.`)
    default: return new Error(status === 404 ? `${host} answered, but this page does not exist (error 404). Check the address, or enter just the home page.` : `${host} answered with an error (${status}). The website may be having problems. Try again later.`)
  }
}

/** Finds a working address: https, then http, then the www variant. */
async function openStart(ctx: JobContext, browser: PageBrowser, warnings: string[]): Promise<Loaded & { cert?: string }> {
  const candidates = startCandidates(ctx.project.sourceUrl)
  const host = toUrl(ctx.project.sourceUrl)?.host ?? ctx.project.sourceUrl
  if (!candidates.length) throw new Error(`"${ctx.project.sourceUrl}" is not a website address. It should look like example.com.`)
  const errors: string[] = []
  let bad: { problem: PageProblem; status: number } | undefined
  let insecure: (Loaded & { cert: string }) | undefined
  try {
    for (const [i, url] of candidates.entries()) {
      ctx.signal.throwIfAborted()
      try {
        let got = await load(browser, url, ctx.signal, i === 0 ? 40_000 : 20_000)
        if (got.problem === 'wall' || got.problem === 'empty') {
          // Some checks and slow pages finish by themselves after a few seconds
          ctx.log('info', got.problem === 'wall' ? 'The website is checking the visitor. Waiting a moment.' : 'The page is still empty. Waiting a moment.')
          try { await sleep(5000, ctx.signal) } finally { await got.page.close() }
          got = await load(browser, url, ctx.signal, 40_000)
        }
        if (got.problem) {
          await got.page.close()
          bad ??= { problem: got.problem, status: got.page.status }
          if (got.problem !== 'error') break
          continue
        }
        const cert = certError(got.page)
        // A wrong certificate often means https shows another site on the same server, so prefer a working http address
        if (cert) { if (insecure) await got.page.close(); else insecure = { ...got, cert }; continue }
        await insecure?.page.close()
        const result = insecure ? { ...got, cert: insecure.cert } : got
        insecure = undefined
        return result
      } catch (e) {
        ctx.signal.throwIfAborted()
        errors.push(e instanceof Error ? e.message : String(e))
        if (insecure) break
      }
    }
    if (insecure) { const r = insecure; insecure = undefined; return r }
  } finally { await insecure?.page.close() }
  if (bad) throw problemError(host, bad.problem, bad.status)
  warnings.push(...errors)
  throw unreachable(host, errors)
}

async function readSiteFiles(start: string, signal: AbortSignal, badCertHost?: string): Promise<{ robots: Robots; urls: string[] }> {
  const origin = new URL(start).origin
  const text = async (url: string) => {
    try {
      const r = await fetchLimited(url, { site: start, maxBytes: 5 << 20, timeoutMs: 10_000, signal, badCertHost })
      if (r.status !== 200) return ''
      const body = r.body[0] === 0x1f && r.body[1] === 0x8b ? gunzipSync(r.body, { maxOutputLength: 20 << 20 }) : r.body
      return body.toString('utf8')
    } catch { signal.throwIfAborted(); return '' }
  }
  const robotsText = await text(origin + '/robots.txt')
  const robots = parseRobots(/^\s*</.test(robotsText) ? '' : robotsText)
  const maps = [...new Set([...robots.sitemaps, origin + '/sitemap.xml'])].filter((u) => sameSite(u, start)).slice(0, 4)
  const urls: string[] = []
  for (let i = 0; i < maps.length && i < 8; i++) {
    const found = parseSitemap(await text(maps[i]!))
    urls.push(...found.urls)
    maps.push(...found.sitemaps.filter((u) => sameSite(u, start) && !maps.includes(u) && !/post_?tag|categor|author|product_/i.test(u)))
  }
  return { robots, urls: urls.slice(0, 2000) }
}

export const captureSite: CaptureSite = async (ctx, browser) => {
  const { signal, dir } = ctx
  const warnings: string[] = []
  await rm(join(dir, 'capture'), { recursive: true, force: true })
  await mkdir(join(dir, 'capture/screens'), { recursive: true })
  await mkdir(join(dir, 'capture/assets'), { recursive: true })

  ctx.log('info', `Opening ${toUrl(ctx.project.sourceUrl)?.host ?? ctx.project.sourceUrl}`)
  const home = await openStart(ctx, browser, warnings)
  const start = home.page.finalUrl
  const badCertHost = certError(home.page) ? new URL(start).hostname : undefined
  const label = (p: { title: string }, hint: string) => (hint || p.title.split(/\s[|–—-]\s/)[0] || 'next').slice(0, 40)

  interface Entry { url: string; raw: RawPage; page: CapturedPage; order: number }
  const entries: Entry[] = []
  const deadLinks = new Set<string>()
  const screenName = uniqueNames()
  let screens = 0, fulls = 0, mobileFriendly = false, homeStats: BrowserPage['stats'] | undefined
  if (home.cert) {
    const why = /DATE/i.test(home.cert) ? 'has expired' : /COMMON_NAME|NAME_INVALID/i.test(home.cert) ? 'belongs to a different address' : 'is not trusted'
    warnings.push(`The website's security certificate ${why}. Visitors see a full-page warning before they can open it.`)
    ctx.log('warn', `The website's security certificate ${why}. Reading it anyway.`)
  }

  const save = async (name: string, data: Buffer) => { await writeFile(join(dir, 'capture/screens', name), data); return `capture/screens/${name}` }
  /** Turns an open page into a CapturedPage with screenshots, then closes it. */
  const record = async (got: Loaded, order: number) => {
    const { page, raw } = got
    const u = new URL(page.finalUrl)
    const out: CapturedPage = {
      url: page.finalUrl, path: u.pathname + u.search, title: raw.title, description: raw.description, ...(raw.lang ? { lang: raw.lang } : {}), status: page.status,
      headings: raw.headings, text: raw.text, links: raw.links.map((l) => ({ href: l.href, text: l.text, internal: sameSite(l.href, start) })),
      images: [], forms: raw.forms, embeds: raw.embeds, jsonLd: parseLd(raw.jsonLd)
    }
    entries.push({ url: page.finalUrl, raw, page: out, order })
    const shoot = screens < MAX_SCREENS && ++screens > 0
    const full = shoot && fulls < MAX_FULL && ++fulls > 0
    const base = order === 0 ? 'home' : slug(u.pathname.replace(/\.\w{2,5}$/, '') + u.search, 'page')
    const name = shoot ? screenName(base, '') : ''
    try {
      if (shoot) out.screenshotDesktop = await save(`${name}-desktop.jpg`, await page.screenshot())
      if (full) out.screenshotFull = await save(`${name}-full.jpg`, await page.screenshot({ fullPage: true }))
    } catch { signal.throwIfAborted(); warnings.push(`Could not take a picture of ${out.path}.`) } finally { await page.close() }
    if (!shoot) return
    try {
      const phone = await browser.open(page.finalUrl, { ...MOBILE, timeoutMs: 30_000, signal })
      try {
        out.screenshotMobile = await save(`${name}-mobile.jpg`, await phone.screenshot())
        if (order === 0) { const m = await phone.evaluate<{ viewport?: boolean; overflow?: boolean }>(MOBILE_CHECK_SCRIPT); mobileFriendly = m?.viewport === true && m.overflow === false }
      } finally { await phone.close() }
    } catch { signal.throwIfAborted(); warnings.push(`Could not open ${out.path} at phone size.`) }
  }

  // ── Home page, then everything it leads to ──
  let site: { robots: Robots; urls: string[] }
  try { site = await readSiteFiles(start, signal, badCertHost) } catch (e) { await home.page.close(); throw e }
  const queue = new CrawlQueue(start, MAX_PAGES, MAX_POSTS, site.robots.allowed)
  queue.mark(ctx.project.sourceUrl); queue.mark(start); queue.taken = 1
  const addLinks = (raw: RawPage, isHome: boolean) => {
    raw.frames.forEach((f) => queue.add(f, '', 'nav'))
    raw.links.forEach((l) => queue.add(l.href, l.text, isHome ? (l.nav ? 'nav' : 'home') : 'page'))
  }
  addLinks(home.raw, true)
  site.urls.forEach((u) => queue.add(u, '', 'sitemap'))
  ctx.log('info', `Reading ${label(home.raw, 'Home')} page (1 of ${queue.total})`)
  homeStats = home.page.stats
  await record(home, 0)

  let next = 1, failures = 0, walls = 0
  let active = 0
  const worker = async () => {
    for (;;) {
      signal.throwIfAborted()
      if (walls >= 3) return
      const item = queue.next()
      // Another worker may still be about to find links
      if (!item) { if (!active) return; await sleep(150, signal); continue }
      active++
      const order = next++
      try {
        ctx.log('info', `Reading ${label({ title: '' }, item.label || new URL(item.url).pathname.split('/').filter(Boolean).at(-1)?.replace(/\.\w+$/, '').replace(/[-_]+/g, ' ') || 'next')} page (${queue.taken} of ${queue.total})`)
        const got = await load(browser, item.url, signal, 30_000)
        const redirected = pageKey(got.page.finalUrl) !== pageKey(item.url)
        const skip = got.problem || !sameSite(got.page.finalUrl, start) || (redirected && (!queue.mark(got.page.finalUrl) || !isCrawlable(got.page.finalUrl)))
        if (skip) {
          await got.page.close()
          queue.taken--
          if (got.problem === 'error') deadLinks.add(item.url)
          else if (got.problem === 'wall' || got.problem === 'login') { if (got.problem === 'wall') walls++; warnings.push(`${new URL(item.url).pathname} was blocked for automated visits, so it was not read.`) }
          continue
        }
        addLinks(got.raw, false)
        await record(got, order)
      } catch (e) {
        signal.throwIfAborted()
        failures++
        warnings.push(`Could not read ${new URL(item.url).pathname}: ${/tim(?:ed|e) ?out|too long/i.test(String(e)) ? 'it took too long to load' : 'it did not open'}.`)
      } finally { active-- }
    }
  }
  // Every worker finishes before an error leaves, so no page keeps writing files after a stop
  const done = await Promise.allSettled(Array.from({ length: PARALLEL }, worker))
  const failed = done.find((d) => d.status === 'rejected')
  signal.throwIfAborted()
  if (failed) throw (failed as PromiseRejectedResult).reason
  if (walls >= 3) warnings.push('The website started blocking automated visits partway through, so some pages are missing.')
  if (failures) ctx.log('warn', `${failures} ${failures === 1 ? 'page' : 'pages'} could not be read`)
  const skippedPages = queue.left.filter((u) => !isBlogPost(u)).length
  if (skippedPages && queue.taken >= MAX_PAGES) warnings.push(`The website has more pages than were read. The ${MAX_PAGES} most prominent pages were used and at least ${skippedPages} others were left out.`)
  entries.sort((a, b) => a.order - b.order)
  if (entries[0]!.raw.frames.length) warnings.push('The website is built with frames, an outdated technique that search engines and phones handle badly.')

  // ── Files ──
  const jsonLd = flattenJsonLd(entries.flatMap((e) => e.page.jsonLd))
  const { assets, bySrc, logo } = await downloadFiles(ctx, start, entries.map((e) => e.raw), jsonLd, warnings, badCertHost)
  for (const e of entries) e.page.images = e.raw.images.filter((i) => !i.src.startsWith('data:') && !(i.width === 1 && i.height === 1)).map((i) => {
    const asset = bySrc.get(i.src)
    return { src: i.src, alt: i.alt, ...(asset ? { asset } : {}), ...(i.width && i.height ? { width: i.width, height: i.height } : {}) }
  })

  // ── Links ──
  const brokenLinks = await checkLinks(ctx, start, entries.map((e) => e.page), deadLinks, site.robots, badCertHost)
  if (brokenLinks.length) ctx.log('warn', `Found ${brokenLinks.length} broken ${brokenLinks.length === 1 ? 'link' : 'links'}`)

  const contact = findContact(entries.map((e) => e.page), entries.flatMap((e) => e.raw.addresses))
  const texts = dropRepeatedLines(entries.map((e) => e.page.text))
  entries.forEach((e, i) => { const t = texts[i]!; e.page.text = t.length > 20_000 ? t.slice(0, 20_000).replace(/\s+\S*$/, '') + '\n\n[…]' : t })
  const platform = detectPlatform(entries[0]!.raw.signals)
  const capture: Capture = {
    url: start, capturedAt: new Date().toISOString(), title: home.raw.title, pages: entries.map((e) => e.page), assets,
    brand: { colors: mergeColors(entries.map((e) => e.raw.colors)), fonts: mergeFonts(entries.map((e) => e.raw.fonts)), ...(logo ? { logo } : {}) },
    contact, ...(platform ? { platform } : {}),
    metrics: { homeLoadMs: homeStats.loadMs, homeBytes: homeStats.bytes, homeRequests: homeStats.requests, https: start.startsWith('https:') && !home.cert, mobileFriendly, brokenLinks },
    warnings: [...new Set(warnings)]
  }
  ctx.log('success', `Read ${capture.pages.length} ${capture.pages.length === 1 ? 'page' : 'pages'} and saved ${assets.length} ${assets.length === 1 ? 'file' : 'files'}`)
  return capture
}

const TRACKER = /(?:^|\.)(?:google-analytics|googletagmanager|doubleclick|googleadservices|googlesyndication|scorecardresearch|quantserve|hotjar|bat\.bing|pixel\.wp|stats\.wp|adsrvr|clarity\.ms)\.?|facebook\.com$|(?:^|\.)(?:linkedin|twitter)\.com$|(?:^|\.)(?:maps|khms\d?|mt\d?)\.(?:googleapis|gstatic|google)\.com$/i

async function downloadFiles(ctx: JobContext, start: string, pages: RawPage[], jsonLd: Record<string, unknown>[], warnings: string[], badCertHost?: string): Promise<{ assets: CapturedAsset[]; bySrc: Map<string, string>; logo?: string }> {
  const { signal, dir } = ctx
  const assets: CapturedAsset[] = [], bySrc = new Map<string, string>(), byHash = new Map<string, string>()
  const name = uniqueNames()
  let tooLarge = 0, failed = 0
  const store = async (body: Buffer, o: { kind: CapturedAsset['kind']; url: string; alt?: string; base?: string; keepTiny?: boolean }): Promise<string | undefined> => {
    const info = sniff(body)
    if (!info || (info.ext === '.pdf') !== (o.kind === 'document') || (info.ext === '.ico' && o.kind !== 'icon')) return undefined
    let { width, height } = info
    if (info.ext === '.svg') {
      const safe = sanitizeSvg(body.toString('utf8'))
      if (!safe) return undefined
      body = Buffer.from(safe.svg); width = safe.width; height = safe.height
    }
    if (!o.keepTiny && width && height && (Math.min(width, height) <= 2 || Math.max(width, height) < 16)) return undefined
    const hash = `${body.length}:${body.toString('base64', 0, 3000)}:${body.toString('base64', Math.max(0, body.length - 3000))}`
    const known = byHash.get(hash)
    if (known) return known
    const urlName = o.url.startsWith('data:') ? '' : new URL(o.url).pathname.split('/').pop()!.replace(/\.[a-z0-9]{2,5}$/i, '')
    const path = `capture/assets/${name(o.base ?? slug(/[a-z]{3}/i.test(urlName) ? urlName : o.alt || urlName, o.kind), info.ext)}`
    byHash.set(hash, path)
    await writeFile(join(dir, path), body)
    assets.push({ path, sourceUrl: o.url.slice(0, 2000), kind: o.kind, ...(width && height ? { width, height } : {}), bytes: body.length, ...(o.alt ? { alt: o.alt } : {}) })
    return path
  }
  const get = async (urls: string[], o: { kind: CapturedAsset['kind']; max: number; alt?: string; base?: string; keepTiny?: boolean }): Promise<string | undefined> => {
    for (const url of urls) {
      signal.throwIfAborted()
      try {
        let body: Buffer, final = url
        if (url.startsWith('data:')) { const m = /^data:[^,]*?(;base64)?,(.*)$/is.exec(url); if (!m) continue; body = m[1] ? Buffer.from(m[2]!, 'base64') : Buffer.from(decodeURIComponent(m[2]!)) }
        else {
          const r = await fetchLimited(url, { site: start, maxBytes: o.max, signal, badCertHost, accept: o.kind === 'document' ? '*/*' : 'image/avif,image/webp,image/svg+xml,image/*,*/*;q=0.8' })
          if (r.status !== 200) throw new Error(String(r.status))
          body = r.body; final = url
        }
        const path = await store(body, { ...o, url: final })
        if (path) return path
        return undefined
      } catch (e) { signal.throwIfAborted(); if (url === urls.at(-1)) { if (e instanceof TooLarge) tooLarge++; else failed++ } }
    }
    return undefined
  }
  const candidates = (i: { src: string; srcset: string[] }, base: string) => {
    const best = i.srcset.map((s) => bestSrcset(s)).filter(Boolean).map((u) => { try { return new URL(u!, base).href } catch { return '' } }).filter((u) => /^https?:/.test(u))
    return [...new Set([...best.slice(-1), i.src])]
  }

  // Logo first, so it gets a good name and is never dropped by the limit
  ctx.log('info', 'Saving the logo, photos and documents')
  let logo: string | undefined
  const found = pages.map((p) => p.logo).find((l) => l)
  if (found?.svg) logo = await store(Buffer.from(found.svg), { kind: 'logo', url: start, alt: found.alt, base: 'logo' })
  else if (found?.src) { logo = await get(candidates(found, start), { kind: 'logo', max: MAX_IMAGE_BYTES, alt: found.alt, base: 'logo' }); if (logo) bySrc.set(found.src, logo) }
  if (!logo) {
    const ld = jsonLd.map((n) => (typeof n.logo === 'string' ? n.logo : (n.logo as { url?: unknown } | undefined)?.url)).find((u): u is string => typeof u === 'string' && !!toUrl(u, start))
    if (ld) logo = await get([toUrl(ld, start)!.href], { kind: 'logo', max: MAX_IMAGE_BYTES, base: 'logo' })
  }
  const icons = [...new Set([...pages[0]!.icons].sort((a, b) => b.size - a.size).map((i) => i.href)), new URL('/favicon.ico', start).href].filter((u) => /^(?:https?|data):/.test(u))
  const failedBefore = failed
  await get(icons.slice(0, 4), { kind: 'icon', max: 1 << 20, base: 'favicon', keepTiny: true })
  failed = failedBefore

  const jobs = new Map<string, { urls: string[]; alt: string }>()
  for (const p of pages) {
    if (p.ogImage) p.images.push({ src: p.ogImage, srcset: [], alt: '', width: 0, height: 0, background: false })
    for (const i of p.images) {
      const u = toUrl(i.src)
      if (!u || TRACKER.test(u.hostname) || bySrc.has(i.src) || (i.width && i.height && Math.min(i.width, i.height) <= 2)) continue
      const known = jobs.get(i.src)
      if (known) known.alt ||= i.alt
      else jobs.set(i.src, { urls: candidates(i, start), alt: i.alt })
    }
    if (p.ogImage) p.images.pop()
  }
  const wanted = [...jobs]
  if (wanted.length > MAX_IMAGES) warnings.push(`The website uses ${wanted.length} images. The first ${MAX_IMAGES} were saved.`)
  await pool(wanted.slice(0, MAX_IMAGES), 5, async ([src, j]) => { const path = await get(j.urls, { kind: 'image', max: MAX_IMAGE_BYTES, alt: j.alt }); if (path) bySrc.set(src, path) })

  const docs = new Map<string, string>()
  for (const l of pages.flatMap((p) => p.links)) { const u = toUrl(l.href); if (u && /\.pdf$/i.test(u.pathname)) { u.hash = ''; if (!docs.has(u.href)) docs.set(u.href, l.text) } }
  if (docs.size > MAX_DOCS) warnings.push(`The website links to ${docs.size} PDF files. The first ${MAX_DOCS} were saved.`)
  await pool([...docs].slice(0, MAX_DOCS), 3, async ([url, text]) => { await get([url], { kind: 'document', max: MAX_DOC_BYTES, alt: text }) })
  if (tooLarge) warnings.push(`${tooLarge} ${tooLarge === 1 ? 'file was' : 'files were'} too large to save.`)
  if (failed) warnings.push(`${failed} ${failed === 1 ? 'image or document' : 'images or documents'} could not be downloaded.`)
  assets.sort((a, b) => a.path.localeCompare(b.path))
  return { assets, bySrc, ...(logo ? { logo } : {}) }
}

/** Checks internal links that were not opened during the crawl. */
async function checkLinks(ctx: JobContext, start: string, pages: CapturedPage[], dead: Set<string>, robots: Robots, badCertHost?: string): Promise<string[]> {
  const read = new Set(pages.map((p) => pageKey(p.url)))
  const deadKeys = new Set([...dead].map(pageKey))
  const broken = new Set(dead), todo = new Map<string, string>()
  for (const l of pages.flatMap((p) => p.links)) {
    const u = toUrl(l.href)
    if (!u || !l.internal || (u.host !== new URL(start).host && isPrivateHost(u.hostname))) continue
    const key = pageKey(l.href)
    const isFile = /\.(?:pdf|docx?|xlsx?|jpe?g|png|zip)$/i.test(u.pathname)
    if (!read.has(key) && !deadKeys.has(key) && !todo.has(key) && (isCrawlable(l.href) || isFile) && robots.allowed(l.href)) todo.set(key, isFile ? l.href : cleanUrl(l.href)!)
  }
  await pool([...todo.values()].slice(0, MAX_LINK_CHECKS), 6, async (url) => {
    try {
      const o = { site: start, maxBytes: 1 << 20, timeoutMs: 10_000, signal: ctx.signal, badCertHost }
      let status = (await fetchLimited(url, { ...o, method: 'HEAD' })).status
      if (status >= 400) status = await fetchLimited(url, o).then((r) => r.status, (e) => { if (e instanceof TooLarge) return 200; throw e })
      if (status === 404 || status === 410 || (status >= 500 && status !== 503)) broken.add(url)
    } catch { ctx.signal.throwIfAborted() /* a timeout is not proof of a broken link */ }
  })
  return [...broken].slice(0, 100)
}
