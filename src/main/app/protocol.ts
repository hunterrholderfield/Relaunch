import { readFile } from 'node:fs/promises'
import { protocol } from 'electron'
import { resolveInside } from './files'
import { mimeType } from './server'

const SCHEME = 'relaunch-media'

/** Must run before the app is ready. */
export function registerMediaScheme() {
  protocol.registerSchemesAsPrivileged([{ scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } }])
}

/** relaunch-media://<project id>/<path>: images inside that project's folder, nothing else. */
export function serveMedia(projectDir: (id: string) => string) {
  protocol.handle(SCHEME, async (req) => {
    const none = new Response(null, { status: 404 })
    try {
      const url = new URL(req.url)
      const file = await resolveInside(projectDir(url.hostname), decodeURIComponent(url.pathname))
      if (!file?.isFile || !mimeType(file.path).startsWith('image/')) return none
      return new Response(new Uint8Array(await readFile(file.path)), {
        headers: {
          'Content-Type': mimeType(file.path), 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff',
          'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox" // SVGs come from other people's websites
        }
      })
    } catch { return none }
  })
}
