import { createHash, randomBytes } from 'node:crypto'
import type { LiveHost, RequiredRecord } from './host'
import { HttpError, pool, type Request, type Sleep } from './http'

const API = 'https://api.netlify.com/api/v1'
/** Netlify's documented values for DNS managed elsewhere. */
const APEX_IP = '75.2.60.5'

export function netlifyHost(request: Request, token: string, wait: Sleep): LiveHost {
  const id = encodeURIComponent
  const call = <T = any>(path: string, o: Parameters<Request>[1] = {}) => request<T>(`${API}${path}`, { token, ...o })
  const challenge = (siteId: string) => `curbpeal-${createHash('sha256').update(siteId).digest('hex').slice(0, 24)}`

  return {
    kind: 'netlify',

    async verifyToken() { await call('/user', { retries: 1 }) },

    async ensureSite(ctx, name, siteId) {
      if (siteId) {
        try {
          const s = await call(`/sites/${id(siteId)}`, { signal: ctx.signal })
          return { id: s.id, name: s.name }
        } catch (e) { if (!(e instanceof HttpError && e.status === 404)) throw e }
      }
      let wanted = name.slice(0, 63).replace(/-+$/, '')
      for (let i = 0; ; i++) {
        try {
          // Links are already clean, so Netlify's own link rewriting (which adds slashes) stays off.
          const s = await call('/sites', { method: 'POST', json: { name: wanted, processing_settings: { html: { pretty_urls: false } } }, signal: ctx.signal })
          return { id: s.id, name: s.name }
        } catch (e) {
          if (!(e instanceof HttpError && e.status === 422) || i >= 3) throw e
          wanted = `${name.slice(0, 54).replace(/-+$/, '')}-${randomBytes(3).toString('hex')}` // name taken
        }
      }
    },

    async publish(ctx, site, files) {
      const digest: Record<string, string> = {}
      const bySha = new Map<string, { path: string; data: Buffer }>()
      for (const [path, data] of files) {
        if (/[#?]/.test(path)) { ctx.log('warn', `Skipped ${path}: Netlify does not accept # or ? in file names.`); continue }
        const sha = createHash('sha1').update(data).digest('hex')
        digest[`/${path}`] = sha
        bySha.set(sha, { path, data })
      }
      let d = await call(`/sites/${id(site.id)}/deploys`, { method: 'POST', json: { files: digest, async: true }, signal: ctx.signal })
      const poll = async (until: (state: string) => boolean) => {
        for (let i = 0; !until(d.state); i++) {
          if (d.state === 'error') throw new Error(`Netlify could not publish the site.${d.error_message ? ` It says: ${d.error_message}` : ''}`)
          if (i >= 200) throw new Error('Netlify is taking unusually long to publish. Check app.netlify.com, then try again.')
          await wait(i < 5 ? 1000 : 3000, ctx.signal)
          d = await call(`/deploys/${id(d.id)}`, { signal: ctx.signal })
        }
      }
      if (!d.required) await poll(s => ['prepared', 'uploading', 'uploaded', 'ready'].includes(s))
      const required: string[] = d.required ?? []
      if (required.length) ctx.log('info', `Uploading ${required.length} ${required.length === 1 ? 'file' : 'files'} to Netlify.`)
      await pool(required, 5, async sha => {
        const f = bySha.get(sha)
        if (f) await call(`/deploys/${id(d.id)}/files/${f.path.split('/').map(id).join('/')}`, { method: 'PUT', bytes: f.data, signal: ctx.signal })
      })
      await poll(s => s === 'ready')
      return `https://${site.name}.netlify.app`
    },

    async attachDomains(ctx, site, names) {
      const target = `${site.name}.netlify.app`
      const whole = names.length > 1
      const warnings: string[] = []
      const records: RequiredRecord[] = []
      const attach = (name: string, extra: object = {}) =>
        call(`/sites/${id(site.id)}`, { method: 'PATCH', json: { custom_domain: name, ...extra }, signal: ctx.signal })

      let primary = names[0]!
      if (whole) {
        // Netlify adds the other of apex/www itself and redirects it to the primary.
        try { await attach(primary) } catch (e) {
          if (!(e instanceof HttpError && e.status === 422)) throw e
          primary = names[1]!
          try { await attach(primary) } catch (err) { throw taken(err, primary) }
        }
        const apex = names.find(n => !n.startsWith('www.'))!
        records.push(
          { type: 'A', fqdn: apex, value: APEX_IP, why: 'Points the domain at the new website.' },
          { type: 'CNAME', fqdn: `www.${apex}`, value: target, why: `Points www.${apex} at the new website.` },
        )
      } else {
        try { await attach(primary) } catch (e) {
          if (!(e instanceof HttpError && e.status === 422)) throw e
          const parent = primary.split('.').slice(1).join('.')
          records.push({ type: 'TXT', fqdn: `netlify-challenge.${parent}`, value: challenge(site.id), why: 'Proves to Netlify that you control this domain. Add this first.' })
          warnings.push(`Netlify did not accept ${primary} yet. It usually wants the netlify-challenge record first; Curbpeal tries again each time you check. If it still fails, the name may be in use on another Netlify site.`)
        }
        records.push({ type: 'CNAME', fqdn: primary, value: target, why: `Points ${primary} at the new website.` })
      }
      warnings.push('Netlify\'s free plan pauses every site on the account when its monthly credits run out (300 credits; each publish uses 15). Consider a paid plan for a live business website.')
      return { primary, records, warnings }
    },

    async nudge(site, names, dnsReady) {
      try {
        const s = await call(`/sites/${id(site.id)}`, { retries: 1 })
        if (!names.includes(s.custom_domain)) {
          await call(`/sites/${id(site.id)}`, { method: 'PATCH', json: { custom_domain: names[0], ...(names.length === 1 ? { txt_record_value: challenge(site.id) } : {}) }, retries: 1 })
        }
        if (dnsReady && !s.ssl) await call(`/sites/${id(site.id)}/ssl`, { method: 'POST', retries: 1 })
      } catch { /* still waiting */ }
    },
  }
}

function taken(e: unknown, name: string): unknown {
  return e instanceof HttpError && e.status === 422
    ? new Error(`Netlify did not accept ${name}. It is probably connected to another Netlify site; remove it there first, then try again. ${e.message}`) : e
}
