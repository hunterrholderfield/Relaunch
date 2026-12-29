import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parse } from 'tldts'
import type { CreatePublisher, JobContext, PublishDeps, Publisher } from '../contracts'
import type { Capture, Deployment, GoLive, HostKind, Plan, Project, Review } from '../../shared/types'
import { deployTemporary, npxFound, runNpx, type RunNpx } from './cloudflare'
import { createDns, identifyProvider, snapshot, type DnsLookup } from './dns'
import { checkChanges, computeChanges, parseDomain, probe, relativeName, type DomainTarget } from './golive'
import type { LiveHost, Site } from './host'
import { createRequest, sleep, type Sleep } from './http'
import { instructions } from './instructions'
import { netlifyHost } from './netlify'
import { MARKER_PATH, prepareSite, readSite } from './prepare'
import { hostedProposal, singleFileProposal, type ProposalInput } from './proposal'
import { buildRedirects } from './redirects'
import { vercelHost } from './vercel'

type LiveKind = 'vercel' | 'netlify'
const LABEL: Record<LiveKind, string> = { vercel: 'Vercel', netlify: 'Netlify' }

/** Seams for tests. */
export interface PublishInternals { dns?: DnsLookup; run?: RunNpx; npxFound?: () => Promise<boolean>; sleep?: Sleep; now?: () => Date }

export const createPublisher: CreatePublisher = deps => makePublisher(deps)

export function makePublisher(deps: PublishDeps, internals: PublishInternals = {}): Publisher {
  const fetchImpl: typeof fetch = deps.fetch ?? ((...a) => globalThis.fetch(...a))
  const wait = internals.sleep ?? sleep
  const now = internals.now ?? (() => new Date())
  const dns = internals.dns ?? createDns(fetchImpl)
  const hasNpx = internals.npxFound ?? npxFound

  const host = (kind: LiveKind, token: string, team?: string): LiveHost => {
    const request = createRequest(fetchImpl, LABEL[kind], wait)
    return kind === 'vercel' ? vercelHost(request, token, team, wait) : netlifyHost(request, token, wait)
  }
  const connected = async (kind: LiveKind, team?: string): Promise<LiveHost | undefined> => {
    const token = await deps.getSecret(kind)
    return token ? host(kind, token, team) : undefined
  }

  return {
    async verifyToken(kind, token) {
      if (!token.trim()) throw new Error(`Paste your ${LABEL[kind]} token first.`)
      await host(kind, token.trim(), kind === 'vercel' ? (await deps.getSettings()).vercelTeamId : undefined).verifyToken()
    },

    async hosts() {
      const [vercel, netlify, npx] = await Promise.all([deps.getSecret('vercel'), deps.getSecret('netlify'), hasNpx()])
      const out: { kind: HostKind; ready: boolean; reason?: string }[] = [
        vercel
          ? { kind: 'vercel', ready: true, reason: 'Vercel\'s free Hobby plan is for non-commercial use only; client work needs Pro.' }
          : { kind: 'vercel', ready: false, reason: 'Add a Vercel token in Settings. The free Hobby plan is for non-commercial use only; client work needs Pro.' },
        netlify
          ? { kind: 'netlify', ready: true, reason: 'The free plan allows client sites, with about 20 publishes a month before sites pause.' }
          : { kind: 'netlify', ready: false, reason: 'Add a Netlify token in Settings. The free plan allows client sites, with about 20 publishes a month.' },
        npx
          ? { kind: 'cloudflare-temp', ready: true, reason: 'No account needed. The link lasts about 60 minutes.' }
          : { kind: 'cloudflare-temp', ready: false, reason: 'Needs Node.js on this computer. Install it from nodejs.org, then restart Curbpeal.' },
      ]
      return out
    },

    async deploy(ctx, opts) {
      const { project } = ctx
      const previous = project.deployment
      const live = !!previous && !previous.preview
      if (live && previous.host !== opts.host) {
        throw new Error(`This project is already set up for ${project.golive?.domain ?? 'its own domain'} on ${previous.host === 'netlify' ? 'Netlify' : 'Vercel'}. Publish there to update it.`)
      }
      const site = await readSite(join(ctx.dir, 'site'))

      if (live && project.golive) {
        // A concept ribbon or "noindex" must never reach the business's real domain.
        ctx.log('info', `Updating the live website for ${project.golive.domain}, without the concept label.`)
        const h = await need(previous.host as LiveKind, previous.teamId)
        const target = parseDomain(project.golive.domain)
        const s = await h.ensureSite(ctx, siteName(project), previous.siteId)
        const url = await h.publish(ctx, s, await liveFiles(ctx, site, h.kind, target, target.names[0]!))
        return deployment(project, h.kind, url, s, false)
      }

      const files = prepareSite(site, { host: opts.host, mode: 'preview', ribbon: opts.ribbon, projectId: project.id })
      if (opts.includeProposal) for (const [p, d] of await hostedProposal(await proposalInput(ctx, site))) files.set(p, d)
      const pageUrl = (url: string) => opts.includeProposal ? { proposalUrl: `${url}/proposal/` } : {}

      if (opts.host === 'cloudflare-temp') {
        if (!await hasNpx()) throw new Error('Temporary links need Node.js on this computer. Install it from nodejs.org, or connect Vercel or Netlify in Settings.')
        const r = await deployTemporary(ctx, files, siteName(project), project.id, { run: internals.run ?? runNpx, fetch: fetchImpl, sleep: wait })
        ctx.log('success', `Preview is online at ${r.url} for about an hour.`)
        return {
          host: 'cloudflare-temp', url: r.url, ...pageUrl(r.url), versionId: project.currentVersion ?? '', publishedAt: now().toISOString(),
          expiresAt: r.expiresAt, ...(r.claimUrl ? { claimUrl: r.claimUrl } : {}), preview: true,
        }
      }

      const same = previous?.host === opts.host ? previous : undefined
      const h = await need(opts.host, same?.teamId)
      ctx.log('info', opts.host === 'vercel'
        ? 'Publishing to Vercel. Its free Hobby plan is for non-commercial use only; client work needs Pro.'
        : 'Publishing to Netlify. On the free plan each publish uses 15 of 300 monthly credits.')
      const s = await h.ensureSite(ctx, siteName(project), same?.siteId)
      const url = await h.publish(ctx, s, files)
      ctx.log('success', `Preview is online at ${url}.`)
      return { ...deployment(project, h.kind, url, s, true), ...pageUrl(url) }
    },

    async proposalHtml(ctx) {
      return singleFileProposal(await proposalInput(ctx, await readSite(join(ctx.dir, 'site'))))
    },

    async prepareGoLive(ctx, input) {
      const target = parseDomain(input)
      const site = await readSite(join(ctx.dir, 'site'))
      const { project } = ctx
      const h = await goLiveHost(project)

      ctx.log('info', `Reading the current DNS records of ${target.zone}, so nothing gets lost.`)
      const nameservers = (await dns.lookup(target.zone, 'NS')).map(a => a.value).sort()
      if (!nameservers.length) throw new Error(`${target.zone} does not seem to be registered, or it has no DNS yet. Check the spelling.`)
      const auth = await dns.authoritative(target.zone)
      const [records, signed] = await Promise.all([
        snapshot(auth, target.zone, target.names.map(n => relativeName(n, target.zone))), dns.signed(target.zone),
      ])
      if (ctx.signal.aborted) throw new Error('Stopped.')

      const label = LABEL[h.kind]
      const previous = project.deployment?.host === h.kind ? project.deployment : undefined
      const s = await h.ensureSite(ctx, siteName(project), previous?.siteId)
      ctx.log('info', `Connecting ${target.names.join(' and ')} to ${label}.`)
      const attached = await h.attachDomains(ctx, s, target.names)
      ctx.log('info', 'Publishing the final version without the concept label.')
      const url = await h.publish(ctx, s, await liveFiles(ctx, site, h.kind, target, attached.primary))

      const provider = identifyProvider(nameservers)
      const { changes, warnings } = computeChanges({ target, current: records, required: attached.records, provider, signed, hostName: label })
      const before = project.golive?.domain === target.domain ? project.golive.current : undefined
      const golive: GoLive = {
        domain: target.domain, host: h.kind, dnsProvider: provider,
        // Preparing again after some edits must not overwrite the original rollback values.
        current: before ?? records,
        changes, warnings: [...warnings, ...attached.warnings], status: 'waiting-dns',
      }
      const todo = changes.filter(c => c.action !== 'keep').length
      ctx.log('success', todo ? `Ready. ${todo} DNS ${todo === 1 ? 'change' : 'changes'} will switch ${target.domain} to the new website.` : `${target.domain} already points at the new website.`)
      return { golive, deployment: deployment(project, h.kind, url, s, false) }
    },

    async checkGoLive(project) {
      const { golive, deployment: d } = project
      if (!golive) throw new Error('Enter the domain and prepare the switch first.')
      const target = parseDomain(golive.domain)
      const served = await Promise.all(target.names.map(n => probe(fetchImpl, n, project.id, MARKER_PATH)))
      const result = await checkChanges(golive, target.zone, dns, served, now())
      if (result.status !== 'live' && d?.siteId) {
        const h = await connected(golive.host, d.teamId ?? (await deps.getSettings()).vercelTeamId)
        const dnsReady = result.changes.every(c => c.action === 'keep' || c.done)
        await h?.nudge({ id: d.siteId, name: '' }, target.names, dnsReady)
      }
      return result
    },

    instructions,
  }

  async function need(kind: LiveKind, team?: string): Promise<LiveHost> {
    const h = await connected(kind, team ?? (await deps.getSettings()).vercelTeamId)
    if (!h) throw new Error(`${LABEL[kind]} is not connected. Add your ${LABEL[kind]} token in Settings.`)
    return h
  }

  /** Stay where the preview is; otherwise the preferred host; otherwise whichever is connected. */
  async function goLiveHost(project: Project): Promise<LiveHost> {
    const settings = await deps.getSettings()
    const order = [project.deployment?.host, settings.defaultHost, 'vercel', 'netlify'].filter((k): k is LiveKind => k === 'vercel' || k === 'netlify')
    for (const kind of order) {
      const team = project.deployment?.host === kind ? project.deployment.teamId : undefined
      const h = await connected(kind, team ?? settings.vercelTeamId)
      if (h) return h
    }
    throw new Error('A live website needs a permanent home. Connect Vercel or Netlify in Settings, then try again.')
  }

  async function liveFiles(ctx: Pick<JobContext, 'project' | 'dir'>, site: Awaited<ReturnType<typeof readSite>>, kind: LiveKind, target: DomainTarget, primaryHost: string) {
    const [capture, plan] = await Promise.all([readJson<Capture>(ctx.dir, 'capture.json'), readJson<Plan>(ctx.dir, 'plan.json')])
    const source = [ctx.project.sourceUrl, capture?.url].flatMap(u => { const h = u && parse(u).hostname?.replace(/^www\./, ''); return h ? [h, `www.${h}`] : [] })
    return prepareSite(site, {
      host: kind, mode: 'live', projectId: ctx.project.id, primaryHost, ownHosts: [...source, ...target.names], redirects: buildRedirects(site, plan, capture),
    })
  }

  async function proposalInput(ctx: Pick<JobContext, 'project' | 'dir'>, site: ProposalInput['site']): Promise<ProposalInput> {
    const [capture, review, plan, settings] = await Promise.all([
      readJson<Capture>(ctx.dir, 'capture.json'), readJson<Review>(ctx.dir, 'review.json'), readJson<Plan>(ctx.dir, 'plan.json'), deps.getSettings(),
    ])
    return { project: ctx.project, dir: ctx.dir, capture, review, plan, agency: settings.agency, site }
  }

  function deployment(project: Project, kind: LiveKind, url: string, site: Site, preview: boolean): Deployment {
    return { host: kind, url, siteId: site.id, ...(site.teamId ? { teamId: site.teamId } : {}), versionId: project.currentVersion ?? '', publishedAt: now().toISOString(), preview }
  }
}

async function readJson<T>(dir: string, name: string): Promise<T | undefined> {
  try { return JSON.parse(await readFile(join(dir, name), 'utf8')) as T } catch { return undefined }
}

/** Valid on all hosts: lower-case letters, digits and single dashes, short enough for a DNS label. */
export function siteName(project: Project): string {
  const base = (parse(project.sourceUrl).domainWithoutSuffix ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30).replace(/-+$/, '')
  const tail = project.id.toLowerCase().replace(/[^a-z0-9]/g, '').slice(-6)
  return [base || 'site', 'concept', tail].filter(Boolean).join('-')
}
