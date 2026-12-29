import { createReadStream } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { extname } from 'node:path'
import { resolveInside } from './files'

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json', '.xml': 'application/xml; charset=utf-8', '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.avif': 'image/avif',
  '.ico': 'image/x-icon', '.bmp': 'image/bmp', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf', '.pdf': 'application/pdf',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.mp3': 'audio/mpeg'
}
export const mimeType = (path: string) => MIME[extname(path).toLowerCase()] ?? 'application/octet-stream'
const EMPTY = '<!doctype html><meta charset="utf-8"><title>Not found</title><body style="font:16px system-ui;display:grid;place-items:center;min-height:90vh;color:#666">This page doesn’t exist yet.'

/** Serves each project's site/ on its own 127.0.0.1 port, so every site has its own origin. */
export class PreviewServers {
  private servers = new Map<string, Promise<{ server: Server; url: string }>>()
  constructor(private siteDir: (id: string) => string) {}

  async url(id: string): Promise<string> {
    let entry = this.servers.get(id)
    if (!entry) {
      entry = this.listen(id)
      this.servers.set(id, entry)
      entry.catch(() => this.servers.delete(id))
    }
    return (await entry).url
  }

  private listen(id: string) {
    this.siteDir(id) // throws for a bad id
    return new Promise<{ server: Server; url: string }>((resolve, reject) => {
      let host = ''
      const server = createServer((req, res) => {
        this.handle(id, host, req, res).catch(() => { if (!res.headersSent) res.writeHead(500); res.end() })
      })
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => {
        host = `127.0.0.1:${(server.address() as AddressInfo).port}`
        resolve({ server, url: `http://${host}/` })
      })
    })
  }

  private async handle(id: string, host: string, req: IncomingMessage, res: ServerResponse) {
    const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }
    const plain = (status: number, extra = {}) => { res.writeHead(status, { ...headers, ...extra }); res.end() }
    // Refuses other host names, so a web page can't reach this server through DNS rebinding.
    if (req.headers.host !== host) return plain(403)
    if (req.method !== 'GET' && req.method !== 'HEAD') return plain(405, { Allow: 'GET, HEAD' })
    const [rawPath = '/', query] = (req.url ?? '/').split('?', 2)
    let path: string
    try { path = decodeURIComponent(rawPath) } catch { return plain(400) }

    const root = this.siteDir(id)
    let status = 200
    let hit = await resolveInside(root, path)
    if (hit && !hit.isFile) {
      const index = await resolveInside(root, `${path}/index.html`)
      if (index?.isFile && !path.endsWith('/')) {
        const to = '/' + path.split('/').filter(Boolean).map(encodeURIComponent).join('/') + '/'
        return plain(302, { Location: query ? `${to}?${query}` : to })
      }
      hit = index
    }
    if (!hit?.isFile) hit = await resolveInside(root, `${path.replace(/\/+$/, '')}.html`)
    if (!hit?.isFile) { status = 404; hit = await resolveInside(root, '404.html') }
    if (!hit?.isFile) {
      res.writeHead(404, { ...headers, 'Content-Type': MIME['.html'] })
      return void res.end(req.method === 'HEAD' ? undefined : EMPTY)
    }
    res.writeHead(status, { ...headers, 'Content-Type': mimeType(hit.path), 'Content-Length': hit.size })
    if (req.method === 'HEAD') return void res.end()
    // A file shortened mid-read (site being rebuilt) must drop the connection, not crash.
    createReadStream(hit.path, { end: Math.max(0, hit.size - 1) }).on('error', () => res.destroy()).pipe(res)
  }

  async close(id: string) {
    const entry = this.servers.get(id)
    this.servers.delete(id)
    const s = await entry?.catch(() => null)
    if (!s) return
    s.server.closeAllConnections()
    await new Promise((r) => s.server.close(r))
  }
  async closeAll() { await Promise.all([...this.servers.keys()].map((id) => this.close(id))) }
}
