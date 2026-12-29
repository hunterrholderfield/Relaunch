import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { SettingsStore } from '../src/main/app/settings'
import { Store, normaliseUrl } from '../src/main/app/store'
import type { NewProjectInput } from '../src/shared/types'

let root: string, store: Store
const input: NewProjectInput = { sourceUrl: 'www.Joes-Café.com', engine: 'api', model: 'claude-opus-5-6', effort: 'medium', pauseAfterPlan: true }
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'curbpeal-')); store = new Store(root) })
afterEach(() => rm(root, { recursive: true, force: true }))

describe('normaliseUrl', () => {
  it.each([
    ['example.com', 'https://example.com/'], [' HTTP://Example.com/a#b ', 'http://example.com/a'], ['//example.com', 'https://example.com/'],
    ['localhost:3000', 'http://localhost:3000/'], ['example.com:8080/x', 'https://example.com:8080/x'], ['https://u:p@example.com', 'https://example.com/']
  ])('%s', (a, b) => expect(normaliseUrl(a)).toBe(b))
  it.each(['', 'example', 'https://intranet/', 'ftp://example.com', 'javascript:alert(1)', 'file:///etc/passwd', 'two words.com', 'mailto:a@b.com', 'example.', '.com'])('rejects %j', (a) =>
    expect(() => normaliseUrl(a)).toThrow())
})

describe('Store', () => {
  it('creates, lists with a thumbnail, patches and survives foreign folders', async () => {
    const p = await store.create({ ...input, name: 'Joe’s Café & Grill' })
    expect(p.id).toMatch(/^joe-s-cafe-grill-[0-9a-f]{6}$/)
    await writeFile(join(store.dir(p.id), 'capture.json'), JSON.stringify({ pages: [{ path: '/', screenshotDesktop: 'capture/screens/home page.jpg' }] }))
    await mkdir(join(root, 'holiday-photos'))
    await mkdir(join(root, 'broken')); await writeFile(join(root, 'broken/project.json'), '{oops')
    await mkdir(join(root, 'copied')); await writeFile(join(root, 'copied/project.json'), JSON.stringify(p))
    const list = await store.list()
    expect(list).toHaveLength(1)
    expect(list[0]).toMatchObject({ stage: 'capture', status: 'idle', thumbnail: `curbpeal-media://${p.id}/capture/screens/home%20page.jpg` })
    const q = await store.patch(p.id, { name: 'New', effort: 'bogus' as never, sourceUrl: 'x' } as never)
    expect(q).toMatchObject({ name: 'New', effort: 'medium', sourceUrl: p.sourceUrl })
  })
  it('finds projects one folder deeper or under another name, as unzipping leaves them', async () => {
    const { rename } = await import('node:fs/promises')
    const a = await store.create({ ...input, name: 'Nested' }), b = await store.create({ ...input, name: 'Renamed' })
    await mkdir(join(root, 'Nested project.zip files'))
    await rename(join(root, a.id), join(root, 'Nested project.zip files', a.id))
    await rename(join(root, b.id), join(root, `${b.id} (1)`))
    const fresh = new Store(root)
    expect((await fresh.list()).map(p => p.name).sort()).toEqual(['Nested', 'Renamed'])
    expect(fresh.dir(a.id)).toBe(join(root, 'Nested project.zip files', a.id))
    expect((await fresh.patch(b.id, { name: 'Found' })).name).toBe('Found')
    expect(JSON.parse(await readFile(join(root, `${b.id} (1)`, 'project.json'), 'utf8')).name).toBe('Found')
  })
  it('serialises concurrent updates', async () => {
    const { id } = await store.create(input)
    await Promise.all(Array.from({ length: 30 }, () => store.update(id, (p) => { p.usage.inputTokens++ })))
    expect((await store.get(id)).usage.inputTokens).toBe(30)
  })
  it('refuses ids that are paths', async () => {
    for (const id of ['../x', '..', '/etc', 'a/b', 'a\\b', '']) expect(() => store.dir(id)).toThrow(/found/)
  })
  it('skips damaged log lines', async () => {
    const { id } = await store.create(input)
    await store.appendLog(id, { at: '', stage: 'build', level: 'info', message: 'a' })
    await writeFile(join(store.dir(id), 'log.jsonl'), '{"half', { flag: 'a' })
    expect(await store.log(id)).toHaveLength(1)
  })
  it('keeps versions, restores them, and never copies symlinks', async () => {
    const { id } = await store.create(input)
    const site = store.siteDir(id)
    await mkdir(site); await writeFile(join(site, 'index.html'), 'one'); await symlink('/etc/passwd', join(site, 'leak.txt'))
    const v1 = await store.createVersion(id, 'First')
    await expect(readFile(join(store.dir(id), 'versions/v1/leak.txt'))).rejects.toThrow()
    await writeFile(join(site, 'index.html'), 'two'); await writeFile(join(site, 'about.html'), 'x')
    const v2 = await store.createVersion(id, 'Second')
    expect([v1.id, v2.id, v2.pages]).toEqual(['v1', 'v2', ['about.html', 'index.html']])
    expect((await store.restoreVersion(id, 'v1')).currentVersion).toBe('v1')
    expect(await readFile(join(site, 'index.html'), 'utf8')).toBe('one')
    await expect(readFile(join(site, 'about.html'))).rejects.toThrow()
    await expect(store.restoreVersion(id, '../../x')).rejects.toThrow(/missing/)
  })
  it('recovers from a crash in the middle of a rebuild', async () => {
    const { id } = await store.create(input)
    const site = store.siteDir(id)
    await mkdir(site); await writeFile(join(site, 'index.html'), 'good')
    await store.createVersion(id, 'First')
    await store.update(id, (p) => { p.stages.build = { status: 'running' } })
    await store.snapshotSite(id)
    await writeFile(join(site, 'index.html'), 'half')
    const next = new Store(root)
    await next.recover()
    expect((await next.get(id)).stages.build).toMatchObject({ status: 'error', error: 'Interrupted when the app closed' })
    expect(await readFile(join(site, 'index.html'), 'utf8')).toBe('good')
  })
  it('keeps the new site if the crash came after its version was saved', async () => {
    const { id } = await store.create(input)
    const site = store.siteDir(id)
    await mkdir(site)
    await store.snapshotSite(id)
    await writeFile(join(site, 'index.html'), 'new')
    await store.createVersion(id, 'First')
    await store.recover()
    expect(await readFile(join(site, 'index.html'), 'utf8')).toBe('new')
  })
})

describe('SettingsStore', () => {
  const make = (available: boolean, env = {}) => new SettingsStore({
    file: join(root, 'settings.json'), secretsFile: join(root, 'secrets.json'), defaultProjectsDir: '/p', env,
    box: { available: () => available, encrypt: (t) => Buffer.from([...t].reverse().join('')), decrypt: (b) => [...b.toString()].reverse().join('') },
    verify: async (_k, v) => { if (v === 'bad') throw new Error('Not accepted') }, tools: async () => ({ claudeCode: { found: false }, chatgpt: { signedIn: false }, npxFound: false })
  })
  it('stores secrets encrypted, verifies first, and shows only whether they are set', async () => {
    const s = make(true); await s.load()
    await s.setSecret('vercel', ' token ')
    await expect(s.setSecret('vercel', 'bad')).rejects.toThrow('Not accepted')
    expect(await readFile(join(root, 'secrets.json'), 'utf8')).not.toContain('token')
    const t = make(true); await t.load()
    expect(t.secret('vercel')).toBe('token')
    expect(JSON.stringify(await t.view())).not.toContain('token')
    await t.setSecret('vercel', '')
    expect((await t.view()).secrets.vercel).toBe(false)
  })
  it('keeps secrets for the session only without a keychain, and falls back to the environment', async () => {
    const s = make(false, { ANTHROPIC_API_KEY: 'env' }); await s.load()
    expect(s.secret('anthropic')).toBe('env')
    await s.setSecret('anthropic', 'mine')
    expect(s.secret('anthropic')).toBe('mine')
    expect(await readFile(join(root, 'secrets.json'), 'utf8')).toBe('{}')
  })
  it('saves only known, valid settings', async () => {
    const s = make(true); await s.load()
    await s.save({ defaultHost: 'netlify', defaultEffort: 'zzz', projectsDir: '/evil', agency: { name: 'A' } } as never)
    const t = make(true); await t.load()
    expect(t.get()).toMatchObject({ defaultHost: 'netlify', defaultEffort: 'medium', projectsDir: '/p', agency: { name: 'A', email: '' } })
  })
})
