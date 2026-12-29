import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { JobContext, PublishDeps } from '../src/main/contracts'
import type { DnsLookup } from '../src/main/publish/dns'
import type { Capture, CapturedPage, DnsRecord, Plan, Project, Review, Settings } from '../src/shared/types'

export const page = (path: string, extra: Partial<CapturedPage> = {}): CapturedPage => ({
  url: `https://www.acme-plumbing.com${path}`, path, title: path, description: '', status: 200, headings: [], text: '', links: [], images: [], forms: [], embeds: [], jsonLd: [], ...extra,
})
export const capture = (pages: CapturedPage[]): Capture => ({
  url: 'https://www.acme-plumbing.com/', capturedAt: '2026-12-01T10:00:00Z', title: 'Acme', pages, assets: [], brand: { colors: [], fonts: [] },
  contact: { emails: [], phones: [], addresses: [], socials: [] }, metrics: { homeLoadMs: 5400, homeBytes: 6_400_000, https: true, mobileFriendly: false, brokenLinks: [] }, warnings: [],
})
const score = (n: number, note: string) => ({ score: n, note })
export const review: Review = {
  summary: '', business: { name: 'Acme Plumbing & Heating', industry: 'Plumbing', audience: 'Homeowners', offer: 'Repairs', goal: 'Calls' },
  scores: {
    design: score(48, 'Clear logo and colors; the layout dates from an earlier era of the web.'), content: score(66, 'Good detail about services, spread over many pages.'),
    mobile: score(31, 'Text and buttons are small on a phone.'), speed: score(42, 'Large photos slow the first visit.'), seo: score(55, 'Pages lack descriptions for Google.'),
    accessibility: score(50, 'Some text is hard to read against the background.'), conversion: score(38, 'The phone number is only on the contact page.'), trust: score(72, 'Real reviews and licence number are shown.'),
  },
  findings: [
    { title: 'The phone number takes three taps to find', detail: 'Most people looking for a plumber want to call right away.', impact: 'high', fix: 'A call button stays visible on every page.' },
    { title: 'Photos are larger than they need to be', detail: 'The home page downloads over 6 MB.', impact: 'medium', fix: 'Images are resized, so the page opens quickly even on mobile data.' },
    { title: 'Services are spread over nine pages', detail: 'Visitors have to guess which one fits.', impact: 'high', fix: 'One services page, grouped by the problem people have.' },
  ],
  keep: ['The blue van logo', 'Twenty-four real customer reviews', 'Same-day promise'], facts: [],
}
export const plan: Plan = {
  headline: 'A plumber you can reach in one tap, day or night.', strategy: 'Fewer pages, each answering one question.',
  design: { direction: '', colors: [{ name: 'Van blue', hex: '#1c5fd4', role: 'primary' }], fonts: { heading: 'Archivo', body: 'Inter', rationale: '' }, signature: '', imagery: '' },
  pages: [
    { file: 'index.html', title: 'Home', purpose: 'Say what Acme does and make calling easy.', replaces: ['/', '/home.html'], sections: [] },
    { file: 'services.html', title: 'Services', purpose: 'Help people find their problem and the price range.', replaces: ['/our-services/', '/drains.php', '/index.php?page_id=12', '/?page_id=14', '/services'], sections: [] },
    { file: 'contact.html', title: 'Contact', purpose: 'Phone, hours, map and a short form.', replaces: ['/contact-us.html', 'https://www.acme-plumbing.com/get-in-touch?utm_source=x'], sections: [] },
  ],
  improvements: [{ from: 'Nine service pages', to: 'One page, sorted by problem' }, { from: 'Phone number on one page', to: 'A call button everywhere' }],
  openQuestions: ['Do you still offer 24-hour callouts?', 'Which areas do you cover?'],
}
export const project = (patch: Partial<Project> = {}): Project => ({
  id: 'proj-1a2b3c4d5e6f', name: 'Acme', sourceUrl: 'https://www.acme-plumbing.com/', brief: '', engine: 'api', model: 'm', effort: 'high', pauseAfterPlan: true,
  createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-02T00:00:00Z', stages: {} as Project['stages'], usage: {} as Project['usage'], versions: [], currentVersion: 'v3', ...patch,
})
export const SITE: Record<string, string> = {
  'index.html': '<!doctype html><html><head><link rel="canonical" href="https://www.acme-plumbing.com/index.html"><link rel="stylesheet" href="css/main.css"></head><body><a href="services.html#drains">S</a><a href="tel:123">T</a><img src="img/a b.png" srcset="img/a%20b.png 1x, img/b.png 2x"></body></html>',
  'services.html': '<!doctype html><html><head></head><body><a href="index.html">H</a><a href="./contact.html?x=1">C</a></body></html>',
  'contact.html': '<!doctype html><html><head><meta name="robots" content="noindex"></head><body>Call</body></html>',
  'blog/index.html': '<!doctype html><html><head></head><body><a href="post.html">P</a><a href="../services.html">S</a></body></html>',
  'blog/post.html': '<!doctype html><html><head></head><body><a href="./">B</a></body></html>',
  '404.html': '<!doctype html><html><head></head><body>?</body></html>',
  'css/main.css': 'body{background:url(../img/b.png)}', 'img/a b.png': 'A', 'img/b.png': 'B',
  'robots.txt': 'User-agent: *\nAllow: /\nSitemap: https://acme-plumbing.com/sitemap.xml\n',
  '_redirects': '/* https://evil.example 301', 'vercel.json': '{"evil":true}',
}
export async function projectDir(extra: Record<string, string> = {}): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'curbpeal-test-'))
  const all: Record<string, string> = {
    ...Object.fromEntries(Object.entries(SITE).map(([k, v]) => [`site/${k}`, v])),
    'capture.json': JSON.stringify(capture([page('/'), page('/our-services/'), page('/our-services/boilers')])), 'review.json': JSON.stringify(review), 'plan.json': JSON.stringify(plan), ...extra,
  }
  for (const [p, d] of Object.entries(all)) { await mkdir(dirname(join(dir, p)), { recursive: true }); await writeFile(join(dir, p), d) }
  return dir
}
export function context(dir: string, p: Project, signal = new AbortController().signal): JobContext & { logs: string[] } {
  const logs: string[] = []
  return { project: p, dir, signal, logs, log: (_l, m) => { logs.push(m) }, stream() {}, addUsage() {}, siteChanged() {} }
}
export const settings: Settings = {
  projectsDir: '', defaultEngine: 'api', defaultModel: 'm', defaultEffort: 'high', pauseAfterPlan: true, defaultHost: 'vercel',
  agency: { name: 'North Studio', email: 'hello@north.example', phone: '+1 555 010 2030', website: 'north.example' },
}
export const deps = (fetchImpl: unknown, secrets: Partial<Record<string, string>> = { vercel: 'tok_v', netlify: 'tok_n' }, s: Partial<Settings> = {}): PublishDeps => ({
  getSecret: async k => secrets[k], getSettings: async () => ({ ...settings, ...s }), fetch: fetchImpl as typeof fetch,
})

export interface Call { method: string; path: string; query: Record<string, string>; body: any; headers: Headers }
/** Fake HTTP service. Routes are "METHOD /path/:param"; unknown requests fail the test. */
export function fakeHttp(routes: Record<string, (c: Call) => unknown>) {
  const calls: Call[] = []
  const impl = async (input: string | URL, init: RequestInit = {}) => {
    const u = new URL(String(input))
    const headers = new Headers(init.headers)
    const body = headers.get('content-type')?.includes('json') ? JSON.parse(String(init.body)) : init.body
    const c: Call = { method: init.method ?? 'GET', path: u.host.startsWith('api.') ? u.pathname : `${u.host}${u.pathname}`, query: Object.fromEntries(u.searchParams), body, headers }
    calls.push(c)
    const hit = Object.entries(routes).find(([k]) => {
      const [m, p] = k.split(' ') as [string, string]
      return m === c.method && new RegExp(`^${p.replace(/[.]/g, '\\.').replace(/:\w+/g, '[^/]+')}$`).test(c.path)
    })
    if (!hit) throw new Error(`unexpected ${c.method} ${c.path}`)
    const r = await hit[1](c)
    return r instanceof Response ? r : new Response(JSON.stringify(r), { status: 200 })
  }
  return { impl, calls }
}
export const status = (code: number, body: unknown = {}, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status: code, headers })

/** DNS answers from a mutable list of records of acme-plumbing.com. */
export function fakeDns(records: DnsRecord[], zone = 'acme-plumbing.com', signed = false): DnsLookup {
  const d: DnsLookup = {
    lookup: async (name, type) => records.filter(r => r.type === type && (r.name === '@' ? zone : `${r.name}.${zone}`) === name).map(({ value, ttl, priority }) => ({ value, ttl, priority })),
    authoritative: async () => d, signed: async () => signed,
  }
  return d
}
