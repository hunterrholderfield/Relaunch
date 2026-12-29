import { BrowserWindow, session, type Session } from 'electron'
import type { BrowserPage, PageBrowser } from '../contracts'
import { CERT_PREFIX, PAGE_HEIGHT_SCRIPT, PREPARE_SCRIPT } from './page-scripts'
import { isPrivateHost, toUrl } from './urls'

const CHROME = `${process.versions.chrome.split('.')[0]}.0.0.0`
const DESKTOP_UA = `Mozilla/5.0 (${process.platform === 'darwin' ? 'Macintosh; Intel Mac OS X 10_15_7' : process.platform === 'win32' ? 'Windows NT 10.0; Win64; x64' : 'X11; Linux x86_64'}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${CHROME} Safari/537.36`
const MOBILE_UA = `Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${CHROME} Mobile Safari/537.36`
let count = 0

const delay = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
const hostOf = (url: string) => toUrl(url)?.hostname ?? ''

/** Loads untrusted websites in hidden, isolated windows. Nothing they do can reach the app, the disk or the user. */
export function createBrowser(): PageBrowser {
  const windows = new Set<BrowserWindow>()
  /** Hosts the user asked for. Only these may be viewed with a bad certificate, and the error is reported. */
  const viewed = new Set<string>()
  const certErrors = new Map<string, string>()
  /** Tells a page that is still loading that its address turned out to be a file. */
  const downloads = new Map<number, () => void>()
  let ses: Session | undefined

  const isolated = (): Session => {
    if (ses) return ses
    ses = session.fromPartition(`curbpeal-capture-${process.pid}-${++count}`, { cache: true }) // no "persist:" prefix: memory only
    ses.setUserAgent(DESKTOP_UA, 'en-US,en')
    ses.setPermissionRequestHandler((_wc, _permission, done) => done(false))
    ses.setPermissionCheckHandler(() => false)
    ses.setDevicePermissionHandler(() => false)
    ses.on('will-download', (e, _item, wc) => { e.preventDefault(); downloads.get(wc?.id)?.() })
    ses.setCertificateVerifyProc((req, done) => {
      if (req.errorCode === 0 || !viewed.has(req.hostname)) return done(-3) // -3: use Chromium's own verdict
      certErrors.set(req.hostname, req.verificationResult)
      done(0)
    })
    return ses
  }

  async function open(url: string, opts: Parameters<PageBrowser['open']>[1]): Promise<BrowserPage> {
    const target = toUrl(url)
    if (!target) throw new Error('Only http and https addresses can be opened.')
    opts.signal?.throwIfAborted()
    const { width, height, mobile = false, timeoutMs = 30_000 } = opts
    const deadline = Date.now() + timeoutMs
    const scale = mobile ? 2 : 1
    viewed.add(target.hostname)

    const win = new BrowserWindow({
      show: false, width, height, useContentSize: true, skipTaskbar: true, focusable: false,
      webPreferences: {
        // Offscreen rendering paints without a visible window; plain hidden windows hang on full-page captures
        offscreen: true, session: isolated(), sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false,
        disableDialogs: true, spellcheck: false, backgroundThrottling: false, autoplayPolicy: 'user-gesture-required'
      }
    })
    windows.add(win)
    const wc = win.webContents, id = wc.id
    wc.setAudioMuted(true)
    wc.setFrameRate(30)

    let fail!: (e: Error) => void
    const gone = new Promise<never>((_, bad) => { fail = bad })
    gone.catch(() => {})
    const close = () => { opts.signal?.removeEventListener('abort', onAbort); windows.delete(win); downloads.delete(id); if (!win.isDestroyed()) win.destroy(); fail(new Error('The page was closed.')) }
    const onAbort = () => { fail(opts.signal!.reason as Error); close() }
    opts.signal?.addEventListener('abort', onAbort, { once: true })
    win.on('closed', () => fail(new Error('The page was closed.')))
    wc.on('render-process-gone', (_e, d) => fail(new Error(`The page crashed (${d.reason}).`)))

    /** Every wait ends when the window dies, the job is stopped or time runs out. */
    const within = async <T>(work: Promise<T>, ms: number, what: string): Promise<T> => {
      let timer: NodeJS.Timeout | undefined
      try { return await Promise.race([work, gone, new Promise<never>((_, bad) => { timer = setTimeout(() => bad(new Error(`${what} timed out`)), Math.max(1, ms)) })]) } finally { clearTimeout(timer) }
    }
    const cdp = <T = unknown>(method: string, params: object = {}, ms = 15_000): Promise<T> => within(wc.debugger.sendCommand(method, params) as Promise<T>, ms, method)
    const evaluate = async <T>(script: string, ms = 20_000): Promise<T> => {
      const r = await cdp<{ result: { value?: unknown }; exceptionDetails?: { text: string; exception?: { description?: string } } }>('Runtime.evaluate', { expression: script, awaitPromise: true, returnByValue: true }, ms)
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text)
      return r.result.value as T
    }

    const stats: BrowserPage['stats'] = { loadMs: 0, bytes: 0, requests: 0, failed: [], consoleErrors: [] }
    try {
      await within(wc.loadURL('about:blank'), 15_000, 'Starting the browser') // the debugger does not answer before a first page

      // ── Keep the page in its box ──
      wc.setWindowOpenHandler(() => ({ action: 'deny' }))
      wc.on('will-prevent-unload', (e) => e.preventDefault())
      wc.on('select-client-certificate', (e, _u, _l, done) => { e.preventDefault(); (done as (c?: Electron.Certificate) => void)() })
      let settled = false
      wc.on('will-frame-navigate', (e) => {
        const scheme = /^[a-z][\w+.-]*:/i.exec(e.url)?.[0].toLowerCase()
        const ok = scheme === 'http:' || scheme === 'https:' || (!e.isMainFrame && /^(?:about|blob|data):$/.test(scheme ?? ''))
        if (!ok || (settled && e.isMainFrame)) e.preventDefault()
      })
      const allowCert = (d: { url: string; isMainFrame: boolean }) => { if (d.isMainFrame && hostOf(d.url)) viewed.add(hostOf(d.url)) }
      wc.on('did-start-navigation', allowCert)
      wc.on('will-redirect', allowCert)

      // ── Measure ──
      const inflight = new Set<string>(), urls = new Map<string, string>(), failed = new Set<string>()
      let lastActivity = Date.now()
      wc.debugger.attach('1.3')
      wc.debugger.on('message', (_e, method: string, p: Record<string, any>) => {
        if (method === 'Page.javascriptDialogOpening') { wc.debugger.sendCommand('Page.handleJavaScriptDialog', { accept: false }).catch(() => {}); return }
        if (!method.startsWith('Network.')) return
        const req = p.requestId as string
        if (method === 'Network.requestWillBeSent') {
          if (/^(?:data|blob):/.test(p.request.url) || settled) return
          stats.requests++; urls.set(req, p.request.url); lastActivity = Date.now()
          if (p.type !== 'Media' && p.type !== 'EventSource') inflight.add(req)
        } else if (method === 'Network.responseReceived') { if (p.response.status >= 400) failed.add(p.response.url) }
        else if (method === 'Network.loadingFinished') { inflight.delete(req); lastActivity = Date.now(); if (!settled) stats.bytes += p.encodedDataLength || 0 }
        else if (method === 'Network.loadingFailed') { inflight.delete(req); lastActivity = Date.now(); if (!p.canceled && urls.has(req)) failed.add(urls.get(req)!) }
      })
      wc.on('console-message', (e) => { if (e.level === 'error' && stats.consoleErrors.length < 50 && !e.message.startsWith('Blocked attempt to show')) stats.consoleErrors.push(e.message.slice(0, 500)) })

      await cdp('Page.enable'); await cdp('Network.enable'); await cdp('Runtime.enable')
      await cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scale, mobile, screenWidth: width, screenHeight: height })
      await cdp('Emulation.setScrollbarsHidden', { hidden: true })
      await cdp('Emulation.setFocusEmulationEnabled', { enabled: true })
      if (mobile) {
        await cdp('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
        await cdp('Emulation.setUserAgentOverride', { userAgent: MOBILE_UA, acceptLanguage: 'en-US,en', platform: 'Linux armv8l', userAgentMetadata: { brands: [{ brand: 'Chromium', version: CHROME.split('.')[0] }], fullVersion: CHROME, platform: 'Android', platformVersion: '10', architecture: '', model: 'K', mobile: true } })
      }
      // A site built a second ago must not come from the cache
      if (isPrivateHost(target.hostname)) await cdp('Network.setCacheDisabled', { cacheDisabled: true })

      // ── Load ──
      let status = 0, committed = false, ready = 0
      const started = Date.now()
      const loaded = new Promise<void>((ok, bad) => {
        wc.on('did-navigate', (_e, _u, code) => { committed = true; status = code; ready = 0 })
        wc.on('dom-ready', () => { ready = Date.now() })
        wc.on('did-finish-load', () => { if (committed) { stats.loadMs = Date.now() - started; ok() } })
        downloads.set(id, () => { if (!committed) bad(new Error('The address is a file, not a page.')) })
        const onFail = (_e: unknown, code: number, text: string, _u: string, main: boolean) => {
          if (!main || committed) return
          if (code !== -3) return bad(new Error(text || `ERR ${code}`))
          // Aborted: either a redirect is replacing this load, or the address is a download
          setTimeout(() => { if (!committed && !wc.isDestroyed() && !wc.isLoadingMainFrame()) bad(new Error('ERR_ABORTED: the address is a file, not a page')) }, 1500)
        }
        wc.on('did-fail-load', onFail)
        wc.on('did-fail-provisional-load', onFail)
      })
      loaded.catch(() => {})
      wc.loadURL(url).catch(() => {}) // reported through the events above
      let finished = false
      loaded.then(() => { finished = true }, () => {})
      const usable = (async () => {
        // Slow extras (chat widgets, ads) must not hold up a page that is already readable
        while (!finished) { if (win.isDestroyed()) return; if (committed && ready && Date.now() - ready > 8_000) return; await delay(100) }
      })()
      try { await within(Promise.race([loaded, usable]), deadline - Date.now(), 'Loading the page') } catch (e) {
        if (!(committed && ready && /timed out/.test(String(e)))) throw e
      }
      stats.loadMs ||= Date.now() - started
      const quietBy = Math.min(Date.now() + 5000, Math.max(deadline, Date.now() + 1000))
      while (Date.now() < quietBy && (wc.isLoadingMainFrame() || inflight.size > 0 || Date.now() - lastActivity < 500)) await within(delay(100), 5000, 'Loading the page')
      settled = true
      await evaluate(PREPARE_SCRIPT, 15_000).catch(() => { opts.signal?.throwIfAborted(); if (win.isDestroyed()) throw new Error('The page was closed.') })

      stats.failed = [...failed].slice(0, 50)
      const finalUrl = wc.getURL()
      const cert = certErrors.get(hostOf(finalUrl))
      if (cert && finalUrl.startsWith('https:')) stats.consoleErrors.unshift(CERT_PREFIX + cert)

      return {
        finalUrl, status, stats, evaluate: (script) => evaluate(script),
        screenshot: async ({ fullPage = false, maxHeight = 8000, quality = 80 } = {}) => {
          let clip: object | undefined
          if (fullPage) {
            const page = Number(await evaluate(PAGE_HEIGHT_SCRIPT)) || height
            clip = { x: 0, y: 0, width, height: Math.min(maxHeight, Math.max(height, Math.ceil(page))), scale: 1 / scale }
          }
          const shot = await cdp<{ data: string }>('Page.captureScreenshot', { format: 'jpeg', quality, ...(clip ? { captureBeyondViewport: true, clip } : {}) }, 30_000)
          return Buffer.from(shot.data, 'base64')
        },
        close: async () => close()
      }
    } catch (e) {
      close()
      opts.signal?.throwIfAborted()
      throw e
    }
  }

  return {
    open,
    dispose: async () => {
      for (const w of [...windows]) if (!w.isDestroyed()) w.destroy()
      windows.clear()
      await ses?.clearStorageData().catch(() => {})
      await ses?.clearCache().catch(() => {})
      ses = undefined; viewed.clear(); certErrors.clear()
    }
  }
}
