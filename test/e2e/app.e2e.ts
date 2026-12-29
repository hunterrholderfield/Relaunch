import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { startMockAnthropic, type MockAnthropic } from '../helpers/mock-anthropic'
import { mockChatGptAuth } from '../helpers/mock-chatgpt-auth'
import { startMockOpenAi, type MockOpenAi } from '../helpers/mock-openai'
import { OLD_SITE, serve } from '../helpers/serve'

/** The real built app, start to finish. Only the outside world (Anthropic, Vercel, DNS) is pretended. Needs `npm run build` and a display. */
let app: ElectronApplication, page: Page, mock: MockAnthropic, old: Awaited<ReturnType<typeof serve>>, home: string, auth: ReturnType<typeof mockChatGptAuth>, authServer: Server, openai: MockOpenAi
const shots = process.env.E2E_SHOTS
const shot = async (name: string) => { if (shots) await page.screenshot({ path: join(shots, `${name}.png`) }) }
const problems: string[] = []

beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), 'curbpeal-e2e-'))
  mock = await startMockAnthropic()
  old = await serve(OLD_SITE)
  // Stands in for a signed-out Claude Code. The app must never start its login.
  await writeFile(join(home, 'claude'), `#!${process.execPath}
const fs = require('fs'), a = process.argv.slice(2).join(' ')
fs.appendFileSync(${JSON.stringify(join(home, 'claude-calls'))}, a + '\\n')
if (a === '--version') console.log('2.1.358 (Claude Code)')
if (a === 'auth status') console.log(JSON.stringify({ loggedIn: false }))
`, { mode: 0o755 })
  // OpenAI's sign-in and the browser a person would use for it.
  auth = mockChatGptAuth()
  openai = await startMockOpenAi(true)
  authServer = createServer(async (req, res) => {
    let raw = ''
    for await (const c of req) raw += c
    const { open, url, init } = JSON.parse(raw)
    if (open) { await new Promise(r => setTimeout(r, 1000)); await auth.browser(open); return void res.end() }
    const r = await auth.fetch(url, init)
    res.writeHead(r.status, { 'content-type': 'application/json' }).end(await r.text())
  })
  await new Promise<void>(r => authServer.listen(0, '127.0.0.1', r))
  const env: Record<string, string> = { ...process.env as Record<string, string>, ANTHROPIC_BASE_URL: mock.url, CURBPEAL_USER_DATA: join(home, 'data'), CURBPEAL_PROJECTS_DIR: join(home, 'projects'), CURBPEAL_CLAUDE_PATH: join(home, 'claude') }
  delete env.ANTHROPIC_API_KEY; delete env.OPENAI_API_KEY
  app = await _electron.launch({ args: ['--no-sandbox', process.cwd()], env })
  page = await app.firstWindow()
  page.on('pageerror', e => problems.push(String(e)))
  page.on('console', m => { if (m.type() === 'error') problems.push(m.text()) })
  await app.evaluate(({ shell }, { sourceIp, authUrl, openaiUrl }) => {
    const real = globalThis.fetch, json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } })
    const g = globalThis as any
    g.deploys = []; g.switched = false
    shell.openExternal = async url => { void real(authUrl, { method: 'POST', body: JSON.stringify({ open: url }) }) }
    globalThis.fetch = (async (input: any, init: any = {}) => {
      const u = new URL(typeof input === 'string' ? input : input.url ?? String(input)), method = init.method ?? 'GET'
      if (u.hostname === 'auth.openai.com') return real(authUrl, { method: 'POST', body: JSON.stringify({ url: u.href, init: { method, body: init.body } }) })
      if (u.hostname === 'api.openai.com') return real(u.href.replace('https://api.openai.com/v1', openaiUrl), init)
      if (u.hostname === 'api.vercel.com') {
        if (new Headers(init.headers).get('authorization') !== 'Bearer vercel-token') return json({ error: { code: 'forbidden', message: 'Not authorized' } }, 403)
        if (u.pathname === '/v2/user') return json({ user: { id: 'u' } })
        if (u.pathname.startsWith('/v9/projects/') && !u.pathname.includes('/domains/')) return method === 'GET' && !g.project ? json({ error: { code: 'not_found' } }, 404) : json(g.project ?? {})
        if (u.pathname === '/v11/projects') { g.project = { id: 'prj_1', name: JSON.parse(init.body).name }; return json(g.project) }
        if (u.pathname === '/v13/deployments') {
          const b = JSON.parse(init.body); g.uploaded ??= new Set()
          const missing = b.files.map((f: any) => f.sha).filter((s: string) => !g.uploaded.has(s))
          if (missing.length) return json({ error: { code: 'missing_files', message: 'Missing files', missing } }, 400)
          g.deploys.push(b.files.map((f: any) => f.file))
          return json({ id: 'dpl_1', url: 'one-off.vercel.app', readyState: 'READY', aliasAssigned: 1, alias: [`${g.project.name}.vercel.app`] })
        }
        if (u.pathname === '/v2/files') { g.uploaded.add(new Headers(init.headers).get('x-vercel-digest')); return json({}) }
        if (u.pathname.includes('/domains/') && u.pathname.startsWith('/v9')) return json({ error: { code: 'not_found' } }, 404)
        if (u.pathname.endsWith('/domains')) return json({ name: JSON.parse(init.body).name, verified: true })
        if (u.pathname.startsWith('/v6/domains/')) return json({ misconfigured: true, recommendedIPv4: [{ rank: 1, value: ['216.198.79.1'] }], recommendedCNAME: [{ rank: 1, value: 'abc.vercel-dns-017.com.' }] })
        return json({ error: { message: `unmocked ${method} ${u.pathname}` } }, 500)
      }
      if (u.hostname === 'cloudflare-dns.com' || u.hostname === 'dns.google') {
        const key = `${u.searchParams.get('type')} ${u.searchParams.get('name')}`, d = 'riverside-example.com'
        const zone: Record<string, [number, string]> = { [`NS ${d}`]: [2, 'ns01.domaincontrol.com.'], [`A ${d}`]: [1, g.switched ? '216.198.79.1' : sourceIp], [`MX ${d}`]: [15, '10 mail.riverside-example.com.'], [`TXT ${d}`]: [16, '"v=spf1 include:_spf.google.com ~all"'], [`CNAME www.${d}`]: [5, g.switched ? 'abc.vercel-dns-017.com.' : `${d}.`] }
        return json({ Status: 0, Answer: zone[key] ? [{ type: zone[key][0], data: zone[key][1], TTL: 3600 }] : [] })
      }
      return real(input, init)
    }) as typeof fetch
  }, { sourceIp: '203.0.113.9', authUrl: `http://127.0.0.1:${(authServer.address() as AddressInfo).port}/`, openaiUrl: openai.url })
}, 60_000)
afterAll(async () => {
  await app?.close(); await mock?.close(); await openai?.close(); authServer?.close(); await old?.close()
  await rm(home, { recursive: true, force: true })
})

it('goes from an old website to a live replacement', async () => {
  // ChatGPT sign-in happens in the browser, then the app is ready. Claude login is never offered.
  await page.getByRole('heading', { name: 'ChatGPT plan' }).waitFor()
  await shot('01-setup')
  expect(await page.getByText('not signed in. Relaunch cannot').count()).toBe(1)
  expect(await page.getByRole('button', { name: /Claude/ }).count()).toBe(0)
  await page.getByRole('button', { name: 'Continue with ChatGPT' }).click()
  await page.getByText('Your browser is opening').waitFor()
  await shot('01-signing-in')
  await page.locator('.setup').waitFor({ state: 'detached' })
  await shot('01-welcome')
  await page.getByRole('button', { name: 'Got it' }).click()
  expect(await readFile(join(home, 'data', 'chatgpt.json'), 'utf8')).not.toMatch(/plan-|refresh-/)

  await page.getByLabel('What website are we replacing?').fill(old.url)
  await page.getByRole('button', { name: 'Continue' }).click()
  await page.locator('.model').first().waitFor()
  expect(await readFile(join(home, 'claude-calls'), 'utf8')).not.toMatch(/login/)
  await shot('02-new-signed-in')
  // This run uses a key instead: a wrong one is explained, a good one is accepted.
  await page.getByRole('radio', { name: 'Claude API' }).check()
  await page.getByLabel('API key').fill('nope')
  await page.getByRole('button', { name: 'Check and save' }).click()
  await page.locator('.setup .field-error').waitFor()
  await shot('02-key')
  await page.getByLabel('API key').fill('sk-ant-test')
  await page.getByRole('button', { name: 'Check and save' }).click()
  await page.locator('.setup').waitFor({ state: 'detached' })
  await page.getByText('Claude Opus 5.6').first().waitFor()
  await shot('02-new')
  const pause = page.getByLabel('Pause after the plan so I can edit it')
  if (!await pause.isChecked()) await pause.click({ force: true })
  await page.getByRole('button', { name: 'Start', exact: true }).click()

  const approve = page.getByRole('button', { name: /Approve and build/ })
  await approve.waitFor({ timeout: 60_000 })
  await shot('03-plan')
  const rail = page.getByRole('navigation', { name: 'Stages' })
  await rail.getByRole('button', { name: /Capture/ }).click(); await page.waitForTimeout(400); await shot('04-capture')
  await rail.getByRole('button', { name: /Review/ }).click(); await page.waitForTimeout(400); await shot('05-review')
  await rail.getByRole('button', { name: /Plan/ }).click()
  await approve.click()
  await page.locator('iframe').waitFor({ timeout: 60_000 })
  await page.frameLocator('iframe').locator('h1').first().waitFor()
  await rail.getByRole('button', { name: /Build/ }).click()
  await expect.poll(async () => (await readProject()).stages.build.status, { timeout: 40_000 }).toBe('done')
  await page.waitForTimeout(500); await shot('06-build')

  const box = page.locator('textarea').last()
  await box.fill('Make the phone number bigger')
  await box.press('Enter')
  await expect.poll(async () => (await readProject()).versions.length, { timeout: 30_000 }).toBe(2)
  await shot('07-revised')

  // Publish
  await rail.getByRole('button', { name: /Publish/ }).click()
  await page.getByRole('radio', { name: /Vercel/ }).check()
  await page.getByLabel(/Paste a Vercel token/).fill('vercel-token')
  await page.getByRole('button', { name: 'Check and save' }).click()
  await page.getByRole('button', { name: 'Publish preview' }).click()
  await page.getByText('The preview is online').waitFor({ timeout: 30_000 })
  await shot('08-published')

  // Go live
  await rail.getByRole('button', { name: /Go live/ }).click()
  await page.getByLabel('Domain', { exact: true }).fill('riverside-example.com')
  await page.getByRole('checkbox').check()
  await page.getByRole('button', { name: 'Prepare the domain' }).click()
  await page.getByText('216.198.79.1').first().waitFor({ timeout: 40_000 }).catch(async e => { await shot('09-failed'); throw e })
  await shot('09-dns')

  const project = await readProject()
  expect(project.golive.changes.filter((c: any) => c.record.type === 'MX').map((c: any) => c.action)).toEqual(['keep'])
  expect(project.golive.dnsProvider.name).toMatch(/GoDaddy/)
  expect(project.usage.costUsd).toBeGreaterThan(0)
  expect(project.deployment.preview).toBe(false)
  const deploys = await app.evaluate(() => (globalThis as any).deploys as string[][])
  expect(deploys).toHaveLength(2)
  expect(deploys[0]!.some(f => f.startsWith('proposal/'))).toBe(true)
  expect(deploys[1]!.some(f => /proposal/.test(f))).toBe(false)
  // No secret is ever written in the clear, and nothing went wrong on the way.
  expect(await readFile(join(home, 'data', 'settings.json'), 'utf8').catch(() => '')).not.toMatch(/sk-ant-test|vercel-token/)
  expect(mock.violations).toEqual([])
  expect(problems.filter(p => !/favicon/.test(p))).toEqual([])
}, 240_000)

async function readProject(): Promise<any> {
  const [dir] = await readdir(join(home, 'projects'))
  return JSON.parse(await readFile(join(home, 'projects', dir!, 'project.json'), 'utf8'))
}
