import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { app, BrowserWindow, dialog, Menu, nativeTheme, safeStorage, session, type MenuItemConstructorOptions } from 'electron'
import type { AppEvent, SettingsView } from '../shared/types'
import { createAi } from './ai'
import { ChatGptAccount } from './ai/chatgpt'
import { openExternal, registerIpc } from './app/ipc'
import { registerMediaScheme, serveMedia } from './app/protocol'
import { Runner } from './app/runner'
import { PreviewServers } from './app/server'
import { SettingsStore } from './app/settings'
import { useShellPath } from './app/shell-path'
import { Store } from './app/store'
import { captureSite } from './capture'
import { createBrowser } from './capture/browser'
import type { Ai, Publisher } from './contracts'
import { createPublisher } from './publish'

const isMac = process.platform === 'darwin'
const devUrl = app.isPackaged ? undefined : process.env.ELECTRON_RENDERER_URL
const outDir = join(app.getAppPath(), 'out')
const pageUrl = devUrl ?? pathToFileURL(join(outDir, 'renderer/index.html')).href

let win: BrowserWindow | null = null
let shutdown: (() => Promise<void>) | undefined
let busy = () => false
let quitting = false

// The app used to be called Curbpeal. Whoever used it then keeps the same folders, so settings, saved keys and projects are still there.
const OLD_NAME = 'Curbpeal'
const keepOld = (old: string, now: string) => existsSync(old) ? old : now
app.setPath('userData', process.env.CURBPEAL_USER_DATA || keepOld(join(app.getPath('appData'), OLD_NAME), app.getPath('userData')))
registerMediaScheme()

if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', showWindow)
  app.whenReady().then(start).catch((e) => {
    console.error(e)
    dialog.showErrorBox("Relaunch couldn't start", String((e as Error)?.message ?? e))
    quitting = true
    app.quit()
  })
}

/** Only our own page may navigate the window or call the main process. */
function isAppPage(url: string): boolean {
  try {
    const a = new URL(url), b = new URL(pageUrl)
    if (devUrl) return a.origin === b.origin
    return a.protocol === 'file:' && fileURLToPath(a) === fileURLToPath(b)
  } catch { return false }
}

async function start() {
  const box = {
    // 'basic_text' means Linux has no keyring and would "encrypt" with a fixed password.
    available: () => safeStorage.isEncryptionAvailable() && (process.platform !== 'linux' || !['basic_text', 'unknown'].includes(safeStorage.getSelectedStorageBackend())),
    encrypt: (t: string) => safeStorage.encryptString(t),
    decrypt: (b: Buffer) => safeStorage.decryptString(b)
  }
  let ai!: Ai
  let publisher!: Publisher
  const pathReady = useShellPath()
  let tools: { at: number; value: Promise<Pick<SettingsView, 'claudeCode' | 'npxFound'>> } | undefined
  const settings = new SettingsStore({
    file: join(app.getPath('userData'), 'settings.json'),
    secretsFile: join(app.getPath('userData'), 'secrets.json'),
    defaultProjectsDir: keepOld(join(app.getPath('documents'), `${OLD_NAME} Projects`), join(app.getPath('documents'), 'Relaunch Projects')),
    projectsDirOverride: process.env.CURBPEAL_PROJECTS_DIR,
    box,
    verify: async (key, value) => {
      if (key === 'anthropic') await ai.listModels('api', value)
      else if (key === 'openai') await ai.listModels('openai', value)
      else await publisher.verifyToken(key, value)
    },
    tools: () => {
      if (!tools || Date.now() - tools.at > 15_000) {
        tools = {
          at: Date.now(),
          value: pathReady.then(async () => {
            const [claudeCode, hosts] = await Promise.all([
              ai.detectClaudeCode().catch(() => ({ found: false })), publisher.hosts().catch(() => [])])
            return { claudeCode, npxFound: hosts.some((h) => h.kind === 'cloudflare-temp' && h.ready) }
          })
        }
      }
      return tools.value.then((t) => ({ ...t, chatgpt: chatgpt.status() }))
    }
  })
  await settings.load()
  const chatgpt = new ChatGptAccount({
    file: join(app.getPath('userData'), 'chatgpt.json'), openBrowser: openExternal,
    readTokens: () => settings.secret('chatgpt'), writeTokens: (t) => settings.keep('chatgpt', t)
  })

  const emit = (e: AppEvent) => { if (win && !win.isDestroyed()) win.webContents.send('event', e) }
  const store = new Store(settings.get().projectsDir, (project) => emit({ type: 'project', project }))
  await store.recover().catch((e) => console.error('Could not check the projects folder', e))
  const preview = new PreviewServers((id) => store.siteDir(id))
  const browser = createBrowser()
  ai = createAi({ getApiKey: async (provider) => settings.secret(provider), chatgpt, browser, previewUrl: (id) => preview.url(id) })
  publisher = createPublisher({ getSecret: async (k) => settings.secret(k), getSettings: async () => settings.get() })
  const runner = new Runner({ store, ai, publisher, browser, capture: captureSite, emit })

  busy = () => runner.isBusy()
  shutdown = async () => {
    await runner.stopAll()
    await Promise.allSettled([preview.closeAll(), browser.dispose()])
  }

  serveMedia((id) => store.dir(id))
  registerIpc({
    store, settings, runner, preview, ai, chatgpt, publisher, window: () => win, recheckTools: () => { tools = undefined },
    trusted: (e) => !!win && e.sender === win.webContents && e.senderFrame === win.webContents.mainFrame && isAppPage(e.senderFrame.url)
  })
  // The interface only needs to copy text; previewed sites get nothing.
  session.defaultSession.setPermissionRequestHandler((wc, permission, done, details) =>
    done(permission === 'clipboard-sanitized-write' && wc === win?.webContents && isAppPage(details.requestingUrl)))
  Menu.setApplicationMenu(buildMenu())
  createWindow()
  app.on('activate', showWindow)
}

function showWindow() {
  if (!win) { if (shutdown && !quitting) createWindow(); return }
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
}

function createWindow() {
  const w = new BrowserWindow({
    width: 1360, height: 860, minWidth: 1100, minHeight: 720, show: false, title: 'Relaunch',
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#1c262c' : '#fbfcfc',
    autoHideMenuBar: true, ...(isMac ? { titleBarStyle: 'hiddenInset' as const } : {}),
    webPreferences: { preload: join(outDir, 'preload/index.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, webviewTag: false }
  })
  win = w
  w.once('ready-to-show', () => w.show())
  guard(w)
  w.on('close', (e) => {
    // On macOS closing the window leaves the app, and its work, running.
    if (isMac || quitting || !busy()) return
    e.preventDefault()
    void askToQuit()
  })
  w.on('closed', () => {
    if (win === w) win = null
    // Hidden capture windows would otherwise keep the app alive.
    if (!isMac) app.quit()
  })
  void w.loadURL(pageUrl)
}

function guard(w: BrowserWindow) {
  let lastOpened = 0
  w.webContents.setWindowOpenHandler(({ url }) => {
    // A previewed site can also get here; don't let a script open a stream of tabs.
    if (Date.now() - lastOpened > 1000) { lastOpened = Date.now(); openExternal(url).catch(() => {}) }
    return { action: 'deny' }
  })
  w.webContents.on('will-attach-webview', (e) => e.preventDefault())
  w.webContents.on('will-frame-navigate', (e) => {
    if (e.isMainFrame) { if (!isAppPage(e.url)) e.preventDefault(); return }
    let u: URL
    try { u = new URL(e.url) } catch { return e.preventDefault() }
    const isPreviewFrame = !e.frame || e.frame.parent === w.webContents.mainFrame
    const allowed = u.protocol === 'about:' || (isPreviewFrame ? u.protocol === 'http:' && u.hostname === '127.0.0.1' : ['http:', 'https:'].includes(u.protocol))
    if (!allowed) e.preventDefault()
  })
}

let asking = false
async function askToQuit() {
  if (asking) return
  asking = true
  try {
    const options = {
      type: 'warning' as const, buttons: ['Keep working', 'Stop and quit'], defaultId: 0, cancelId: 0,
      message: 'Relaunch is still working on a project.', detail: 'If you quit now, the current step stops. Finished steps are saved.'
    }
    const { response } = win ? await dialog.showMessageBox(win, options) : await dialog.showMessageBox(options)
    if (response === 1) await finish()
  } finally { asking = false }
}

/** Stops work, tidies up, then really quits. */
async function finish() {
  if (quitting) return
  quitting = true
  await Promise.race([shutdown?.().catch((e) => console.error(e)), new Promise((r) => setTimeout(r, 7000))])
  shutdown = undefined
  app.quit()
}

app.on('before-quit', (e) => {
  if (!shutdown) return
  e.preventDefault()
  if (quitting) return
  void (busy() ? askToQuit() : finish())
})
app.on('window-all-closed', () => { if (!isMac) app.quit() })

function buildMenu(): Menu {
  const dev: MenuItemConstructorOptions[] = app.isPackaged ? [] : [{ role: 'reload' }, { role: 'toggleDevTools' }, { type: 'separator' }]
  return Menu.buildFromTemplate([
    ...(isMac ? [{ role: 'appMenu' as const }] : []),
    { role: 'fileMenu' },
    { role: 'editMenu' },
    { label: 'View', submenu: [...dev, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' }] },
    { role: 'windowMenu' }
  ])
}
