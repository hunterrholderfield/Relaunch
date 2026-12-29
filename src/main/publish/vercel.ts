import { createHash } from 'node:crypto'
import type { HostContext, LiveHost, RequiredRecord, Site } from './host'
import { HttpError, pool, type Request, type Sleep } from './http'

const API = 'https://api.vercel.com'

export function vercelHost(request: Request, token: string, team: string | undefined, wait: Sleep): LiveHost {
  const teamParam: Record<string, string> = team ? { [team.startsWith('team_') ? 'teamId' : 'slug']: team } : {}
  const url = (path: string, query: Record<string, string> = {}) => {
    const q = new URLSearchParams({ ...query, ...teamParam }).toString()
    return `${API}${path}${q ? `?${q}` : ''}`
  }
  const id = encodeURIComponent

  /** New projects can sit behind a Vercel login; the client must be able to open the link. */
  const makePublic = (ctx: HostContext, projectId: string) =>
    request(url(`/v9/projects/${id(projectId)}`), { method: 'PATCH', token, json: { ssoProtection: null }, signal: ctx.signal })
      .catch(e => {
        if (!(e instanceof HttpError)) throw e
        ctx.log('warn', 'Could not switch off Vercel\'s login protection for this site. If the link asks for a login, turn off Deployment Protection in the Vercel project settings.')
      })

  return {
    kind: 'vercel',

    async verifyToken() { await request(url(team ? '/v10/projects' : '/v2/user', team ? { limit: '1' } : {}), { token, retries: 1 }) },

    async ensureSite(ctx, name, siteId) {
      for (const known of [siteId, name]) {
        if (!known) continue
        try {
          const p = await request(url(`/v9/projects/${id(known)}`), { token, signal: ctx.signal })
          await makePublic(ctx, p.id)
          return { id: p.id, name: p.name, teamId: team }
        } catch (e) { if (!(e instanceof HttpError && e.status === 404)) throw e }
      }
      const p = await request(url('/v11/projects'), { method: 'POST', token, json: { name, ssoProtection: null }, signal: ctx.signal })
      await makePublic(ctx, p.id)
      return { id: p.id, name: p.name, teamId: team }
    },

    async publish(ctx, site, files) {
      const list = [...files].map(([file, data]) => ({ file, data, sha: createHash('sha1').update(data).digest('hex') }))
      const create = () => request(url('/v13/deployments', { skipAutoDetectionConfirmation: '1', forceNew: '1' }), {
        method: 'POST', token, signal: ctx.signal,
        json: {
          name: site.name, project: site.id, target: 'production',
          files: list.map(f => ({ file: f.file, sha: f.sha, size: f.data.length })),
          projectSettings: { framework: null, buildCommand: null, installCommand: null, outputDirectory: null },
        },
      })
      let deployment: any
      try { deployment = await create() } catch (e) {
        if (!(e instanceof HttpError) || e.code !== 'missing_files') throw e
        const missing = new Set<string>((e.body as any)?.error?.missing ?? (e.body as any)?.missing ?? list.map(f => f.sha))
        const uploads = [...new Map(list.filter(f => missing.has(f.sha)).map(f => [f.sha, f])).values()]
        ctx.log('info', `Uploading ${uploads.length} ${uploads.length === 1 ? 'file' : 'files'} to Vercel.`)
        await pool(uploads, 6, f => request(url('/v2/files'), { method: 'POST', token, bytes: f.data, headers: { 'x-vercel-digest': f.sha }, signal: ctx.signal }))
        deployment = await create()
      }

      for (let i = 0; !(deployment.readyState === 'READY' && deployment.aliasAssigned); i++) {
        if (['ERROR', 'CANCELED', 'BLOCKED'].includes(deployment.readyState)) {
          throw new Error(`Vercel could not publish the site.${deployment.errorMessage ? ` It says: ${deployment.errorMessage}` : ' Open the project on vercel.com to see why.'}`)
        }
        if (deployment.aliasError) throw new Error(`Vercel published the site but could not give it its address. It says: ${deployment.aliasError.message}`)
        // Ready but the address is slow to be recorded: good enough after a while.
        if (deployment.readyState === 'READY' && i >= 20) break
        if (i >= 200) throw new Error('Vercel is taking unusually long to publish. Check vercel.com, then try again.')
        await wait(i < 5 ? 1000 : 3000, ctx.signal)
        deployment = await request(url(`/v13/deployments/${id(deployment.id)}`), { token, signal: ctx.signal })
      }
      return `https://${stableAlias(deployment.alias, site.name) ?? deployment.url}`
    },

    async attachDomains(ctx, site, names) {
      const [primary, ...others] = names as [string, ...string[]]
      const records: RequiredRecord[] = []
      for (const name of [primary, ...others]) {
        const want = name === primary ? { redirect: null } : { redirect: primary, redirectStatusCode: 308 }
        const path = `/v9/projects/${id(site.id)}/domains/${id(name)}`
        let d: any
        try {
          d = await request(url(path), { token, signal: ctx.signal })
          if ((d.redirect ?? null) !== want.redirect) d = await request(url(path), { method: 'PATCH', token, json: want, signal: ctx.signal })
        } catch (e) {
          if (!(e instanceof HttpError && e.status === 404)) throw e
          try {
            d = await request(url(`/v10/projects/${id(site.id)}/domains`), { method: 'POST', token, json: { name, ...(want.redirect ? want : {}) }, signal: ctx.signal })
          } catch (err) {
            if (err instanceof HttpError && err.status === 409) throw new Error(`${name} is already connected to another Vercel project. Remove it there first, then try again. ${detail(err)}`.trim())
            throw err
          }
        }
        if (d?.verified === false) {
          for (const v of d.verification ?? []) {
            if (v.type === 'TXT') records.push({ type: 'TXT', fqdn: v.domain, value: v.value, why: 'Proves to Vercel that you control this domain.' })
          }
        }
      }
      for (const name of [primary, ...others]) {
        const c = await request(url(`/v6/domains/${id(name)}/config`, { projectIdOrName: site.id }), { token, signal: ctx.signal })
        const best = <T>(list: { rank: number; value: T }[] | undefined) => [...list ?? []].sort((a, b) => a.rank - b.rank)[0]?.value
        const apex = names.length > 1 && others.includes(name)
        if (apex) {
          const ip = best<string[]>(c.recommendedIPv4)?.[0]
          if (!ip) throw new Error('Vercel did not say which address the domain should use. Try again in a minute.')
          records.push({ type: 'A', fqdn: name, value: ip, why: 'Points the domain at the new website.' })
        } else {
          const target = best<string>(c.recommendedCNAME)
          if (!target) throw new Error('Vercel did not say which address the domain should use. Try again in a minute.')
          records.push({ type: 'CNAME', fqdn: name, value: target.replace(/\.$/, ''), why: `Points ${name} at the new website.` })
        }
      }
      return { primary, records, warnings: ['Vercel\'s free Hobby plan is for personal, non-commercial use only. Before a business website goes live there, move the Vercel account to Pro.'] }
    },

    async nudge(site, names) {
      for (const name of names) {
        const path = `/v9/projects/${id(site.id)}/domains/${id(name)}`
        try {
          const d = await request(url(path), { token, retries: 1 })
          if (d?.verified === false) await request(url(`${path}/verify`), { method: 'POST', token, retries: 1 })
        } catch { /* still waiting */ }
      }
    },
  }
}

const detail = (e: HttpError) => { const m = (e.body as any)?.error?.message; return typeof m === 'string' ? `Vercel says: ${m}` : '' }

/** Prefers project.vercel.app, then the shortest vercel.app name; never a one-off deployment address. */
function stableAlias(alias: string[] | undefined, name: string): string | undefined {
  const own = (alias ?? []).filter(a => a.endsWith('.vercel.app'))
  return own.find(a => a === `${name}.vercel.app`) ?? own.sort((a, b) => a.length - b.length)[0]
}
export type { Site }
