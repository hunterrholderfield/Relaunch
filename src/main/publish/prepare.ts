import { readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { load } from 'cheerio'
import type { Redirect } from './redirects'

/** Site files keyed by path relative to the site root, with forward slashes. */
export type SiteFiles = Map<string, Buffer>
export type Target = 'vercel' | 'netlify' | 'cloudflare-temp'

export const MARKER_PATH = '.well-known/relaunch.txt'
export const markerText = (projectId: string) => `relaunch:${projectId}\n`

/** Host config is always generated here, so versions written by the model are ignored. */
const HOST_CONFIG = new Set(['vercel.json', '_headers', '_redirects', 'netlify.toml', 'wrangler.toml', 'wrangler.json', 'wrangler.jsonc'])

/** Reads the built site. Symlinks are skipped so nothing outside the folder can be published. */
export async function readSite(dir: string): Promise<SiteFiles> {
  const files: SiteFiles = new Map()
  const walk = async (abs: string, rel: string): Promise<void> => {
    for (const e of await readdir(abs, { withFileTypes: true })) {
      if ((e.name.startsWith('.') && e.name !== '.well-known') || e.name === 'node_modules' || e.name === 'Thumbs.db') continue
      const path = rel ? `${rel}/${e.name}` : e.name
      if (e.isDirectory()) await walk(join(abs, e.name), path)
      else if (e.isFile() && !HOST_CONFIG.has(path)) files.set(path, await readFile(join(abs, e.name)))
    }
  }
  const exists = await stat(join(dir, 'index.html')).then(s => s.isFile(), () => false)
  if (!exists) throw new Error('There is no built website to publish yet. Build the site first.')
  await walk(dir, '')
  return files
}

/** "about.html" → "/about", "blog/index.html" → "/blog", "index.html" → "/". */
export function cleanPath(file: string): string {
  const p = '/' + file.replace(/^\/+/, '').replace(/(^|\/)index\.html?$/i, '$1').replace(/\.html?$/i, '')
  return p.length > 1 ? p.replace(/\/+$/, '') : p
}
const isHtml = (p: string) => /\.html?$/i.test(p)

export interface PrepareOptions {
  host: Target
  mode: 'preview' | 'live'
  ribbon?: boolean
  projectId: string
  /** Live only. Host name visitors end up on, e.g. "www.example.com". */
  primaryHost?: string
  /** Live only. Host names whose absolute URLs should become the primary one. */
  ownHosts?: string[]
  redirects?: Redirect[]
}

/** Returns a new set of files ready to upload. Never touches the input or the disk. */
export function prepareSite(input: SiteFiles, opts: PrepareOptions): SiteFiles {
  const out: SiteFiles = new Map()
  const preview = opts.mode === 'preview'
  const own = new Set([...(opts.ownHosts ?? []), ...(opts.primaryHost ? [opts.primaryHost] : [])].map(h => h.toLowerCase()))
  const absolute = (text: string) => preview || !opts.primaryHost ? text : rewriteAbsolute(text, own, opts.primaryHost, input)

  for (const [path, data] of input) {
    if (preview && (path === 'robots.txt' || /(^|\/)sitemap[^/]*\.xml$/i.test(path))) continue
    if (isHtml(path)) out.set(path, Buffer.from(preparePage(data.toString('utf8'), path, input, { preview, ribbon: preview && !!opts.ribbon, absolute })))
    else if (path === 'robots.txt' || /(^|\/)sitemap[^/]*\.xml$/i.test(path)) out.set(path, Buffer.from(absolute(data.toString('utf8'))))
    else out.set(path, data)
  }

  if (preview) {
    out.set('robots.txt', Buffer.from('# Private concept preview. Please do not index.\nUser-agent: *\nDisallow: /\n'))
  } else {
    if (opts.primaryHost && !out.has('sitemap.xml')) out.set('sitemap.xml', Buffer.from(sitemap(input, opts.primaryHost)))
    if (!out.has('robots.txt')) {
      out.set('robots.txt', Buffer.from(`User-agent: *\nAllow: /\n${opts.primaryHost ? `\nSitemap: https://${opts.primaryHost}/sitemap.xml\n` : ''}`))
    }
    out.set(MARKER_PATH, Buffer.from(markerText(opts.projectId)))
  }

  const headers: [string, string][] = [['X-Content-Type-Options', 'nosniff'], ['Referrer-Policy', 'strict-origin-when-cross-origin']]
  if (preview) headers.push(['X-Robots-Tag', 'noindex, nofollow'])
  const redirects = preview ? [] : opts.redirects ?? []
  if (opts.host === 'vercel') out.set('vercel.json', Buffer.from(JSON.stringify(vercelConfig(headers, redirects), null, 2)))
  else {
    out.set('_headers', Buffer.from(`/*\n${headers.map(([k, v]) => `  ${k}: ${v}`).join('\n')}\n`))
    if (opts.host === 'netlify' && redirects.length) out.set('_redirects', Buffer.from(netlifyRedirects(redirects)))
  }
  return out
}

function preparePage(html: string, file: string, files: SiteFiles, o: { preview: boolean; ribbon: boolean; absolute(s: string): string }): string {
  const $ = load(html)
  if (!$('base[href]').length) {
    const fix = (v: string) => rootUrl(v, file, files)
    for (const attr of ['href', 'src', 'poster', 'action', 'data-src']) {
      $(`[${attr}]`).each((_, el) => { const v = $(el).attr(attr); if (v) $(el).attr(attr, fix(v)) })
    }
    for (const attr of ['srcset', 'imagesrcset']) {
      $(`[${attr}]`).each((_, el) => {
        const v = $(el).attr(attr)
        if (v && !v.includes('data:')) $(el).attr(attr, v.split(/,\s+/).map(c => c.trim().replace(/^\S+/, fix)).join(', '))
      })
    }
    const css = (s: string) => s.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g, (_m, q: string, u: string) => `url(${q}${fix(u.trim())}${q})`)
    $('[style*="url("]').each((_, el) => { $(el).attr('style', css($(el).attr('style')!)) })
    $('style').each((_, el) => { const t = $(el).html() ?? ''; if (t.includes('url(')) $(el).text(css(t)) })
  }
  if (o.preview) {
    $('meta[name="robots" i], meta[name="googlebot" i], link[rel="canonical" i]').remove()
    $('head').prepend('<meta name="robots" content="noindex,nofollow">')
    if (o.ribbon) $('body').append(RIBBON)
  } else {
    // A leftover "noindex" would hide the live site from Google.
    $('meta[name="robots" i], meta[name="googlebot" i]').each((_, el) => { if (/noindex|none/i.test($(el).attr('content') ?? '') && !/(^|\/)404\.html?$/i.test(file)) $(el).remove() })
    $('link[rel="canonical" i][href], link[rel="alternate" i][hreflang][href]').each((_, el) => { $(el).attr('href', o.absolute($(el).attr('href')!)) })
    $('meta[property^="og:"][content], meta[name^="twitter:"][content]').each((_, el) => { $(el).attr('content', o.absolute($(el).attr('content')!)) })
    $('script[type="application/ld+json"]').each((_, el) => { $(el).text(o.absolute($(el).text())) })
  }
  return $.html()
}

const RIBBON = '<div role="note" data-relaunch-ribbon style="all:initial;position:fixed;left:12px;bottom:12px;z-index:2147483000;pointer-events:none;'
  + 'max-width:calc(100vw - 24px);box-sizing:border-box;padding:6px 11px;border-radius:999px;background:rgba(17,19,24,.84);color:#fff;'
  + 'font:500 11px/1.35 system-ui,-apple-system,\'Segoe UI\',Roboto,sans-serif">Concept redesign, not the official website</div>'

/** Relative links become root-absolute and lose ".html", so pages work the same with clean URLs at any depth. */
function rootUrl(value: string, file: string, files: SiteFiles): string {
  const v = value.trim()
  if (!v || v.startsWith('#') || v.startsWith('//') || /^[a-z][a-z0-9+.-]*:/i.test(v)) return value
  let u: URL
  try { u = new URL(v, `http://site.invalid/${file.split('/').map(encodeURIComponent).join('/')}`) } catch { return value }
  return pagePath(u.pathname, files) + u.search + u.hash
}

/** Clean form of a URL path when it names a page of this site; otherwise unchanged. */
function pagePath(pathname: string, files: SiteFiles): string {
  const rel = safeDecode(pathname).replace(/^\/+/, '')
  if (isHtml(rel) && files.has(rel)) return encodeURI(cleanPath(rel))
  const bare = rel.replace(/\/+$/, '')
  if (!files.has(rel) && bare && (files.has(`${bare}.html`) || files.has(`${bare}/index.html`))) return encodeURI(`/${bare}`)
  return pathname
}

function rewriteAbsolute(text: string, own: Set<string>, primary: string, files: SiteFiles): string {
  return text.replace(/https?:(\\?\/)\1([a-z0-9.-]+)((?:\\?\/[^\s<>"'\\]*)*)/gi, (m, slash: string, host: string, path: string) => {
    if (!own.has(host.toLowerCase())) return m
    const plain = path.replaceAll('\\/', '/')
    const [, p = '', rest = ''] = /^([^?#]*)(.*)$/.exec(plain)!
    const url = `https://${primary}${p ? pagePath(p, files) : ''}${rest}`
    return slash === '\\/' ? url.replaceAll('/', '\\/') : url
  })
}

export function safeDecode(s: string): string { try { return decodeURIComponent(s) } catch { return s } }

export function sitePages(files: SiteFiles): string[] {
  return [...files.keys()].filter(p => isHtml(p) && !/(^|\/)(404|500)\.html?$/i.test(p)).map(cleanPath).sort()
}

function sitemap(files: SiteFiles, host: string): string {
  const xml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;')
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${sitePages(files)
    .map(p => `  <url><loc>${xml(`https://${host}${encodeURI(p)}`)}</loc></url>`).join('\n')}\n</urlset>\n`
}

// ── Host formats ──

function vercelConfig(headers: [string, string][], redirects: Redirect[]) {
  const escape = (p: string) => p.replace(/[\\.:*+?(){}[\]|^$]/g, c => (c === '.' ? c : `\\${c}`))
  return {
    $schema: 'https://openapi.vercel.sh/vercel.json',
    cleanUrls: true,
    trailingSlash: false,
    headers: [{ source: '/(.*)', headers: headers.map(([key, value]) => ({ key, value })) }],
    ...(redirects.length ? {
      // Vercel does not document whether it compares encoded or plain paths, so accented addresses get both.
      redirects: redirects.flatMap(r => [...new Set([r.from, safeDecode(r.from)])].map(from => ({
        source: escape(from),
        ...(r.query.length ? { has: r.query.map(([key, value]) => ({ type: 'query', key, value: { eq: value } })) } : {}),
        destination: escape(r.to),
        statusCode: 301,
      }))).slice(0, 2048),
    } : {}),
  }
}

function netlifyRedirects(redirects: Redirect[]): string {
  // "!" is only used with a query: those addresses share a path with a real page, which would otherwise win.
  return redirects.map(r => [r.from, ...r.query.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`), r.to, r.query.length ? '301!' : '301'].join(' ')).join('\n') + '\n'
}
