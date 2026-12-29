import { describe, expect, it } from 'vitest'
import { createDns, identifyProvider, isCloudflareAddress, snapshot } from '../src/main/publish/dns'
import { computeChanges, parseDomain } from '../src/main/publish/golive'
import type { RequiredRecord } from '../src/main/publish/host'
import { makePublisher } from '../src/main/publish/index'
import type { DnsRecord, Project } from '../src/shared/types'
import { context, deps, fakeDns, fakeHttp, project, projectDir, status } from './publish-helpers'

const Z = 'acme-plumbing.com'
const OLD = '203.0.113.9'
const base = (): DnsRecord[] => [
  { type: 'NS', name: '@', value: 'ns01.domaincontrol.com' }, { type: 'A', name: '@', value: OLD, ttl: 14400 }, { type: 'A', name: '@', value: '203.0.113.10', ttl: 600 },
  { type: 'AAAA', name: '@', value: '2001:db8::1' }, { type: 'CNAME', name: 'www', value: Z },
  { type: 'MX', name: '@', value: 'aspmx.l.google.com', priority: 1 }, { type: 'TXT', name: '@', value: 'v=spf1 include:_spf.google.com ~all' },
  { type: 'TXT', name: '_dmarc', value: 'v=DMARC1; p=none' }, { type: 'TXT', name: 'google._domainkey', value: 'v=DKIM1; p=abc' }, { type: 'CNAME', name: 'shop', value: 'shops.myshopify.com' },
]
const need: RequiredRecord[] = [{ type: 'CNAME', fqdn: `www.${Z}`, value: 'abc.vercel-dns-017.com', why: 'w' }, { type: 'A', fqdn: Z, value: '216.198.79.1', why: 'a' }]
const run = (current: DnsRecord[], required = need, domain = Z, ns = ['ns01.domaincontrol.com'], signed = false) =>
  computeChanges({ target: parseDomain(domain), current, required, provider: identifyProvider(ns), signed, hostName: 'Vercel' })
const brief = (c: ReturnType<typeof run>['changes']) => c.filter(x => x.action !== 'keep').map(x => `${x.action} ${x.record.type} ${x.record.name} ${x.record.value}${x.previous ? ` <- ${x.previous.type} ${x.previous.value}` : ''}`)

describe('domain input', () => {
  it('normalises to the domain, and supports a subdomain', () => {
    expect(parseDomain(' https://www.Example.co.uk/about?x=1 ')).toEqual({ zone: 'example.co.uk', domain: 'example.co.uk', names: ['www.example.co.uk', 'example.co.uk'] })
    expect(parseDomain('shop.example.com')).toEqual({ zone: 'example.com', domain: 'shop.example.com', names: ['shop.example.com'] })
  })
  it('refuses things that are not the business\'s own domain', () => {
    for (const bad of ['', 'localhost', '10.0.0.1', 'hello world']) expect(() => parseDomain(bad)).toThrow('is not a web domain')
    expect(() => parseDomain('acme.vercel.app')).toThrow('needs a domain of its own')
  })
})

describe('DNS changes', () => {
  it('replaces the website records, removes conflicts and keeps email', () => {
    const { changes, warnings } = run(base())
    expect(brief(changes)).toEqual([
      `replace CNAME www abc.vercel-dns-017.com <- CNAME ${Z}`, `replace A @ 216.198.79.1 <- A ${OLD}`, 'remove A @ 203.0.113.10', 'remove AAAA @ 2001:db8::1',
    ])
    const kept = changes.filter(c => c.action === 'keep').map(c => `${c.record.type} ${c.record.name}`)
    expect(kept).toEqual(expect.arrayContaining(['MX @', 'TXT @', 'TXT _dmarc', 'TXT google._domainkey', 'CNAME shop', 'NS @']))
    expect(warnings.join('\n')).toMatch(/lower their TTL to 300[\s\S]*shop\.acme-plumbing\.com[\s\S]*Cancel the old website hosting only after/)
    expect(changes.length).toBe(base().length)
  })
  it('protects email that shares the old web server', () => {
    const cur: DnsRecord[] = [{ type: 'A', name: '@', value: OLD }, { type: 'MX', name: '@', value: Z, priority: 0 }, { type: 'CNAME', name: 'ftp', value: Z }, { type: 'TXT', name: '@', value: 'v=spf1 a mx ~all' }]
    const { changes, warnings } = run(cur)
    expect(brief(changes)).toEqual(expect.arrayContaining([`add A mail ${OLD}`, `replace MX @ mail.${Z} <- MX ${Z}`, `replace A ftp ${OLD} <- CNAME ${Z}`]))
    expect(warnings.join('\n')).toContain(`ip4:${OLD}`)
    expect(warnings.join('\n')).toContain('Make the mail changes first')
  })
  it('keeps mail.domain working when it is an alias of the website', () => {
    const { changes } = run([{ type: 'A', name: '@', value: OLD }, { type: 'MX', name: '@', value: `mail.${Z}`, priority: 5 }, { type: 'CNAME', name: 'mail', value: Z }])
    expect(brief(changes)).toContain(`replace A mail ${OLD} <- CNAME ${Z}`)
    expect(changes.find(c => c.record.type === 'MX')!.action).toBe('keep')
  })
  it('does not give out a proxy address as the old mail server', () => {
    const { changes, warnings } = run([{ type: 'A', name: '@', value: '104.21.5.5' }, { type: 'MX', name: '@', value: Z, priority: 0 }], need, Z, ['kim.ns.cloudflare.com'])
    expect(brief(changes).some(c => c.includes('MX') || c.includes('mail'))).toBe(false)
    expect(warnings.join('\n')).toMatch(/Do not switch until email has its own address[\s\S]*DNS only/)
  })
  it('allows the certificate company only when CAA blocks it', () => {
    expect(brief(run([{ type: 'CAA', name: '@', value: '0 issue "digicert.com"' }]).changes)).toContain('add CAA @ 0 issue "letsencrypt.org"')
    expect(brief(run([{ type: 'CAA', name: '@', value: '0 issue "letsencrypt.org"' }]).changes).join()).not.toContain('CAA')
    expect(brief(run([]).changes).join()).not.toContain('CAA')
  })
  it('warns about CNAME at the root, DNSSEC and builder-run DNS', () => {
    const w = run([{ type: 'CNAME', name: '@', value: 'x.wixdns.net' }], need, Z, ['ns1.wixdns.net'], true).warnings.join('\n')
    expect(w).toMatch(/uses a CNAME/); expect(w).toMatch(/run by Wix/); expect(w).toMatch(/DNSSEC/)
  })
  it('only touches the subdomain when that is the target', () => {
    const { changes } = run(base(), [{ type: 'CNAME', fqdn: `new.${Z}`, value: 'abc.vercel-dns-017.com', why: '' }], `new.${Z}`)
    expect(brief(changes)).toEqual(['add CNAME new abc.vercel-dns-017.com'])
  })
  it('marks records that are already right', () => {
    const { changes } = run([{ type: 'A', name: '@', value: '216.198.79.1' }, { type: 'CNAME', name: 'www', value: 'abc.vercel-dns-017.com.' }])
    expect(brief(changes)).toEqual([])
  })
})

describe('DNS lookups', () => {
  it('snapshots root, www, mail names, and collapses a wildcard', async () => {
    const wild: DnsRecord = { type: 'A', name: '*', value: OLD }
    const dns = fakeDns(base())
    const inner = dns.lookup
    dns.lookup = async (n, t) => { const r = await inner(n, t); return !r.length && t === 'A' && n !== Z && n !== `www.${Z}` && !n.startsWith('shop.') ? [{ value: OLD }] : r }
    const got = await snapshot(dns, Z)
    expect(got.filter(r => r.value === OLD).map(r => r.name)).toEqual(['@', '*'])
    expect(got).toEqual(expect.arrayContaining([wild, ...base().map(r => expect.objectContaining({ type: r.type, name: r.name, value: r.value }))]))
  })
  it('fails loudly instead of reporting "no records" when DNS is unreachable', async () => {
    const dns = fakeDns(base())
    dns.lookup = async () => { throw new Error('down') }
    await expect(snapshot(dns, Z)).rejects.toThrow('down')
  })
  it('reads DNS-over-HTTPS answers', async () => {
    const answers: Record<string, unknown> = { MX: [{ type: 15, data: '10 Mail.Acme.com.', TTL: 300 }], TXT: [{ type: 16, data: '"v=spf1 " "-all"', TTL: 60 }], CAA: [{ type: 257, data: '\\# 22 00 05 69 73 73 75 65 6c 65 74 73 65 6e 63 72 79 70 74 2e 6f 72 67', TTL: 60 }], DS: [{ type: 43, data: '1 2 3', TTL: 1 }] }
    const f = (async (u: string) => new Response(JSON.stringify({ Status: 0, Answer: answers[new URL(u).searchParams.get('type')!] }))) as unknown as typeof fetch
    const dns = createDns(f)
    expect(await dns.signed('invalid.invalid')).toBe(true)
    const viaHttps = await import('node:dns/promises').then(async ({ Resolver }) => {
      const spy = Object.fromEntries((['resolveMx', 'resolveTxt', 'resolveCaa'] as const).map(k => [k, Resolver.prototype[k]]))
      for (const k of Object.keys(spy)) (Resolver.prototype as any)[k] = async () => { throw Object.assign(new Error(), { code: 'ETIMEOUT' }) }
      try { return [await dns.lookup('acme.com', 'MX'), await dns.lookup('acme.com', 'TXT'), await dns.lookup('acme.com', 'CAA')] } finally { Object.assign(Resolver.prototype, spy) }
    })
    expect(viaHttps).toEqual([[{ value: 'mail.acme.com', priority: 10, ttl: 300 }], [{ value: 'v=spf1 -all', ttl: 60 }], [{ value: '0 issue "letsencrypt.org"', ttl: 60 }]])
  })
  it('recognises providers and Cloudflare addresses', () => {
    expect(identifyProvider(['ns-12.awsdns-01.com']).name).toBe('Amazon Route 53')
    expect(identifyProvider(['dns1.registrar-servers.com']).name).toBe('Namecheap')
    expect(identifyProvider(['a.strange.example']).name).toContain('strange.example')
    expect(isCloudflareAddress('104.21.1.1')).toBe(true); expect(isCloudflareAddress('76.76.21.21')).toBe(false)
  })
})

describe('going live, start to finish', () => {
  const vercel = () => {
    const attached = new Map<string, any>()
    return fakeHttp({
      'GET /v9/projects/prj_1': () => ({ id: 'prj_1', name: 'acme' }), 'PATCH /v9/projects/prj_1': () => ({}),
      'GET /v9/projects/prj_1/domains/:d': c => attached.get(c.path.split('/').pop()!) ?? status(404),
      'POST /v10/projects/prj_1/domains': c => { const d = { ...c.body, verified: c.body.name.startsWith('www'), verification: [{ type: 'TXT', domain: `_vercel.${Z}`, value: 'vc-domain-verify=1', reason: '' }] }; attached.set(c.body.name, d); return d },
      'POST /v9/projects/prj_1/domains/:d/verify': () => ({ verified: true }),
      'GET /v6/domains/:d/config': () => ({ recommendedIPv4: [{ rank: 2, value: ['76.76.21.21'] }, { rank: 1, value: ['216.198.79.1'] }], recommendedCNAME: [{ rank: 1, value: 'abc.vercel-dns-017.com.' }] }),
      'POST /v13/deployments': () => ({ id: 'd', url: 'u', readyState: 'READY', aliasAssigned: true, alias: [Z, 'acme.vercel.app'] }),
    })
  }
  const deployed = (patch: Partial<Project> = {}) => project({ deployment: { host: 'vercel', url: 'https://acme.vercel.app', proposalUrl: 'x', siteId: 'prj_1', versionId: 'v3', publishedAt: '', preview: true }, ...patch })
  const quiet = { sleep: async () => {}, npxFound: async () => true }

  it('prepares, then follows DNS to "live" and notices a lost mail record', async () => {
    const records = base()
    const http = vercel()
    let serving = new Set<string>()
    const net = (async (u: string, init: RequestInit) => {
      const h = new URL(String(u)).host
      if (h.endsWith(Z)) { if (serving.has(h)) return new Response('relaunch:proj-1a2b3c4d5e6f\n'); throw new Error('cert') }
      return http.impl(u, init)
    }) as unknown as typeof fetch
    const pub = makePublisher(deps(net), { ...quiet, dns: fakeDns(records) })
    const p = deployed()
    const { golive, deployment } = await pub.prepareGoLive(context(await projectDir(), p), 'http://ACME-plumbing.com/')
    expect(deployment).toMatchObject({ host: 'vercel', url: 'https://acme.vercel.app', siteId: 'prj_1', preview: false })
    expect(deployment.proposalUrl).toBeUndefined()
    expect(golive).toMatchObject({ domain: Z, host: 'vercel', status: 'waiting-dns', dnsProvider: { name: 'GoDaddy' } })
    expect(golive.changes[0]).toMatchObject({ action: 'add', record: { type: 'TXT', name: '_vercel', value: 'vc-domain-verify=1' } })
    expect(golive.changes).toContainEqual(expect.objectContaining({ action: 'replace', record: expect.objectContaining({ type: 'A', name: '@', value: '216.198.79.1' }) }))
    const adds = http.calls.filter(c => c.path === '/v10/projects/prj_1/domains').map(c => c.body)
    expect(adds).toEqual([{ name: `www.${Z}` }, { name: Z, redirect: `www.${Z}`, redirectStatusCode: 308 }])
    const files = http.calls.find(c => c.path === '/v13/deployments')!.body.files.map((f: any) => f.file)
    expect(files).toContain('.well-known/relaunch.txt')
    expect(files.some((f: string) => f.startsWith('proposal') || f.startsWith('_proposal'))).toBe(false)

    const live = { ...p, golive, deployment }
    expect((await pub.checkGoLive(live)).status).toBe('waiting-dns')

    const set = (drop: (r: DnsRecord) => boolean, ...add: DnsRecord[]) => { records.splice(0, records.length, ...records.filter(r => !drop(r)), ...add) }
    set(r => r.name === 'www', { type: 'CNAME', name: 'www', value: 'abc.vercel-dns-017.com' })
    set(r => r.name === '@' && r.type === 'A' && r.value === OLD, { type: 'A', name: '@', value: '216.198.79.1' })
    serving = new Set([`www.${Z}`])
    const mid = await pub.checkGoLive(live)
    expect(mid.status).toBe('partial'); expect(mid.sslReady).toBe(false)
    expect(mid.changes.find(c => c.action === 'remove' && c.record.type === 'AAAA')!.done).toBe(false)
    expect(http.calls.some(c => c.path.endsWith('/verify'))).toBe(true)

    set(r => (r.name === '@' && ['AAAA', 'MX'].includes(r.type)) || r.value === '203.0.113.10', { type: 'TXT', name: '_vercel', value: 'vc-domain-verify=1' })
    serving.add(Z)
    const end = await pub.checkGoLive({ ...live, golive: mid })
    expect(end).toMatchObject({ status: 'live', sslReady: true })
    expect(end.warnings[0]).toMatch(/Missing since you started: MX @ aspmx/)
    records.push({ type: 'MX', name: '@', value: 'aspmx.l.google.com', priority: 1 })
    expect((await pub.checkGoLive({ ...live, golive: end })).warnings.some(w => w.startsWith('Missing'))).toBe(false)

    // Preparing again keeps the original rollback values; publishing again never brings back the preview label.
    const again = await pub.prepareGoLive(context(await projectDir(), { ...live, golive: end }), Z)
    expect(again.golive.current).toEqual(golive.current)
    http.calls.length = 0
    const re = await pub.deploy(context(await projectDir(), live), { host: 'vercel', includeProposal: true, ribbon: true })
    expect(re.preview).toBe(false)
    expect(http.calls.find(c => c.path === '/v13/deployments')!.body.files.map((f: any) => f.file)).toContain('.well-known/relaunch.txt')
    await expect(pub.deploy(context(await projectDir(), live), { host: 'netlify', includeProposal: true, ribbon: true })).rejects.toThrow('Publish there')

    const text = pub.instructions(live)
    expect(text).toMatch(/Edit\s+A\s+@\s+216\.198\.79\.1\s+A 203\.0\.113\.9/)
    expect(text).toMatch(/PLEASE DO NOT TOUCH THESE[\s\S]*MX\s+@\s+1 aspmx\.l\.google\.com/)
    expect(text).toMatch(/IF SOMETHING GOES WRONG[\s\S]*A\s+@\s+203\.0\.113\.9\s+14400/)
  })

  it('uses Netlify\'s documented records and primary www', async () => {
    const { impl, calls } = fakeHttp({
      'POST /api/v1/sites': c => ({ id: 's1', name: c.body.name }), 'PATCH /api/v1/sites/s1': () => ({}),
      'POST /api/v1/sites/s1/deploys': () => ({ id: 'd', state: 'ready', required: [] }),
    })
    const p = project({ deployment: { host: 'cloudflare-temp', url: 'x', versionId: 'v', publishedAt: '', preview: true } })
    const r = await makePublisher(deps(impl, { netlify: 't' }, { defaultHost: 'netlify' }), { ...quiet, dns: fakeDns(base()) }).prepareGoLive(context(await projectDir(), p), Z)
    expect(r.golive.host).toBe('netlify')
    expect(calls.find(c => c.method === 'PATCH')!.body).toEqual({ custom_domain: `www.${Z}` })
    expect(r.golive.changes.filter(c => c.action === 'replace').map(c => c.record.value)).toEqual(['75.2.60.5', 'acme-plumbing-concept-4d5e6f.netlify.app'])
    expect(Object.keys(calls.find(c => c.path.endsWith('/deploys'))!.body.files)).toEqual(expect.arrayContaining(['/_redirects', '/.well-known/relaunch.txt']))
  })

  it('asks for a permanent host when none is connected, before touching anything', async () => {
    const { impl, calls } = fakeHttp({})
    await expect(makePublisher(deps(impl, {}), { ...quiet, dns: fakeDns(base()) }).prepareGoLive(context(await projectDir(), project()), Z)).rejects.toThrow('Connect Vercel or Netlify in Settings')
    expect(calls).toHaveLength(0)
  })
  it('accepts a Cloudflare-proxied domain that serves our site', async () => {
    const golive = { domain: Z, host: 'vercel' as const, dnsProvider: { name: 'Cloudflare', nameservers: [] }, current: [], warnings: [], status: 'waiting-dns' as const,
      changes: [{ action: 'replace' as const, record: { type: 'A' as const, name: '@', value: '216.198.79.1' }, why: '' }, { action: 'remove' as const, record: { type: 'AAAA' as const, name: '@', value: '2606:4700::1' }, why: '' }] }
    const pub = makePublisher(deps(async () => new Response('relaunch:proj-1a2b3c4d5e6f')), { ...quiet, dns: fakeDns([{ type: 'A', name: '@', value: '104.21.1.1' }, { type: 'AAAA', name: '@', value: '2606:4700::1' }]) })
    expect((await pub.checkGoLive(project({ golive }))).status).toBe('live')
  })
})
