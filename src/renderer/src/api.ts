import type { Api } from '../../shared/ipc'
import { mediaUrl } from '../../shared/ipc'

declare global { interface Window { curbpeal?: Api } }

export let api: Api
/** Address of a file inside a project folder. The mock swaps this for bundled pictures. */
export let media: (projectId: string, relPath: string) => string = mediaUrl

/** Returns false when the page is open outside the app and no mock is allowed. */
export async function connect(): Promise<boolean> {
  if (window.curbpeal) { api = window.curbpeal; return true }
  if (import.meta.env.DEV || import.meta.env.VITE_MOCK === '1') {
    const mock = await import('./dev/mock-api')
    api = mock.createMockApi()
    media = mock.mockMedia
    return true
  }
  return false
}
