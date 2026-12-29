import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import { CHANNELS, type Api } from '../shared/ipc'
import type { AppEvent } from '../shared/types'

type Reply = { ok: true; value: unknown } | { ok: false; error: string }

async function call(channel: string, args: unknown[]): Promise<unknown> {
  let reply: Reply
  try {
    reply = await ipcRenderer.invoke(channel, ...args)
  } catch (e) {
    throw new Error(String((e as Error)?.message ?? e).replace(/^Error invoking remote method '[^']*':\s*(?:\w*Error:\s*)?/, ''))
  }
  if (!reply.ok) throw new Error(reply.error)
  return reply.value
}

const api: Record<string, unknown> = {
  on(listener: (e: AppEvent) => void) {
    const handler = (_: IpcRendererEvent, e: AppEvent) => listener(e)
    ipcRenderer.on('event', handler)
    return () => { ipcRenderer.removeListener('event', handler) }
  }
}
for (const [group, methods] of Object.entries(CHANNELS)) {
  api[group] = Object.fromEntries(methods.map((m) => [m, (...args: unknown[]) => call(`${group}.${m}`, args)]))
}
contextBridge.exposeInMainWorld('curbpeal', api as unknown as Api)
