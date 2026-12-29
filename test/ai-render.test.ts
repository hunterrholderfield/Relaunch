import { existsSync, promises as fs } from 'node:fs'
import path from 'node:path'
import { chromium, type Browser } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createAi } from '../src/main/ai'
import { ImageLab, sniff } from '../src/main/ai/images'
import { lookAt } from '../src/main/ai/shots'
import type { PageBrowser } from '../src/main/contracts'
import { makeJob, noChatGpt, serve } from './helpers/ai-fixtures'
import { startMockAnthropic } from './helpers/mock-anthropic'

/** Runs only where a Chrome is installed: exercises the scripts we inject into pages. */
const chrome = [process.env.CHROME_PATH, '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'].find(p => p && existsSync(p))
const real = test.skipIf(!chrome)
let b: Browser
const browser: PageBrowser = {
  async open(url, o) {
    const c = await b.newContext({ viewport: { width: o.width, height: o.height }, isMobile: !!o.mobile })
    const p = await c.newPage()
    const consoleErrors: string[] = []
    p.on('console', m => { if (m.type() === 'error') consoleErrors.push(m.text()) })
    const r = await p.goto(url, { waitUntil: 'load', timeout: 20_000 })
    return {
      finalUrl: p.url(), status: r?.status() ?? 0, stats: { loadMs: 0, bytes: 0, requests: 0, failed: [], consoleErrors },
      evaluate: s => p.evaluate(s) as any, screenshot: o => p.screenshot({ type: 'jpeg', quality: o?.quality ?? 80, fullPage: o?.fullPage }), close: () => c.close()
    }
  },
  dispose: async () => {}
}
beforeAll(async () => { if (chrome) b = await chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] }) }, 60_000)
afterAll(async () => { await b?.close() })

real('measures overflow, contrast and broken images, and walks a long page', async () => {
  const job = await makeJob(), srv = await serve(job.dir)
  try {
    await fs.mkdir(path.join(job.dir, 'site'))
    await fs.writeFile(path.join(job.dir, 'site/bad.html'), '<!doctype html><meta name=viewport content="width=device-width"><body style="margin:0;background:#fff"><p class="pale" style="color:#bbb">Hard to read</p><p style="color:oklch(20% 0 0)">Easy</p><div class="wide" style="width:900px">w</div><img src="no.png" alt=""><div style="height:9000px"></div>')
    const look = await lookAt(browser, srv.url, 'bad.html', 'mobile')
    expect(look.report).toMatch(/scrolls sideways[\s\S]*div\.wide/)
    expect(look.report).toMatch(/low contrast: p\.pale/)
    expect(look.report).not.toContain('Easy')
    expect(look.report).toContain('no.png')
    expect(look.shots).toHaveLength(6)
    expect(look.next).toBeGreaterThan(4000)
    expect(sniff(look.shots[0].jpeg)?.type).toBe('image/jpeg')
  } finally { await srv.close(); await job.clean() }
}, 60_000)

real('shrinks, converts and slices images', async () => {
  const job = await makeJob(), srv = await serve(job.dir)
  const lab = new ImageLab(browser, async () => srv.url)
  try {
    const p = await browser.open(srv.url, { width: 2600, height: 900 })
    await p.evaluate('document.body.innerHTML = "<div style=\\"height:7000px;background:linear-gradient(red,blue)\\"></div>"')
    const tall = await p.screenshot({ fullPage: true })
    await p.close()
    const web = await lab.forWeb(tall, 800)
    expect(web).toMatchObject({ width: 800 })
    expect(sniff(web!.data)).toMatchObject({ type: 'image/webp', width: 800, height: web!.height })
    const s = sniff(Buffer.from((await lab.forModel(tall))!.data, 'base64'))!
    expect(Math.max(s.width, s.height)).toBe(1500)
    expect(await lab.slices(tall, 5)).toHaveLength(3)
    expect((await lab.forModel(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="50" height="20"/>'), 'image/svg+xml'))?.mediaType).toBe('image/jpeg')
  } finally { await lab.close(); await srv.close(); await job.clean() }
}, 60_000)

real('the mock model builds a site that renders without measured problems', async () => {
  const job = await makeJob(), srv = await serve(job.dir), mock = await startMockAnthropic(), was = process.env.ANTHROPIC_BASE_URL
  process.env.ANTHROPIC_BASE_URL = mock.url
  try {
    // a real photo-sized image, so conversion to WebP is exercised end to end
    const p = await browser.open(srv.url, { width: 1800, height: 1200 })
    await p.evaluate('document.body.style.cssText = "margin:0;height:1200px;background:repeating-radial-gradient(circle at 30% 40%,#7a4a21 0 9px,#c79a63 9px 21px,#3d2712 21px 30px)"')
    await fs.writeFile(path.join(job.dir, 'capture/assets/workshop.png'), await p.screenshot({ quality: 95 }))
    await p.close()
    const ai = createAi({ chatgpt: noChatGpt, getApiKey: async () => 'sk-test', browser, previewUrl: async () => srv.url })
    const r = await ai.review(job.ctx, job.capture), plan = await ai.plan(job.ctx, job.capture, r)
    await ai.build(job.ctx, job.capture, r, plan)
    expect(await fs.readdir(path.join(job.dir, 'site/assets'))).toContain('main-photo.webp')
    for (const page of ['index.html', 'services.html', 'contact.html']) for (const v of ['desktop', 'mobile'] as const) {
      const look = await lookAt(browser, srv.url, page, v)
      expect(look.report, `${page} ${v}`).toBe('No layout, contrast or loading problems measured.')
      if (process.env.KEEP_SHOTS) for (const [i, s] of look.shots.entries()) await fs.writeFile(path.join(process.env.KEEP_SHOTS, `${page}-${v}-${i}.jpg`), s.jpeg)
    }
    expect(mock.violations).toEqual([])
  } finally { was === undefined ? delete process.env.ANTHROPIC_BASE_URL : process.env.ANTHROPIC_BASE_URL = was; await mock.close(); await srv.close(); await job.clean() }
}, 120_000)
