import { parse } from 'tldts'
import type { DnsChange, DnsRecord, GoLive } from '../../shared/types'
import type { RequiredRecord } from './host'
import { cleanName, isCloudflareAddress, sameValue, type DnsLookup } from './dns'

export interface DomainTarget {
  /** Registrable domain that holds the DNS records. */
  zone: string
  /** What goes live: the zone itself, or a subdomain such as shop.example.com. */
  domain: string
  /** Host names to serve; the first is primary. */
  names: string[]
}

export function parseDomain(input: string): DomainTarget {
  const text = input.trim().replace(/\s+/g, '')
  const p = parse(text, { allowPrivateDomains: true })
  if (!text || p.isIp || !p.hostname || !p.domain || !(p.isIcann || p.isPrivate)) {
    throw new Error(`"${input.trim().slice(0, 80)}" is not a web domain. Enter it like example.com.`)
  }
  if (p.isPrivate) throw new Error(`${p.hostname} belongs to a website service, so it cannot be moved. The business needs a domain of its own, like example.com.`)
  const zone = p.domain
  const host = p.hostname.replace(/^www\./, '')
  // www is the primary address: both Vercel and Netlify recommend it when DNS is managed elsewhere.
  return host === zone ? { zone, domain: zone, names: [`www.${zone}`, zone] } : { zone, domain: host, names: [host] }
}

export const relativeName = (fqdn: string, zone: string) => {
  const f = cleanName(fqdn)
  return f === zone ? '@' : f.endsWith(`.${zone}`) ? f.slice(0, -zone.length - 1) : f
}

const ADDRESS = new Set(['A', 'AAAA', 'CNAME'])
const MAIL_NAME = /(^|\.)(mail|webmail|smtp|imap|pop|mx|autodiscover|autoconfig|email|mta-sts|_dmarc|send|em)$|_domainkey$/

export interface ChangeInput {
  target: DomainTarget
  current: DnsRecord[]
  required: RequiredRecord[]
  provider: GoLive['dnsProvider']
  signed?: boolean
  hostName: string
}

/** Turns "what is there" and "what the host needs" into an exact, email-safe list of edits. */
export function computeChanges({ target, current, required, provider, signed, hostName }: ChangeInput): { changes: DnsChange[]; warnings: string[] } {
  const { zone } = target
  const changes: DnsChange[] = []
  const warnings: string[] = []
  const used = new Set<DnsRecord>()
  const touched = new Set<string>()
  const at = (name: string) => current.filter(r => r.name === name)
  const oldIp = at('@').find(r => r.type === 'A')?.value
  const required_ = [...required].sort((a, b) => Number(b.type === 'TXT') - Number(a.type === 'TXT'))

  for (const need of required_) {
    const name = relativeName(need.fqdn, zone)
    const record: DnsRecord = { type: need.type, name, value: need.value, ttl: 300 }
    if (need.type === 'TXT') {
      const have = at(name).find(r => r.type === 'TXT' && r.value === need.value)
      if (have) used.add(have)
      changes.push(have ? { action: 'keep', record: have, why: need.why, done: true } : { action: 'add', record, why: need.why, done: false })
      continue
    }
    touched.add(name)
    const existing = at(name).filter(r => ADDRESS.has(r.type))
    existing.forEach(r => used.add(r))
    const right = existing.find(r => r.type === need.type && sameValue(need.type, r.value, need.value))
    if (right) changes.push({ action: 'keep', record: right, why: 'Already points at the new website.', done: true })
    const wrong = existing.filter(r => r !== right)
    // Prefer editing a record of the same type; a different type has to be deleted and recreated.
    const previous = right ? undefined : wrong.find(r => r.type === need.type) ?? wrong.find(r => r.type !== 'AAAA')
    if (!right) changes.push(previous ? { action: 'replace', record, previous, why: need.why, done: false } : { action: 'add', record, why: need.why, done: false })
    for (const r of wrong) {
      if (r === previous) continue
      changes.push({
        action: 'remove', record: r, done: false,
        why: r.type === 'AAAA' ? `Old IPv6 address. ${hostName} does not use one, so some visitors would still reach the old site.` : 'Old address. If it stays, some visitors would still reach the old site.',
      })
    }
    if (name === '@' && existing.some(r => r.type === 'CNAME')) warnings.push(`${zone} itself uses a CNAME (alias) record. Delete it and add the A record instead; an alias on the main domain can also interfere with email.`)
    const clash = need.type === 'CNAME' ? at(name).filter(r => !ADDRESS.has(r.type)) : []
    if (clash.length) warnings.push(`${need.fqdn} also has ${[...new Set(clash.map(r => r.type))].join(' and ')} records. A CNAME cannot share a name with other records, so find out what they are for before removing them.`)
  }

  protectMail()
  certificates()

  for (const r of current) {
    if (used.has(r)) continue
    changes.push({ action: 'keep', record: r, why: keepReason(r) })
  }
  addWarnings()
  return { changes, warnings }

  /** Mail and other services that quietly depend on the old web server's address would break when it moves. */
  function protectMail() {
    if (!touched.has('@')) return
    const hidden = !oldIp || isCloudflareAddress(oldIp)
    const pointsAtSite = (v: string) => cleanName(v) === zone || (touched.has('www') && cleanName(v) === `www.${zone}`)

    for (const r of current.filter(x => x.type === 'CNAME' && !used.has(x) && x.name !== '*' && pointsAtSite(x.value))) {
      if (hidden) { warnings.push(`${r.name}.${zone} follows the main website's address. Before switching, point it at the old server's own IP address (ask the current hosting company), or it will stop working.`); continue }
      used.add(r)
      changes.push({ action: 'replace', previous: r, record: { type: 'A', name: r.name, value: oldIp!, ttl: 300 }, why: `Keeps ${r.name}.${zone} on the old server. It currently follows the website's address, which is about to change.`, done: false })
    }

    for (const r of current.filter(x => x.type === 'MX' && x.name === '@' && pointsAtSite(x.value))) {
      if (hidden) { warnings.push(`Email for ${zone} is delivered to the same address as the website. Do not switch until email has its own address: ask the current email or hosting company which server name to use.`); continue }
      const reuse = at('mail').find(x => x.type === 'A' && x.value === oldIp) ?? changes.find(c => c.record.name === 'mail' && c.record.type === 'A')?.record
      const name = reuse || !at('mail').length ? 'mail' : 'mail-old'
      if (!reuse) changes.push({ action: 'add', record: { type: 'A', name, value: oldIp!, ttl: 300 }, why: 'Gives email its own address, so it keeps arriving when the website moves. Add this before changing the website records.', done: false })
      used.add(r)
      changes.push({ action: 'replace', previous: r, record: { type: 'MX', name: '@', value: `${name}.${zone}`, priority: r.priority ?? 10, ttl: 300 }, why: 'Email is currently delivered to the website\'s address. This keeps it going to the old server.', done: false })
      warnings.push(`Email for ${zone} runs on the same server as the old website. Make the mail changes first, send a test email, and do not cancel the old hosting until email has been moved.`)
    }

    const spf = at('@').find(r => r.type === 'TXT' && /^v=spf1\b/i.test(r.value))
    if (spf && /\s[+?~]?a(\s|$)/i.test(spf.value)) {
      warnings.push(`The SPF email record trusts "a", meaning the website's own address, which is changing. If email is sent from the old server, add ${hidden ? 'its IP address' : `ip4:${oldIp}`} to that record so messages do not land in spam.`)
    }
  }

  function certificates() {
    const names = touched.has('@') ? ['@'] : [...touched]
    for (const name of names) {
      let level = name === '@' ? [] : name.split('.')
      let caa: DnsRecord[] = []
      for (;;) {
        const n = level.join('.') || '@'
        caa = at(n).filter(r => r.type === 'CAA')
        if (caa.length || n === '@') break
        level = level.slice(1)
      }
      const issue = caa.filter(r => /^\d+\s+issue\s/i.test(r.value))
      if (!issue.length || issue.some(r => /letsencrypt\.org/i.test(r.value))) continue
      changes.push({ action: 'add', record: { type: 'CAA', name: caa[0]!.name, value: '0 issue "letsencrypt.org"', ttl: 300 }, why: `This domain only lets certain companies issue security certificates. ${hostName} uses Let's Encrypt, so it must be allowed too.`, done: false })
      warnings.push(`A CAA record currently blocks ${hostName} from getting a security certificate. Without the extra CAA record, visitors would see a security warning.`)
    }
  }

  function addWarnings() {
    const names = provider.name
    if (names === 'Wix' || names.startsWith('Squarespace')) {
      warnings.push(`This domain's DNS is run by ${names}. Look for the domain's DNS settings there, and disconnect the domain from the old site if ${names} will not let you edit these records. If editing is still blocked, DNS has to move to another provider first; copy every record below when you do.`)
    }
    if (names === 'Cloudflare') warnings.push('In Cloudflare, set the new website records to "DNS only" (grey cloud). The orange-cloud proxy can block the security certificate or cause endless redirects.')
    if (names === 'Vercel' || names === 'Netlify or NS1') warnings.push(`This domain's nameservers belong to a website host (${names}), so the old site may be connected there. Whoever manages that account needs to make these changes.`)
    if (signed) warnings.push('This domain uses DNSSEC. That is fine as long as the nameservers stay the same. If you ever change nameservers, turn DNSSEC off first or the domain will stop working.')
    const slow = changes.filter(c => c.action === 'replace' || c.action === 'remove').map(c => (c.previous ?? c.record).ttl ?? 0)
    const ttl = Math.max(0, ...slow)
    if (ttl > 3600) warnings.push(`The current records are remembered for up to ${duration(ttl)}. A day before switching, lower their TTL to 300 seconds (5 minutes) so the change, or undoing it, takes effect quickly.`)
    const others = [...new Set(current.filter(r => ADDRESS.has(r.type) && r.name !== '@' && !touched.has(r.name) && !MAIL_NAME.test(r.name)).map(r => r.name === '*' ? `anything.${zone} (wildcard)` : `${r.name}.${zone}`))]
    if (others.length) warnings.push(`These addresses also exist and are left as they are: ${others.slice(0, 8).join(', ')}${others.length > 8 ? ` and ${others.length - 8} more` : ''}. Check they still work after the switch.`)
    warnings.push('Do not change the nameservers, and only edit the records listed. DNS cannot be listed completely from outside, so records you see in the DNS panel but not here should be left alone.')
    warnings.push('Cancel the old website hosting only after the new site is live and email has been tested. Keep paying for the domain name itself, and for email.')
  }
}

function keepReason(r: DnsRecord): string {
  if (r.type === 'MX') return 'Delivers email. Do not change.'
  if (r.type === 'NS') return 'Says who runs this domain\'s DNS. Do not change.'
  if (r.type === 'CAA') return 'Controls who may issue security certificates. Keep.'
  if (/^v=spf1/i.test(r.value)) return 'SPF: helps email arrive. Do not change.'
  if (r.name === '_dmarc' || /^v=dmarc1/i.test(r.value)) return 'DMARC: protects email. Do not change.'
  if (r.name.endsWith('_domainkey')) return 'DKIM: signs email. Do not change.'
  if (r.type === 'TXT') return 'Verifies another service. Keep.'
  if (MAIL_NAME.test(r.name)) return 'Used by email. Do not change.'
  return 'Used by something else. Keep.'
}

const duration = (s: number) => s >= 86_400 ? `${Math.round(s / 86_400)} day${s >= 129_600 ? 's' : ''}` : `${Math.round(s / 3600)} hours`

// ── Checking ──

export interface Served { name: string; ours: boolean; tls: boolean }

/** Requests the marker file over HTTPS. A redirect to the primary name counts, since that is what the host does. */
export async function probe(fetchImpl: typeof fetch, name: string, projectId: string, markerPath: string): Promise<Served> {
  try {
    const res = await fetchImpl(`https://${name}/${markerPath}?t=${Date.now()}`, { redirect: 'follow', cache: 'no-store', signal: AbortSignal.timeout(12_000) })
    const text = (await res.text()).slice(0, 200)
    return { name, tls: true, ours: res.ok && text.trim() === `curbpeal:${projectId}` }
  } catch { return { name, tls: false, ours: false } }
}

const MISSING_NOTE = 'Missing since you started: '

export async function checkChanges(golive: GoLive, zone: string, dns: DnsLookup, served: Served[], now: Date): Promise<GoLive> {
  const auth = await dns.authoritative(zone)
  const cache = new Map<string, Promise<{ value: string; priority?: number }[]>>()
  const look = (name: string, type: DnsRecord['type']) => {
    const key = `${type} ${name}`
    if (!cache.has(key)) cache.set(key, auth.lookup(name === '@' ? zone : `${name}.${zone}`, type))
    return cache.get(key)!
  }
  const has = async (r: DnsRecord) => (await look(r.name, r.type)).some(a => sameValue(r.type, a.value, r.value))
  /** Behind a proxy the public records differ, but the right site being served settles it. */
  const proxied = async (r: DnsRecord) => {
    const fqdn = r.name === '@' ? zone : `${r.name}.${zone}`
    if (!served.find(s => s.name === fqdn)?.ours) return false
    const seen = [...await look(r.name, 'A'), ...await look(r.name, 'AAAA')]
    return seen.length > 0 && seen.every(a => isCloudflareAddress(a.value))
  }

  const lost: string[] = []
  const changes = await Promise.all(golive.changes.map(async (c): Promise<DnsChange> => {
    if (c.action === 'keep') {
      if (['MX', 'TXT', 'CAA'].includes(c.record.type) && !await has(c.record)) lost.push(`${c.record.type} ${c.record.name} ${c.record.value.slice(0, 60)}`)
      return c
    }
    if (c.action === 'remove') return { ...c, done: !await has(c.record) || await proxied(c.record) }
    let done = await has(c.record) || (ADDRESS.has(c.record.type) && await proxied(c.record))
    // An old address of the same kind left beside the new one still catches some visitors.
    if (done && c.previous && c.previous.type === c.record.type && c.record.type !== 'TXT' && await has(c.previous)) done = false
    return { ...c, done }
  }))

  const todo = changes.filter(c => c.action !== 'keep')
  const allDone = todo.every(c => c.done)
  const allOurs = served.every(s => s.ours)
  const anyProgress = served.some(s => s.ours) || todo.some(c => c.done)
  const warnings = golive.warnings.filter(w => !w.startsWith(MISSING_NOTE))
  if (lost.length) warnings.unshift(`${MISSING_NOTE}${lost.join('; ')}. Put ${lost.length === 1 ? 'it' : 'them'} back, or email and other services may stop working.`)
  return {
    ...golive, changes, warnings,
    status: allOurs && allDone ? 'live' : anyProgress ? 'partial' : 'waiting-dns',
    sslReady: allOurs, checkedAt: now.toISOString(),
  }
}
