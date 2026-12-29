import { chromium } from 'playwright-core'
import type { BrowserPage, PageBrowser } from '../../src/main/contracts'
import { PAGE_HEIGHT_SCRIPT, PREPARE_SCRIPT } from '../../src/main/capture/page-scripts'

/** PageBrowser on the installed Chrome, for tests that run without Electron. */
export async function chromeBrowser(): Promise<PageBrowser> {
  const chrome = await chromium.launch({ executablePath: process.env.CHROME_PATH ?? '/usr/bin/google-chrome', args: ['--no-sandbox', '--no-proxy-server'] })
  return {
    async open(url, { width, height, mobile = false, timeoutMs = 30_000, signal }) {
      signal?.throwIfAborted()
      const scale = mobile ? 2 : 1
      const context = await chrome.newContext({ viewport: { width, height }, isMobile: mobile, hasTouch: mobile, deviceScaleFactor: scale, serviceWorkers: 'block' })
      const abort = () => { void context.close() }
      signal?.addEventListener('abort', abort, { once: true })
      try {
        const page = await context.newPage()
        const stats: BrowserPage['stats'] = { loadMs: 0, bytes: 0, requests: 0, failed: [], consoleErrors: [] }
        page.on('request', () => { stats.requests++ })
        page.on('response', (r) => { if (r.status() >= 400) stats.failed.push(r.url()) })
        page.on('requestfailed', (r) => stats.failed.push(r.url()))
        page.on('console', (m) => { if (m.type() === 'error') stats.consoleErrors.push(m.text()) })
        page.on('pageerror', (e) => stats.consoleErrors.push(String(e)))
        const cdp = await context.newCDPSession(page)
        await cdp.send('Network.enable')
        cdp.on('Network.loadingFinished', (e) => { stats.bytes += e.encodedDataLength })
        const started = Date.now()
        const response = await page.goto(url, { timeout: timeoutMs, waitUntil: 'load' })
        stats.loadMs = Date.now() - started
        await page.evaluate(PREPARE_SCRIPT)
        return {
          finalUrl: page.url(), status: response?.status() ?? 0, stats,
          evaluate: <T,>(script: string) => page.evaluate(script) as Promise<T>,
          screenshot: async ({ fullPage = false, maxHeight = 8000, quality = 80 } = {}) => {
            if (!fullPage) return page.screenshot({ type: 'jpeg', quality })
            const h = Math.min(maxHeight, Number(await page.evaluate(PAGE_HEIGHT_SCRIPT)))
            const shot = await cdp.send('Page.captureScreenshot', { format: 'jpeg', quality, captureBeyondViewport: true, clip: { x: 0, y: 0, width, height: h, scale: 1 / scale } })
            return Buffer.from(shot.data, 'base64')
          },
          close: async () => { signal?.removeEventListener('abort', abort); await context.close() }
        }
      } catch (e) { signal?.removeEventListener('abort', abort); await context.close().catch(() => {}); signal?.throwIfAborted(); throw e }
    },
    dispose: () => chrome.close()
  }
}
