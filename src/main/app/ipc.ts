import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { BrowserWindow, dialog, ipcMain, shell, type IpcMainInvokeEvent, type SaveDialogOptions } from 'electron'
import { zipSync } from 'fflate'
import { CHANNELS, type Api } from '../../shared/ipc'
import type { ChatGptAccount } from '../ai/chatgpt'
import { ENGINES } from '../../shared/types'
import type { Ai, Publisher } from '../contracts'
import { friendlyError } from './errors'
import { listFiles, writeAtomic } from './files'
import type { Runner } from './runner'
import type { PreviewServers } from './server'
import type { SettingsStore } from './settings'
import type { Store } from './store'

type Handlers = { [G in keyof typeof CHANNELS]: Pick<Api[G], keyof Api[G]> }
export interface IpcDeps {
  store: Store; settings: SettingsStore; runner: Runner; preview: PreviewServers; ai: Ai; chatgpt: ChatGptAccount; publisher: Publisher
  window(): BrowserWindow | null
  /** Forgets what was found on this computer, so the next look is fresh. */
  recheckTools(): void
  trusted(e: IpcMainInvokeEvent): boolean
}

/** Opens web and mail links in the user's own apps; never files or other schemes. */
export async function openExternal(url: string): Promise<void> {
  let u: URL
  try { u = new URL(String(url)) } catch { throw new Error("That link isn't valid.") }
  if (!['http:', 'https:', 'mailto:'].includes(u.protocol)) throw new Error('Only web and email links can be opened.')
  await shell.openExternal(u.href)
}

export function registerIpc(d: IpcDeps): void {
  const { store, settings, runner, preview, ai, publisher } = d

  /** Save dialog attached to the window; null if cancelled. */
  const saveTo = async (options: SaveDialogOptions) => {
    const win = d.window()
    const r = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options)
    return r.canceled || !r.filePath ? null : r.filePath
  }
  const fileName = (name: string) => name.replace(/[^\p{L}\p{N} ._-]+/gu, ' ').replace(/\s+/g, ' ').replace(/^[ .]+|[ .]+$/g, '').slice(0, 80) || 'website'

  let signingIn: AbortController | undefined
  const handlers: Handlers = {
    settings: {
      get: () => settings.view(),
      save: async (patch) => { await settings.save(patch); return settings.view() },
      setSecret: async (key, value) => { await settings.setSecret(key, value); return settings.view() },
      chooseProjectsDir: async () => {
        const options = { title: 'Choose where projects are kept', defaultPath: settings.get().projectsDir, properties: ['openDirectory' as const, 'createDirectory' as const] }
        const win = d.window()
        const r = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
        const dir = r.filePaths[0]
        if (!r.canceled && dir) {
          if (runner.isBusy()) throw new Error('A project is still working. Wait for it to finish or stop it, then change the folder.')
          await settings.setProjectsDir(dir)
          await preview.closeAll()
          store.setRoot(settings.get().projectsDir)
          await store.recover()
        }
        return settings.view()
      },
      recheck: () => { d.recheckTools(); return settings.view() },
      signInChatGPT: async (another) => {
        signingIn?.abort()
        const mine = signingIn = new AbortController()
        try { await d.chatgpt.signIn(mine.signal, another === true) } finally {
          if (signingIn === mine) signingIn = undefined
          d.recheckTools()
        }
        return settings.view()
      },
      signOutChatGPT: async () => {
        const confirmed = await d.chatgpt.signOut()
        d.recheckTools()
        return { settings: await settings.view(), confirmed }
      },
      cancelSignIn: async () => signingIn?.abort()
    },
    models: { list: (engine) => ai.listModels(ENGINES.find((k) => k === engine) ?? 'api') },
    projects: {
      list: () => store.list(),
      create: (input) => store.create(input),
      get: (id) => store.get(id),
      update: (id, patch) => store.patch(id, patch ?? {}),
      remove: (id) => runner.exclusive(id, async () => {
        await store.get(id)
        await preview.close(id)
        try { await shell.trashItem(store.dir(id)) } catch {
          throw new Error(`The project couldn't be moved to the trash. You can delete its folder yourself: ${store.dir(id)}`)
        }
      }),
      openFolder: async (id) => {
        await store.get(id)
        const problem = await shell.openPath(store.dir(id))
        if (problem) throw new Error(`The folder couldn't be opened: ${problem}`)
      },
      capture: (id) => store.read(id, 'capture'),
      review: (id) => store.read(id, 'review'),
      plan: (id) => store.read(id, 'plan'),
      savePlan: (id, plan) => runner.savePlan(id, plan),
      log: (id) => store.log(id),
      chat: (id) => store.chat(id)
    },
    run: {
      start: (id, from) => runner.start(id, from),
      stop: (id) => runner.stop(id),
      revise: (id, message) => runner.revise(id, message),
      restoreVersion: (id, versionId) => runner.restoreVersion(id, versionId)
    },
    preview: { url: (id) => preview.url(id), openExternal },
    publish: {
      deploy: (id, options) => runner.deploy(id, options),
      hosts: () => publisher.hosts(),
      exportZip: async (id) => {
        const project = await store.get(id)
        if (!await store.hasSite(id)) throw new Error('There is no new website yet. Build it first.')
        const file = await saveTo({ title: 'Save the website', defaultPath: `${fileName(project.name)}.zip`, filters: [{ name: 'Zip file', extensions: ['zip'] }] })
        if (!file) return null
        // Read under the lock so a rebuild can't change files halfway through.
        const data = await runner.exclusive(id, async () => {
          const files: Record<string, Uint8Array> = {}
          for (const f of await listFiles(store.siteDir(id))) files[f] = await readFile(join(store.siteDir(id), f))
          return zipSync(files)
        })
        await writeAtomic(file, data)
        return file
      },
      exportProposal: async (id) => {
        const project = await store.get(id)
        const html = await publisher.proposalHtml({ project, dir: store.dir(id) })
        const file = await saveTo({ title: 'Save the proposal', defaultPath: `${fileName(project.name)} proposal.html`, filters: [{ name: 'Web page', extensions: ['html'] }] })
        if (!file) return null
        await writeAtomic(file, html)
        return file
      }
    },
    golive: {
      prepare: (id, domain) => runner.prepareGoLive(id, domain),
      check: (id) => runner.checkGoLive(id),
      instructions: async (id) => {
        const project = await store.get(id)
        if (!project.golive) throw new Error('Enter the domain and prepare it first.')
        return publisher.instructions(project)
      }
    }
  }

  for (const [group, methods] of Object.entries(CHANNELS)) {
    const table = handlers[group as keyof Handlers] as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>
    for (const method of methods) {
      const run = table[method]!
      ipcMain.handle(`${group}.${method}`, async (e, ...args) => {
        if (!d.trusted(e)) return { ok: false, error: 'This request was blocked.' }
        try { return { ok: true, value: await run(...args) } } catch (err) { return { ok: false, error: friendlyError(err) } }
      })
    }
  }
}
