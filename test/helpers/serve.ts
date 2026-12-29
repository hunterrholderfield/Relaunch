import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { readFile, stat } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { extname, join, normalize, resolve, sep } from 'node:path'

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json', '.xml': 'application/xml',
  '.txt': 'text/plain; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.ico': 'image/x-icon', '.pdf': 'application/pdf', '.woff2': 'font/woff2'
}
export const OLD_SITE = resolve(import.meta.dirname, '../fixtures/old-site')

/**
 * Serves a folder on 127.0.0.1. `handler` may answer a request itself by returning true.
 * `__ORIGIN__` in .xml and .txt files becomes the server's own origin.
 */
export async function serve(dir: string, handler?: (req: IncomingMessage, res: ServerResponse) => boolean): Promise<{ url: string; port: number; hits: string[]; close(): Promise<void> }> {
  const root = resolve(dir)
  const hits: string[] = []
  let origin = ''
  const server = createServer(async (req, res) => {
    hits.push(`${req.method} ${req.url}`)
    if (handler?.(req, res)) return
    try {
      let file = join(root, normalize(decodeURIComponent(new URL(req.url ?? '/', origin).pathname)))
      if (file !== root && !file.startsWith(root + sep)) throw new Error('outside')
      if ((await stat(file)).isDirectory()) file = join(file, 'index.html')
      let body = await readFile(file)
      const ext = extname(file).toLowerCase()
      if (ext === '.xml' || ext === '.txt') body = Buffer.from(body.toString().replaceAll('__ORIGIN__', origin))
      res.writeHead(200, { 'content-type': TYPES[ext] ?? 'application/octet-stream', 'content-length': body.length })
      res.end(req.method === 'HEAD' ? undefined : body)
    } catch {
      res.writeHead(404, { 'content-type': 'text/html' }).end('<h1>404 Not Found</h1>')
    }
  })
  await new Promise<void>((ok, bad) => server.once('error', bad).listen(0, '127.0.0.1', ok))
  const port = (server.address() as AddressInfo).port
  origin = `http://127.0.0.1:${port}`
  return { url: origin, port, hits, close: () => new Promise((ok) => { server.close(() => ok()); server.closeAllConnections() }) }
}
