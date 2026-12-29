import type { DnsRecord, GoLive, Project } from '../../shared/types'

/** Plain text the user can paste into an email to the business or their IT person. */
export function instructions(project: Project): string {
  const g = project.golive
  if (!g) throw new Error('Enter the domain and prepare the switch first. Then the instructions will be ready.')
  const todo = g.changes.filter(c => c.action !== 'keep')
  const keep = g.changes.filter(c => c.action === 'keep' && c.record.type !== 'NS')
  const text = (r: DnsRecord) => `${r.priority !== undefined ? `${r.priority} ` : ''}${r.value}`
  const out: string[] = []

  out.push(`Switching ${g.domain} to its new website`, '',
    'Hello,', '',
    `The new website for ${g.domain} is ready. To switch over, a few DNS records need to change. This takes about 10 minutes.`, '',
    'WHERE TO MAKE THE CHANGES',
    `DNS is managed at: ${g.dnsProvider.name}${g.dnsProvider.url ? ` (${g.dnsProvider.url})` : ''}`,
    `Nameservers: ${g.dnsProvider.nameservers.join(', ') || 'unknown'}. Please do not change these.`, '')

  if (todo.length) {
    out.push('RECORDS TO CHANGE, IN THIS ORDER', '"@" means the domain itself. Some panels want it left blank.', '')
    out.push(...table(['#', 'Do this', 'Type', 'Name', 'New value', 'Replaces'], order(todo).map((c, i) => [
      String(i + 1),
      c.action === 'add' ? 'Add' : c.action === 'remove' ? 'Delete' : c.previous && c.previous.type !== c.record.type ? 'Delete old, add new' : 'Edit',
      c.record.type, c.record.name,
      c.action === 'remove' ? `(delete ${text(c.record)})` : text(c.record),
      c.previous ? `${c.previous.type} ${text(c.previous)}` : '-',
    ])), '', 'TTL: 300 seconds (5 minutes), or the lowest your panel offers.', '')
    out.push('WHY', ...order(todo).map((c, i) => `${i + 1}. ${c.why}`), '')
  } else out.push('No DNS changes are needed: everything already points at the new website.', '')

  if (keep.length) {
    out.push('PLEASE DO NOT TOUCH THESE', 'They run email and other services. Leave any record not listed in this message alone too.', '')
    out.push(...table(['Type', 'Name', 'Value', 'Why'], keep.map(c => [c.record.type, c.record.name, short(text(c.record)), c.why])), '')
  }
  if (g.warnings.length) out.push('GOOD TO KNOW', ...g.warnings.map(w => `- ${w}`), '')
  out.push('WHAT TO EXPECT',
    '- Most visitors see the new site within an hour. It can take up to 48 hours everywhere.',
    '- The security certificate (https) is set up automatically once the records are correct.',
    '- Afterwards, please send and receive a test email to confirm nothing changed.', '',
    'IF SOMETHING GOES WRONG',
    'Put these original values back and the old website returns:', '',
    ...table(['Type', 'Name', 'Original value', 'TTL'], rollback(g).map(r => [r.type, r.name, text(r), r.ttl !== undefined ? String(r.ttl) : '-'])), '')
  return out.join('\n')
}

/** Ownership and mail records first, website records after. */
const order = (list: GoLive['changes']) => {
  const rank = (c: GoLive['changes'][number]) => c.record.type === 'TXT' || c.record.type === 'CAA' ? 0 : c.record.type === 'MX' || (c.record.name !== '@' && c.record.type === 'A') ? 1 : 2
  return [...list].sort((a, b) => rank(a) - rank(b))
}

function rollback(g: GoLive): DnsRecord[] {
  const names = new Set(g.changes.filter(c => c.action !== 'keep').map(c => c.record.name))
  const hit = g.current.filter(r => names.has(r.name) && ['A', 'AAAA', 'CNAME', 'MX'].includes(r.type))
  return hit.length ? hit : g.current.filter(r => ['A', 'AAAA', 'CNAME'].includes(r.type) && ['@', 'www'].includes(r.name))
}

const short = (s: string) => s.length > 60 ? `${s.slice(0, 57)}...` : s

function table(head: string[], rows: string[][]): string[] {
  if (!rows.length) return ['(none)']
  const w = head.map((h, i) => Math.max(h.length, ...rows.map(r => r[i]!.length)))
  const line = (r: string[]) => r.map((c, i) => i === r.length - 1 ? c : c.padEnd(w[i]!)).join('  ').trimEnd()
  return [line(head), w.map(n => '-'.repeat(n)).join('  '), ...rows.map(line)]
}
