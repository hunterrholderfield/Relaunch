import type { DnsType } from '../../shared/types'
import type { SiteFiles } from './prepare'

export interface HostContext { signal?: AbortSignal; log(level: 'info' | 'success' | 'warn' | 'error', message: string): void }

/** A record the host needs, by full host name. */
export interface RequiredRecord { type: Extract<DnsType, 'A' | 'CNAME' | 'TXT'>; fqdn: string; value: string; why: string }

export interface Site { id: string; name: string; teamId?: string }

export interface LiveHost {
  kind: 'vercel' | 'netlify'
  verifyToken(): Promise<void>
  /** Reuses `siteId` when it still exists, otherwise creates a site called something like `name`. */
  ensureSite(ctx: HostContext, name: string, siteId?: string): Promise<Site>
  /** Publishes and waits until it is online. Returns the stable public address, without a trailing slash. */
  publish(ctx: HostContext, site: Site, files: SiteFiles): Promise<string>
  /** Attaches the names; the first is primary and the others redirect to it. */
  attachDomains(ctx: HostContext, site: Site, names: string[]): Promise<{ primary: string; records: RequiredRecord[]; warnings: string[] }>
  /** Called while waiting for DNS: nudges ownership checks and certificates. Never throws. */
  nudge(site: Site, names: string[], dnsReady: boolean): Promise<void>
}
