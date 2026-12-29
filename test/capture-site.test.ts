import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { captureSite } from '../src/main/capture'
import type { JobContext, PageBrowser } from '../src/main/contracts'
import type { Project } from '../src/shared/types'
import { chromeBrowser } from './helpers/chrome-browser'
import { OLD_SITE, serve } from './helpers/serve'

const hasChrome = existsSync(process.env.CHROME_PATH ?? '/usr/bin/google-chrome')
describe.skipIf(!hasChrome)('captureSite in a real browser', () => {
  let browser: PageBrowser, dir: string
  const cleanup: (() => Promise<unknown>)[] = []
  beforeAll(async () => { browser = await chromeBrowser(); dir = await mkdtemp(join(tmpdir(), 'curbpeal-capture-')) }, 60_000)
  afterAll(async () => { await browser?.dispose(); await Promise.all(cleanup.map((f) => f())); await rm(dir, { recursive: true, force: true }) })
  const context = (url: string, signal = new AbortController().signal) => {
    const log: string[] = []
    const ctx = { project: { sourceUrl: url } as Project, dir, signal, log: (_l: string, m: string) => { log.push(m) }, stream() {}, addUsage() {}, siteChanged() {} } as JobContext
    return { ctx, log }
  }

  it('reads the whole old site', async () => {
    const site = await serve(OLD_SITE); cleanup.push(site.close)
    await mkdir(join(dir, 'capture/assets'), { recursive: true }); await writeFile(join(dir, 'capture/assets/stale.png'), 'x')
    const { ctx, log } = context(site.url)
    const c = await captureSite(ctx, browser)

    expect(c.pages.map((p) => p.path)).toEqual(['/', '/about.html', '/services.html', '/gallery.html', '/contact.html'])
    expect(log).toContain('Reading Services page (3 of 6)')
    expect(site.hits.some((h) => h.includes('/private') || h.includes('cgi-bin'))).toBe(false)
    expect(c.platform).toBe('Microsoft FrontPage')
    expect(c.contact).toMatchObject({ phones: ['(937) 555-0142'], emails: ['office@kowalskiandsons.example'], addresses: ['1418 Wayne Avenue, Dayton, OH 45410'] })
    expect(c.contact.socials.map((s) => s.platform).sort()).toEqual(['Facebook', 'Yelp'])
    expect(c.contact.hours).toContain('Mon - Fri: 7:00 AM - 5:30 PM')
    expect(c.metrics).toMatchObject({ https: false, mobileFriendly: false, brokenLinks: [`${site.url}/specials.html`] })
    expect(c.metrics.homeBytes).toBeGreaterThan(20_000)
    expect(c.brand.colors.map((x) => x.hex)).toEqual(expect.arrayContaining(['#ffffff', '#143c78', '#cc2020']))
    expect(c.brand.fonts).toEqual(expect.arrayContaining(['Verdana', 'Georgia']))
    expect(c.brand.logo).toBe('capture/assets/logo.gif')

    const [home, , services, gallery, contact] = c.pages
    expect(home!.jsonLd).toHaveLength(1)
    expect(home!.text).toContain('# Welcome to our web site!')
    expect(home!.text).toContain('- Drain cleaning and sewer repair')
    expect(services!.text).toContain('Furnace tune-up | $119')
    expect(services!.text).not.toContain('Copyright 2009')
    expect(contact!.forms[0]!.fields).toHaveLength(5)
    expect(contact!.forms[0]!.fields[0]).toEqual({ name: 'name', type: 'text', label: 'Your Name', required: true })
    expect(contact!.embeds[0]).toContain('google.com/maps')

    for (const p of c.pages) for (const s of [p.screenshotDesktop, p.screenshotMobile]) expect((await readFile(join(dir, s!))).subarray(0, 2).toString('hex')).toBe('ffd8')
    expect(home!.screenshotFull).toBe('capture/screens/home-full.jpg')
    for (const a of c.assets) expect((await readFile(join(dir, a.path))).length).toBe(a.bytes)
    expect(c.assets.some((a) => a.kind === 'document')).toBe(true)
    expect(c.assets.some((a) => /spacer|stale/.test(a.path))).toBe(false)
    expect(existsSync(join(dir, 'capture/assets/stale.png'))).toBe(false)
    expect(await readFile(join(dir, c.assets.find((a) => a.path.endsWith('.svg'))!.path), 'utf8')).not.toMatch(/script|onload/)
    expect(gallery!.images.filter((i) => i.asset).length).toBeGreaterThanOrEqual(5)
  }, 120_000)

  it('explains a security check instead of capturing it', async () => {
    const site = await serve(OLD_SITE, (_q, r) => { r.writeHead(403, { 'content-type': 'text/html' }).end('<title>Just a moment...</title><p>Checking your browser'); return true }); cleanup.push(site.close)
    await expect(captureSite(context(site.url).ctx, browser)).rejects.toThrow(/security check.*Wait a few minutes/s)
  }, 60_000)
  it('explains missing pages and dead addresses', async () => {
    const site = await serve(OLD_SITE); cleanup.push(site.close)
    await expect(captureSite(context(site.url + '/nope').ctx, browser)).rejects.toThrow(/does not exist \(error 404\)/)
    await expect(captureSite(context('http://127.0.0.1:9').ctx, browser)).rejects.toThrow(/try again/)
  }, 60_000)
  it('stops when asked', async () => {
    const site = await serve(OLD_SITE); cleanup.push(site.close)
    const stop = new AbortController()
    const { ctx } = context(site.url, stop.signal)
    const run = captureSite({ ...ctx, log: (_l, m) => { if (/2 of/.test(m)) stop.abort(new Error('Stopped')) } }, browser)
    await expect(run).rejects.toThrow('Stopped')
  }, 60_000)
})
