import { mkdir, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { cleanPath, prepareSite, readSite, type SiteFiles } from '../src/main/publish/prepare'
import { buildRedirects } from '../src/main/publish/redirects'
import { capture, page, plan, projectDir, SITE } from './publish-helpers'

const site = (o: Record<string, string> = SITE): SiteFiles => new Map(Object.entries(o).filter(([k]) => !['_redirects', 'vercel.json'].includes(k)).map(([k, v]) => [k, Buffer.from(v)]))
const text = (f: SiteFiles, p: string) => f.get(p)!.toString()

describe('preview output', () => {
  const input = site()
  const out = prepareSite(input, { host: 'vercel', mode: 'preview', ribbon: true, projectId: 'p1' })
  it('hides every page from search engines and labels it', () => {
    for (const p of ['index.html', 'contact.html', 'blog/post.html']) {
      expect(text(out, p)).toContain('<meta name="robots" content="noindex,nofollow">')
      expect(text(out, p)).toContain('Concept redesign, not the official website')
    }
    expect(text(out, 'robots.txt')).toMatch(/User-agent: \*\nDisallow: \/\n$/)
    expect(JSON.parse(text(out, 'vercel.json')).headers[0].headers).toContainEqual({ key: 'X-Robots-Tag', value: 'noindex, nofollow' })
    expect(text(out, 'index.html')).not.toContain('canonical')
    expect(out.has('.well-known/curbpeal.txt')).toBe(false)
  })
  it('does not change its input', () => { expect(text(input, 'index.html')).toBe(SITE['index.html']); expect(text(input, 'robots.txt')).toBe(SITE['robots.txt']) })
  it('leaves the ribbon out when asked', () => {
    expect(text(prepareSite(input, { host: 'netlify', mode: 'preview', ribbon: false, projectId: 'p' }), 'index.html')).not.toContain('Concept redesign')
  })
  it('writes _headers for the other hosts', () => {
    expect(text(prepareSite(input, { host: 'cloudflare-temp', mode: 'preview', projectId: 'p' }), '_headers')).toContain('/*\n  X-Content-Type-Options: nosniff')
  })
  it('makes links clean and safe at any depth', () => {
    expect(text(out, 'index.html')).toContain('href="/services#drains"')
    expect(text(out, 'index.html')).toContain('href="tel:123"')
    expect(text(out, 'index.html')).toContain('src="/img/a%20b.png" srcset="/img/a%20b.png 1x, /img/b.png 2x"')
    expect(text(out, 'services.html')).toContain('href="/contact?x=1"')
    expect(text(out, 'blog/index.html')).toContain('href="/blog/post"')
    expect(text(out, 'blog/index.html')).toContain('href="/services"')
    expect(text(out, 'blog/post.html')).toContain('href="/blog"')
  })
})

describe('live output', () => {
  const live = (host: 'vercel' | 'netlify') => prepareSite(site(), {
    host, mode: 'live', ribbon: true, projectId: 'p1', primaryHost: 'www.new-acme.com', ownHosts: ['acme-plumbing.com', 'www.acme-plumbing.com', 'new-acme.com'],
    redirects: [{ from: '/old(1)', query: [], to: '/services' }, { from: '/', query: [['page_id', '14']], to: '/services' }],
  })
  it('has no trace of the preview', () => {
    const all = [...live('vercel').values()].join('\n')
    expect(all).not.toMatch(/noindex|Concept redesign|Disallow: \//)
    expect([...live('netlify').values()].join('\n')).not.toMatch(/noindex|Concept redesign/)
  })
  it('moves canonical, robots and sitemap addresses to the new domain', () => {
    const out = live('vercel')
    expect(text(out, 'index.html')).toContain('rel="canonical" href="https://www.new-acme.com/"')
    expect(text(out, 'robots.txt')).toContain('Sitemap: https://www.new-acme.com/sitemap.xml')
    expect(text(out, 'sitemap.xml')).toContain('<loc>https://www.new-acme.com/blog/post</loc>')
    expect(text(out, 'sitemap.xml')).not.toContain('404')
    expect(text(out, '.well-known/curbpeal.txt')).toBe('curbpeal:p1\n')
  })
  it('writes redirects in each host\'s format', () => {
    expect(JSON.parse(text(live('vercel'), 'vercel.json'))).toMatchObject({
      cleanUrls: true, trailingSlash: false,
      redirects: [{ source: '/old\\(1\\)', destination: '/services', statusCode: 301 }, { source: '/', has: [{ type: 'query', key: 'page_id', value: { eq: '14' } }], destination: '/services', statusCode: 301 }],
    })
    expect(text(live('netlify'), '_redirects')).toBe('/old(1) /services 301\n/ page_id=14 /services 301!\n')
  })
})

describe('redirects', () => {
  const files = site()
  const rules = buildRedirects(files, plan, capture([page('/'), page('/our-services/'), page('/our-services/boilers'), page('/contact.aspx'), page('/random'), page('/gone', { status: 404 }), page('/services/')]))
  const to = (from: string, q = '') => rules.find(r => r.from === from && new URLSearchParams(r.query).toString() === q)?.to
  it('sends old addresses to their new page', () => {
    expect(to('/our-services')).toBe('/services')
    expect(to('/drains.php')).toBe('/services')
    expect(to('/contact-us.html')).toBe('/contact')
    expect(to('/contact-us')).toBe('/contact') // hosts strip .html before our rules run
    expect(to('/get-in-touch')).toBe('/contact') // tracking parameters ignored
    expect(to('/home')).toBe('/')
  })
  it('handles query-style addresses without hijacking the page itself', () => {
    expect(to('/index.php', 'page_id=12')).toBe('/services')
    expect(to('/', 'page_id=14')).toBe('/services')
    expect(to('/')).toBeUndefined()
  })
  it('finds a sensible page for old pages the plan forgot', () => {
    expect(to('/our-services/boilers')).toBe('/services')
    expect(to('/contact.aspx')).toBe('/contact')
    expect(to('/random')).toBe('/')
    expect(to('/gone')).toBeUndefined()
  })
  it('never shadows a real file, chains or loops', () => {
    const pages = new Set([...files.keys()].map(cleanPath))
    for (const r of rules) {
      if (!r.query.length) expect(pages.has(r.from)).toBe(false)
      expect(pages.has(r.to)).toBe(true)
      expect(r.from).not.toBe(r.to)
    }
  })
  it('breaks loops made of query rules', () => {
    const p = { ...plan, pages: [{ ...plan.pages[1]!, replaces: ['/contact?a=1'] }, { ...plan.pages[2]!, replaces: ['/services?a=1'] }] }
    expect(buildRedirects(files, p, undefined)).toEqual([])
  })
})

describe('reading the site', () => {
  it('ignores host config written by the model and symlinks out of the folder', async () => {
    const dir = await projectDir()
    await writeFile(join(dir, 'secret.txt'), 'secret')
    await mkdir(join(dir, 'site/.git'))
    await writeFile(join(dir, 'site/.git/config'), 'x')
    await symlink(join(dir, 'secret.txt'), join(dir, 'site/leak.txt')).catch(() => {})
    const files = await readSite(join(dir, 'site'))
    expect([...files.keys()].filter(k => /leak|_redirects|vercel\.json|\.git/.test(k))).toEqual([])
    expect(files.has('blog/post.html')).toBe(true)
  })
  it('says so when nothing is built', async () => { await expect(readSite('/nonexistent-folder')).rejects.toThrow('Build the site first') })
})
