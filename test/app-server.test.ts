import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { PreviewServers } from '../src/main/app/server'

let root: string, servers: PreviewServers, port: number
/** Raw request: unlike fetch, it doesn't tidy up "..". */
const get = (path: string, headers = {}) => new Promise<{ status: number; body: string; headers: Record<string, unknown> }>((resolve, reject) =>
  request({ host: '127.0.0.1', port, path, headers }, (res) => {
    let body = ''
    res.on('data', (c) => { body += c }).on('end', () => resolve({ status: res.statusCode!, body, headers: res.headers }))
  }).on('error', reject).end())

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'curbpeal-'))
  const site = join(root, 'a/site')
  await mkdir(join(site, 'blog'), { recursive: true }); await mkdir(join(root, 'a/site-secret')); await mkdir(join(root, 'b/site'), { recursive: true })
  await writeFile(join(root, 'a/project.json'), 'SECRET'); await writeFile(join(root, 'a/site-secret/x.txt'), 'SECRET')
  for (const [f, t] of [['index.html', 'home'], ['about.html', 'about'], ['blog/index.html', 'blog'], ['style.css', 'css'], ['404.html', 'lost'], ['.env', 'SECRET'], ['empty.txt', '']]) await writeFile(join(site, f), t)
  await symlink(join(root, 'a/project.json'), join(site, 'link.txt')); await symlink(root, join(site, 'up'))
  servers = new PreviewServers((id) => join(root, id, 'site'))
  port = Number(new URL(await servers.url('a')).port)
})
afterAll(async () => { await servers.closeAll(); await rm(root, { recursive: true, force: true }) })

it('serves pages, clean URLs and types without caching', async () => {
  expect(await get('/')).toMatchObject({ status: 200, body: 'home', headers: { 'cache-control': 'no-store', 'content-type': 'text/html; charset=utf-8' } })
  for (const p of ['/about', '/about/', '/about.html', '/about?x=1']) expect((await get(p)).body).toBe('about')
  expect(await get('/blog')).toMatchObject({ status: 302, headers: { location: '/blog/' } })
  expect((await get('/blog/')).body).toBe('blog')
  expect((await get('/style.css')).headers['content-type']).toMatch('text/css')
  expect(await get('/empty.txt')).toMatchObject({ status: 200, body: '' })
  expect(await get('/nope')).toMatchObject({ status: 404, body: 'lost' })
})
it.each(['/../project.json', '/%2e%2e/project.json', '/..%2fproject.json', '/..%5cproject.json', '/blog/../../project.json', '/../site-secret/x.txt', '/link.txt', '/up/a/project.json', '/.env', '/%00', '//etc/passwd', '/C:/x'])(
  'does not leak through %s', async (p) => {
    const r = await get(p)
    expect(r.status).toBe(404)
    expect(r.body).toBe('lost')
  })
it('gives each project its own origin and refuses other host names', async () => {
  expect(new URL(await servers.url('b')).port).not.toBe(String(port))
  expect(await servers.url('a')).toBe(await servers.url('a'))
  expect((await get('/', { host: `evil.example:${port}` })).status).toBe(403)
})
