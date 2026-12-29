import { Resolver } from 'node:dns/promises'
import type { DnsRecord, DnsType } from '../../shared/types'
import { USER_AGENT, type Fetch } from './http'

export interface Answer { value: string; ttl?: number; priority?: number }
export interface DnsLookup {
  /** Empty when the record does not exist. Throws only when DNS itself could not be reached. */
  lookup(name: string, type: DnsType): Promise<Answer[]>
  /** Asks the domain's own nameservers when they can be reached, so answers are not out of date. */
  authoritative(zone: string): Promise<DnsLookup>
  /** Whether the domain uses DNSSEC; undefined when unknown. */
  signed(zone: string): Promise<boolean | undefined>
}

const PUBLIC = ['1.1.1.1', '8.8.8.8', '9.9.9.9']
const MISSING = new Set(['ENODATA', 'ENOTFOUND', 'ENONAME'])

export const cleanName = (s: string) => s.toLowerCase().replace(/\.$/, '')
export const sameValue = (type: DnsType, a: string, b: string) => type === 'TXT' ? a === b : type === 'CAA' ? a.replace(/["\s]/g, '').toLowerCase() === b.replace(/["\s]/g, '').toLowerCase() : cleanName(a) === cleanName(b)

export function createDns(fetchImpl: Fetch): DnsLookup {
  let udpWorks = true
  const doh = (name: string, type: string) => overHttps(fetchImpl, name, type)
  const pub: DnsLookup = {
    async lookup(name, type) {
      if (udpWorks) {
        try {
          const found = await viaResolver(resolverFor(PUBLIC), name, type)
          if (found.length || type !== 'NS') return found
          // Some networks intercept plain DNS and answer "no such name". Ask over HTTPS before believing that.
          const second = await doh(name, type).then(r => r.answers, () => [])
          if (second.length) udpWorks = false
          return second
        } catch { /* fall back below */ }
      }
      const answers = (await doh(name, type)).answers
      udpWorks = false // plain DNS failed where HTTPS worked: this network blocks it
      return answers
    },
    async authoritative(zone) {
      try {
        const ns = await pub.lookup(zone, 'NS')
        const ips = (await Promise.all(ns.slice(0, 3).map(n => pub.lookup(n.value, 'A')))).flat().map(a => a.value)
        if (!ips.length || !udpWorks) return pub
        const r = resolverFor(ips)
        await viaResolver(r, zone, 'NS')
        return { ...pub, lookup: (name, type) => viaResolver(r, name, type).catch(() => pub.lookup(name, type)) }
      } catch { return pub }
    },
    async signed(zone) {
      try { return (await doh(zone, 'DS')).answers.length > 0 } catch { return undefined }
    },
  }
  return pub
}

function resolverFor(servers: string[]): Resolver {
  const r = new Resolver({ timeout: 2500, tries: 2 })
  r.setServers(servers)
  return r
}

async function viaResolver(r: Resolver, name: string, type: DnsType): Promise<Answer[]> {
  try {
    switch (type) {
      case 'A': return (await r.resolve4(name, { ttl: true })).map(a => ({ value: a.address, ttl: a.ttl }))
      case 'AAAA': return (await r.resolve6(name, { ttl: true })).map(a => ({ value: a.address, ttl: a.ttl }))
      case 'CNAME': return (await r.resolveCname(name)).map(v => ({ value: cleanName(v) }))
      case 'NS': return (await r.resolveNs(name)).map(v => ({ value: cleanName(v) }))
      case 'MX': return (await r.resolveMx(name)).map(m => ({ value: cleanName(m.exchange), priority: m.priority }))
      case 'TXT': return (await r.resolveTxt(name)).map(t => ({ value: t.join('') }))
      case 'CAA': return (await r.resolveCaa(name)).flatMap(c => {
        const tag = (['issue', 'issuewild', 'iodef', 'contactemail', 'contactphone'] as const).find(k => k in c)
        return tag ? [{ value: `${c.critical} ${tag} "${(c as unknown as Record<string, string>)[tag] ?? ''}"` }] : []
      })
    }
  } catch (e) {
    if (MISSING.has((e as NodeJS.ErrnoException).code ?? '')) return []
    throw e
  }
}

const TYPE_NUMBER: Record<string, number> = { A: 1, NS: 2, CNAME: 5, MX: 15, TXT: 16, AAAA: 28, DS: 43, CAA: 257 }

async function overHttps(fetchImpl: Fetch, name: string, type: string): Promise<{ answers: Answer[] }> {
  const q = `name=${encodeURIComponent(name)}&type=${type}`
  for (const url of [`https://cloudflare-dns.com/dns-query?${q}`, `https://dns.google/resolve?${q}`]) {
    try {
      const res = await fetchImpl(url, { headers: { Accept: 'application/dns-json', 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(8000) })
      if (!res.ok) continue
      const body = await res.json() as { Status: number; Answer?: { type: number; data: string; TTL: number }[] }
      if (body.Status !== 0 && body.Status !== 3) continue
      const answers = (body.Answer ?? []).filter(a => a.type === TYPE_NUMBER[type]).map(a => parseAnswer(type, a.data, a.TTL))
      return { answers }
    } catch { /* try the next one */ }
  }
  throw new Error('Could not look up the domain\'s DNS records. Check your internet connection and try again.')
}

function parseAnswer(type: string, data: string, ttl: number): Answer {
  if (type === 'MX') {
    const [p, host = ''] = data.trim().split(/\s+/)
    return { value: cleanName(host), priority: Number(p), ttl }
  }
  if (type === 'TXT') return { value: data.startsWith('"') ? [...data.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map(m => m[1]!.replace(/\\(.)/g, '$1')).join('') : data, ttl }
  if (type === 'CAA') return { value: caaText(data), ttl }
  return { value: type === 'DS' ? data : cleanName(data), ttl }
}

/** Some resolvers return CAA as raw bytes: `\# 22 00 05 69 73 …`. */
function caaText(data: string): string {
  const m = /^\\#\s+\d+\s+([0-9a-f\s]+)$/i.exec(data.trim())
  if (!m) return data
  const b = Buffer.from(m[1]!.replace(/\s/g, ''), 'hex')
  const n = b[1] ?? 0
  return `${b[0]} ${b.subarray(2, 2 + n)} "${b.subarray(2 + n)}"`
}

// ── Snapshot ──

const DKIM = ['google', 'default', 'selector1', 'selector2', 'k1', 'k2', 'k3', 's1', 's2', 'mail', 'dkim', 'zoho', 'zmail', 'fm1', 'fm2', 'fm3', 'protonmail', 'protonmail2', 'protonmail3', 'mandrill', 'sig1', 'hostingermail1', 'hostingermail2', 'hostingermail3', 'mxvault', 'everlytickey1']
const TXT_NAMES = ['_dmarc', '_amazonses', '_mta-sts', '_smtp._tls', 'default._bimi']
/** Mail and account names first, then things a business commonly runs on its own subdomain. */
const HOST_NAMES = ['mail', 'webmail', 'smtp', 'imap', 'pop', 'autodiscover', 'autoconfig', 'mta-sts', 'email', 'mx', 'cpanel', 'ftp', 'sip', 'lyncdiscover', 'enterpriseregistration', 'enterpriseenrollment', 'send', 'em',
  'shop', 'store', 'blog', 'app', 'portal', 'booking', 'book', 'login', 'my', 'members', 'api', 'cdn', 'm', 'support', 'help', 'status', 'docs', 'news', 'staging', 'dev', 'test', 'intranet', 'remote', 'vpn', 'calendar', 'drive', 'files']

/**
 * Reads the records that matter. `names` are extra names (relative to the zone) to read in full.
 * DNS offers no way to list everything, so `complete` lookups cover the root and www, plus common names.
 */
export async function snapshot(dns: DnsLookup, zone: string, names: string[] = []): Promise<DnsRecord[]> {
  const fq = (n: string) => n === '@' ? zone : `${n}.${zone}`
  const read = async (name: string, type: DnsType): Promise<DnsRecord[]> =>
    (await dns.lookup(fq(name), type)).map(a => ({
      type, name, value: a.value, ...(a.ttl !== undefined ? { ttl: a.ttl } : {}), ...(a.priority !== undefined ? { priority: a.priority } : {}),
    }))
  const host = async (name: string): Promise<DnsRecord[]> => {
    const alias = await read(name, 'CNAME')
    if (alias.length) return alias
    return (await Promise.all([read(name, 'A'), read(name, 'AAAA')])).flat()
  }

  const full = [...new Set(['www', ...names.filter(n => n !== '@')])]
  const jobs: (() => Promise<DnsRecord[]>)[] = [
    () => host('@'),
    ...(['MX', 'TXT', 'NS', 'CAA'] as const).map(t => () => read('@', t)),
    ...full.map(n => async () => {
      const h = await host(n)
      return h[0]?.type === 'CNAME' ? h : [...h, ...(await Promise.all((['MX', 'TXT', 'CAA'] as const).map(t => read(n, t)))).flat()]
    }),
  ]
  const out = (await Promise.all(jobs.map(j => j()))).flat() // any failure here must surface

  const soft = <T>(p: Promise<T[]>) => p.catch(() => [] as T[])
  const wildcard = await soft(host('relaunch-check-7f3a1c'))
  if (wildcard.length) out.push(...wildcard.map(r => ({ ...r, name: '*' })))
  const isWild = (r: DnsRecord) => wildcard.some(w => w.type === r.type && w.value === r.value)
  const extra: (() => Promise<DnsRecord[]>)[] = [
    ...HOST_NAMES.filter(n => !full.includes(n)).map(n => () => soft(host(n)).then(rs => rs.filter(r => !isWild(r)))),
    ...['send', 'mail', 'em'].map(n => async () => {
      if ((await soft(read(n, 'CNAME'))).length) return []
      return (await Promise.all([soft(read(n, 'MX')), soft(read(n, 'TXT'))])).flat()
    }),
    ...[...TXT_NAMES, ...DKIM.map(s => `${s}._domainkey`)].map(n => async () => {
      const alias = (await soft(read(n, 'CNAME'))).filter(r => !isWild(r))
      return alias.length ? alias : soft(read(n, 'TXT'))
    }),
  ]
  for (let i = 0; i < extra.length; i += 12) out.push(...(await Promise.all(extra.slice(i, i + 12).map(j => j()))).flat())
  const seen = new Set<string>()
  return out.filter(r => { const k = `${r.type}|${r.name}|${r.value}`; return seen.has(k) ? false : !!seen.add(k) })
}

// ── Provider ──

const PROVIDERS: [RegExp, string, string?][] = [
  [/domaincontrol\.com$/, 'GoDaddy', 'https://dcc.godaddy.com/control/portfolio'],
  [/registrar-servers\.com$|namecheaphosting\.com$/, 'Namecheap', 'https://ap.www.namecheap.com/domains/list/'],
  [/ns\.cloudflare\.com$/, 'Cloudflare', 'https://dash.cloudflare.com/?to=/:account/:zone/dns'],
  [/squarespacedns\.com$|squarespace-dns\.com$/, 'Squarespace', 'https://account.squarespace.com/domains'],
  [/googledomains\.com$/, 'Squarespace (formerly Google Domains)', 'https://account.squarespace.com/domains'],
  [/wixdns\.net$/, 'Wix', 'https://manage.wix.com/account/domains'],
  [/awsdns-\d+\./, 'Amazon Route 53', 'https://console.aws.amazon.com/route53/v2/hostedzones'],
  [/ui-dns\.(com|org|biz|de)$/, 'IONOS', 'https://my.ionos.com/domains'],
  [/bluehost\.com$/, 'Bluehost', 'https://my.bluehost.com/'],
  [/hostgator\.com$/, 'HostGator', 'https://portal.hostgator.com/'],
  [/worldnic\.com$|networksolutions\.com$/, 'Network Solutions', 'https://www.networksolutions.com/my-account/'],
  [/dns-parking\.com$|hostinger\./, 'Hostinger', 'https://hpanel.hostinger.com/domains'],
  [/porkbun\.com$/, 'Porkbun', 'https://porkbun.com/account/domainsSpeedy'],
  [/name\.com$/, 'Name.com', 'https://www.name.com/account/domain'],
  [/dreamhost\.com$/, 'DreamHost', 'https://panel.dreamhost.com/index.cgi?tree=domain.dashboard'],
  [/vercel-dns\.com$/, 'Vercel', 'https://vercel.com/dashboard/domains'],
  [/nsone\.net$/, 'Netlify or NS1', 'https://app.netlify.com/'],
  [/azure-dns\./, 'Microsoft Azure', 'https://portal.azure.com/'],
  [/digitalocean\.com$/, 'DigitalOcean', 'https://cloud.digitalocean.com/networking/domains'],
  [/siteground\.(net|biz)$|sgvps\.net$/, 'SiteGround', 'https://my.siteground.com/'],
  [/wordpress\.com$/, 'WordPress.com', 'https://wordpress.com/domains/manage'],
  [/gandi\.net$/, 'Gandi', 'https://admin.gandi.net/domain'],
  [/hover\.com$/, 'Hover', 'https://www.hover.com/control_panel/domains'],
  [/ovh\.(net|com|ca)$|anycast\.me$/, 'OVH', 'https://www.ovh.com/manager/'],
  [/dynadot\.com$/, 'Dynadot', 'https://www.dynadot.com/account/domain/name/list.html'],
  [/shopify\.com$/, 'Shopify', 'https://admin.shopify.com/'],
  [/123-reg\.co\.uk$/, '123 Reg', 'https://www.123-reg.co.uk/secure/cpanel/'],
  [/register\.com$/, 'Register.com', 'https://www.register.com/'],
  [/hetzner\.(com|de)$/, 'Hetzner', 'https://console.hetzner.com/'],
]

export function identifyProvider(nameservers: string[]): { name: string; url?: string; nameservers: string[] } {
  for (const [re, name, url] of PROVIDERS) if (nameservers.some(n => re.test(n))) return { name, url, nameservers }
  const host = nameservers[0]?.split('.').slice(-2).join('.')
  return { name: host ? `Unknown (nameservers at ${host})` : 'Unknown', nameservers }
}

export function isCloudflareAddress(ip: string): boolean {
  if (ip.includes(':')) return /^(2606:4700|2803:f800|2405:b500|2405:8100|2a06:98c|2c0f:f248|2400:cb00)/i.test(ip)
  const [a, b, c] = ip.split('.').map(Number) as [number, number, number]
  return (a === 104 && b >= 16 && b <= 27) || (a === 172 && b >= 64 && b <= 71) || (a === 162 && (b === 158 || b === 159))
    || (a === 188 && b === 114 && c >= 96) || (a === 173 && b === 245 && c >= 48 && c <= 63) || (a === 141 && b === 101 && c >= 64 && c <= 127) || (a === 190 && b === 93 && c >= 240) || (a === 198 && b === 41 && c >= 128)
}
