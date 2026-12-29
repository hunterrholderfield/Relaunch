import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { isolatedEnv, type RunNpx } from '../src/main/publish/cloudflare'
import { makePublisher, siteName } from '../src/main/publish/index'
import type { Deployment } from '../src/shared/types'
import { context, deps, fakeDns, fakeHttp, project, projectDir, status } from './publish-helpers'

const sleep = async () => {}
const internals = { sleep, dns: fakeDns([]), npxFound: async () => true, now: () => new Date('2026-12-28T12:00:00Z') }
const sha = (b: string | Uint8Array) => createHash('sha1').update(b).digest('hex')
const NAME = 'acme-plumbing-concept-4d5e6f'
const existing: Deployment = { host: 'vercel', url: 'https://x.vercel.app', siteId: 'prj_1', versionId: 'v1', publishedAt: '', preview: true }

describe('Vercel', () => {
  it('creates a public project, uploads only what is missing, and returns the stable address', async () => {
    let posts = 0
    const { impl, calls } = fakeHttp({
      'GET /v9/projects/:id': () => status(404, { error: { code: 'not_found', message: 'x' } }),
      'POST /v11/projects': c => ({ id: 'prj_1', name: c.body.name }),
      'PATCH /v9/projects/:id': () => ({}),
      'POST /v13/deployments': c => posts++ ? { id: 'dpl_1', url: 'one-off.vercel.app', readyState: 'QUEUED', aliasAssigned: false }
        : status(400, { error: { code: 'missing_files', message: 'Missing files', missing: c.body.files.slice(0, 2).map((f: any) => f.sha) } }),
      'POST /v2/files': c => (sha(c.body) === c.headers.get('x-vercel-digest') ? { urls: [] } : status(400)),
      'GET /v13/deployments/dpl_1': () => ({ id: 'dpl_1', url: 'one-off.vercel.app', readyState: 'READY', aliasAssigned: true, alias: [`${NAME}-team.vercel.app`, `${NAME}.vercel.app`] }),
    })
    const dir = await projectDir()
    const ctx = context(dir, project())
    const d = await makePublisher(deps(impl, undefined, { vercelTeamId: 'team_9' }), internals).deploy(ctx, { host: 'vercel', includeProposal: true, ribbon: true })
    expect(d).toEqual({ host: 'vercel', url: `https://${NAME}.vercel.app`, proposalUrl: `https://${NAME}.vercel.app/proposal/`, siteId: 'prj_1', teamId: 'team_9', versionId: 'v3', publishedAt: '2026-12-28T12:00:00.000Z', preview: true })
    expect(calls.find(c => c.path === '/v11/projects')!.body).toEqual({ name: NAME, ssoProtection: null })
    expect(calls.find(c => c.method === 'PATCH')!.body).toEqual({ ssoProtection: null })
    const dep = calls.filter(c => c.path === '/v13/deployments')
    expect(dep).toHaveLength(2)
    expect(dep[0]!.query).toMatchObject({ skipAutoDetectionConfirmation: '1', teamId: 'team_9' })
    expect(dep[0]!.body).toMatchObject({ project: 'prj_1', target: 'production', projectSettings: { framework: null } })
    expect(dep[0]!.body.files.map((f: any) => f.file)).toEqual(expect.arrayContaining(['index.html', 'vercel.json', 'proposal/index.html', 'img/a b.png']))
    expect(calls.filter(c => c.path === '/v2/files')).toHaveLength(2)
    expect(calls.every(c => c.headers.get('authorization') === 'Bearer tok_v' && c.headers.get('user-agent') === 'Relaunch-App')).toBe(true)
    expect(ctx.logs.join(' ')).toContain('non-commercial')
  })

  it('reuses the project when publishing again', async () => {
    const { impl, calls } = fakeHttp({
      'GET /v9/projects/prj_1': () => ({ id: 'prj_1', name: NAME }), 'PATCH /v9/projects/prj_1': () => ({}),
      'POST /v13/deployments': () => ({ id: 'd', url: 'u.vercel.app', readyState: 'READY', aliasAssigned: true, alias: [`${NAME}.vercel.app`] }),
    })
    const d = await makePublisher(deps(impl), internals).deploy(context(await projectDir(), project({ deployment: existing })), { host: 'vercel', includeProposal: false, ribbon: true })
    expect(d.siteId).toBe('prj_1')
    expect(d.proposalUrl).toBeUndefined()
    expect(calls.some(c => c.path === '/v11/projects')).toBe(false)
  })

  it('retries when busy, honouring Retry-After, and explains a bad token', async () => {
    let n = 0
    const waits: number[] = []
    const { impl } = fakeHttp({ 'GET /v2/user': () => n++ ? { user: {} } : status(429, {}, { 'retry-after': '7' }) })
    const p = makePublisher(deps(impl), { ...internals, sleep: async ms => { waits.push(ms) } })
    await p.verifyToken('vercel', 'tok')
    expect(waits).toEqual([7000])
    const bad = fakeHttp({ 'GET /v2/user': () => status(403, { error: { code: 'forbidden', message: 'Not authorized' } }), 'GET /api/v1/user': () => status(401, { code: 401, message: 'Access Denied' }) })
    await expect(makePublisher(deps(bad.impl), internals).verifyToken('vercel', 'x')).rejects.toThrow('may be expired')
    await expect(makePublisher(deps(bad.impl), internals).verifyToken('netlify', 'x')).rejects.toThrow('Netlify did not accept your token')
  })

  it('reports a failed build and a plan limit in plain words', async () => {
    const base = { 'GET /v9/projects/prj_1': () => ({ id: 'prj_1', name: NAME }), 'PATCH /v9/projects/prj_1': () => ({}) }
    const run = async (r: () => unknown) => makePublisher(deps(fakeHttp({ ...base, 'POST /v13/deployments': r }).impl), internals)
      .deploy(context(await projectDir(), project({ deployment: existing })), { host: 'vercel', includeProposal: false, ribbon: true })
    await expect(run(() => ({ id: 'd', readyState: 'ERROR', errorMessage: 'Too big' }))).rejects.toThrow('could not publish the site. It says: Too big')
    await expect(run(() => status(402, { error: { code: 'payment_required', message: 'Limit reached' } }))).rejects.toThrow('plan does not allow this, or it has reached its limit')
  })

  it('stops when cancelled', async () => {
    const c = new AbortController()
    const { impl, calls } = fakeHttp({ 'GET /v9/projects/:id': () => { c.abort(); return status(404) } })
    await expect(makePublisher(deps(impl), internals).deploy(context(await projectDir(), project(), c.signal), { host: 'vercel', includeProposal: false, ribbon: true })).rejects.toThrow('Stopped')
    expect(calls).toHaveLength(1)
  })
})

describe('Netlify', () => {
  it('picks another name when taken, sends a digest, uploads what is asked and waits', async () => {
    let made = 0, polls = 0
    const { impl, calls } = fakeHttp({
      'POST /api/v1/sites': c => made++ ? { id: 's1', name: c.body.name } : status(422, { errors: { name: ['must be unique'] } }),
      'POST /api/v1/sites/s1/deploys': () => ({ id: 'd1', state: 'preparing' }),
      'GET /api/v1/deploys/d1': () => polls++ ? { id: 'd1', state: 'ready' } : { id: 'd1', state: 'prepared', required: [sha('A')] },
      'PUT /api/v1/deploys/d1/files/img/a%20b.png': () => ({}),
    })
    const d = await makePublisher(deps(impl), internals).deploy(context(await projectDir(), project()), { host: 'netlify', includeProposal: false, ribbon: true })
    const names = calls.filter(c => c.path === '/api/v1/sites').map(c => c.body.name)
    expect(names[0]).toBe(NAME)
    expect(names[1]).toMatch(new RegExp(`^${NAME}-[0-9a-f]{6}$`))
    expect(d).toMatchObject({ host: 'netlify', siteId: 's1', url: `https://${names[1]}.netlify.app`, preview: true })
    const digest = calls.find(c => c.path.endsWith('/deploys'))!.body.files
    expect(digest['/img/a b.png']).toBe(sha('A'))
    expect(Object.keys(digest)).toEqual(expect.arrayContaining(['/_headers', '/robots.txt', '/index.html']))
    const put = calls.filter(c => c.method === 'PUT')
    expect(put).toHaveLength(1)
    expect(Buffer.from(put[0]!.body).toString()).toBe('A')
    expect(put[0]!.headers.get('content-type')).toBe('application/octet-stream')
  })
})

describe('temporary Cloudflare link', () => {
  const online = vi.fn(async () => new Response('ok')) as unknown as typeof fetch
  const p = (run: RunNpx) => makePublisher(deps(online), { ...internals, run })
  const go = async (run: RunNpx) => p(run).deploy(context(await projectDir(), project()), { host: 'cloudflare-temp', includeProposal: true, ribbon: true })

  it('runs a fixed command in a clean folder and reads the links back', async () => {
    let cwd = ''
    const d = await go(async (args, o) => {
      cwd = o.cwd
      expect(args).toEqual(['--yes', 'wrangler@latest', 'deploy', '--temporary'])
      expect(JSON.parse(readFileSync(join(o.cwd, 'wrangler.json'), 'utf8'))).toMatchObject({ name: NAME, assets: { directory: './site' } })
      expect(readFileSync(join(o.cwd, 'site/_headers'), 'utf8')).toContain('X-Robots-Tag: noindex')
      expect(existsSync(join(o.cwd, 'site/proposal/index.html'))).toBe(true)
      writeFileSync(o.env.WRANGLER_OUTPUT_FILE_PATH!, `{"type":"wrangler-session"}\n${JSON.stringify({ type: 'deploy', targets: [`https://${NAME}.swift-fox.workers.dev`] })}\n`)
      return { code: 0, output: '\u001b[32mTemporary account ready:\u001b[39m\n\tAccount: x (created)\n\tClaim within: 59 minutes\n\tClaim URL: https://dash.cloudflare.com/claim?t=abc\n' }
    })
    expect(d).toMatchObject({ host: 'cloudflare-temp', url: `https://${NAME}.swift-fox.workers.dev`, claimUrl: 'https://dash.cloudflare.com/claim?t=abc', proposalUrl: `https://${NAME}.swift-fox.workers.dev/proposal/` })
    const left = Date.parse(d.expiresAt!) - Date.now()
    expect(left).toBeGreaterThan(58 * 60_000)
    expect(left).toBeLessThanOrEqual(59 * 60_000)
    expect(existsSync(cwd)).toBe(false)
  })
  it('hides any existing Cloudflare sign-in from the tool', () => {
    const env = isolatedEnv({ PATH: '/bin', CLOUDFLARE_API_TOKEN: 's', CF_API_KEY: 's', WRANGLER_HOME: 'x', LANG: 'en' }, '/tmp/h', '/tmp/o')
    expect(Object.keys(env).filter(k => /^(CLOUDFLARE|CF)_/.test(k))).toEqual([])
    expect(env).toMatchObject({ HOME: '/tmp/h', USERPROFILE: '/tmp/h', LANG: 'en', CI: '1' })
    expect(env.XDG_CONFIG_HOME).toContain('h')
  })
  it('explains failures plainly', async () => {
    await expect(go(async () => ({ code: 1, output: '✘ [ERROR] You\'re already authenticated with Cloudflare, so' }))).rejects.toThrow('signed in to Cloudflare')
    await expect(go(async () => ({ code: 1, output: 'Wrangler requires at least Node.js v22' }))).rejects.toThrow('newer Node.js')
  })
})

describe('hosts', () => {
  it('says what is ready and why not', async () => {
    const h = await makePublisher(deps(fetch, { vercel: 't' }), { ...internals, npxFound: async () => false }).hosts()
    expect(h.map(x => [x.kind, x.ready])).toEqual([['vercel', true], ['netlify', false], ['cloudflare-temp', false]])
    expect(h.every(x => x.reason)).toBe(true)
  })
  it('makes safe site names from odd input', () => {
    expect(siteName(project({ sourceUrl: 'https://www.müller--bäckerei.de/', id: 'X_Y' }))).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/)
  })
})
