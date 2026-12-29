import { request } from 'node:https'
import { Readable } from 'node:stream'
import { load } from 'cheerio'
import { isPrivateHost, toUrl } from './urls'

export const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36'

export class TooLarge extends Error {}
export interface Fetched { url: string; status: number; type: string; body: Buffer }
/** fetch() for the one host whose bad certificate has already been reported to the user. No cookies or secrets are ever sent. */
const fetchBadCert = (u: URL, method: string, headers: Record<string, string>, signal: AbortSignal) => new Promise<Response>((ok, bad) => {
  request(u, { method, headers, signal, rejectUnauthorized: false }, (res) => {
    const h = new Headers()
    for (const [k, v] of Object.entries(res.headers)) if (v !== undefined) h.set(k, String(v))
    const status = res.statusCode ?? 0
    const empty = method === 'HEAD' || status === 204 || status === 304
    if (empty) res.resume()
    ok(new Response(empty ? null : (Readable.toWeb(res) as unknown as ReadableStream), { status: status < 200 || status > 599 ? 502 : status, headers: h }))
  }).on('error', bad).end()
})
/** Size-limited download. Redirects are followed by hand so each hop can be checked. */
export async function fetchLimited(url: string, o: { site: string; maxBytes: number; timeoutMs?: number; signal?: AbortSignal; method?: 'GET' | 'HEAD'; accept?: string; badCertHost?: string }): Promise<Fetched> {
  const siteHost = new URL(o.site).host
  const signal = AbortSignal.any([AbortSignal.timeout(o.timeoutMs ?? 20_000), ...(o.signal ? [o.signal] : [])])
  let current = url
  for (let hop = 0; hop < 8; hop++) {
    const u = toUrl(current)
    if (!u) throw new Error('Not a web address')
    if (u.host !== siteHost && isPrivateHost(u.hostname)) throw new Error('Address on a private network')
    const method = o.method ?? 'GET', headers = { 'user-agent': BROWSER_UA, referer: o.site, accept: o.accept ?? '*/*' }
    const res = u.protocol === 'https:' && u.hostname === o.badCertHost ? await fetchBadCert(u, method, headers, signal) : await fetch(u, { method, redirect: 'manual', signal, headers })
    const next = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null
    if (next) { await res.body?.cancel(); current = new URL(next, u).href; continue }
    const chunks: Uint8Array[] = []
    let size = 0
    if (o.method !== 'HEAD' && res.body) {
      if (Number(res.headers.get('content-length')) > o.maxBytes) { await res.body.cancel(); throw new TooLarge('File too large') }
      for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
        size += chunk.length
        if (size > o.maxBytes) throw new TooLarge('File too large')
        chunks.push(chunk)
      }
    } else await res.body?.cancel()
    return { url: u.href, status: res.status, type: res.headers.get('content-type') ?? '', body: Buffer.concat(chunks) }
  }
  throw new Error('Too many redirects')
}

export interface FileInfo { ext: string; width?: number; height?: number }
/** Identifies a file from its bytes; the server's content type is not trusted. */
export function sniff(b: Buffer): FileInfo | undefined {
  const ascii = (from: number, to: number) => b.toString('latin1', from, to)
  try {
    if (b.length > 24 && ascii(1, 4) === 'PNG') return { ext: '.png', width: b.readUInt32BE(16), height: b.readUInt32BE(20) }
    if (ascii(0, 4) === 'GIF8') return { ext: '.gif', width: b.readUInt16LE(6), height: b.readUInt16LE(8) }
    if (b[0] === 0xff && b[1] === 0xd8) return { ext: '.jpg', ...jpegSize(b) }
    if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return { ext: '.webp', ...webpSize(b) }
    if (ascii(4, 8) === 'ftyp' && /avi[fs]/.test(ascii(8, 32))) {
      const at = b.indexOf('ispe', 0, 'latin1')
      return { ext: '.avif', ...(at > 0 && at + 16 <= b.length ? { width: b.readUInt32BE(at + 8), height: b.readUInt32BE(at + 12) } : {}) }
    }
    if (ascii(0, 5) === '%PDF-') return { ext: '.pdf' }
    if (b.length > 22 && b.readUInt32LE(0) === 0x00010000) return { ext: '.ico', width: b[6] || 256, height: b[7] || 256 }
  } catch { return undefined }
  if (/<svg[\s>]/i.test(b.toString('utf8', 0, 4096)) && !/<html[\s>]/i.test(b.toString('utf8', 0, 1024))) return { ext: '.svg' }
  return undefined
}
function jpegSize(b: Buffer): { width?: number; height?: number } {
  for (let i = 2; i + 9 < b.length;) {
    if (b[i] !== 0xff) { i++; continue }
    const m = b[i + 1]!
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { height: b.readUInt16BE(i + 5), width: b.readUInt16BE(i + 7) }
    i += m === 0xff ? 1 : (m >= 0xd0 && m <= 0xd9) || m === 1 ? 2 : 2 + b.readUInt16BE(i + 2)
  }
  return {}
}
function webpSize(b: Buffer): { width?: number; height?: number } {
  const kind = b.toString('latin1', 12, 16)
  if (kind === 'VP8X') return { width: 1 + b.readUIntLE(24, 3), height: 1 + b.readUIntLE(27, 3) }
  if (kind === 'VP8 ') return { width: b.readUInt16LE(26) & 0x3fff, height: b.readUInt16LE(28) & 0x3fff }
  if (kind === 'VP8L') { const n = b.readUInt32LE(21); return { width: 1 + (n & 0x3fff), height: 1 + ((n >>> 14) & 0x3fff) } }
  return {}
}

const SVG_TAGS = new Set(('svg g defs symbol use title desc path rect circle ellipse line polyline polygon text tspan textPath image switch marker pattern mask clipPath view style '
  + 'linearGradient radialGradient stop filter feBlend feColorMatrix feComponentTransfer feComposite feConvolveMatrix feDiffuseLighting feDisplacementMap feDistantLight feDropShadow feFlood '
  + 'feFuncA feFuncB feFuncG feFuncR feGaussianBlur feImage feMerge feMergeNode feMorphology feOffset fePointLight feSpecularLighting feSpotLight feTile feTurbulence').split(' '))
const safeCss = (css: string) => /\\|javascript:|expression\s*\(|@import|-moz-binding|behavior\s*:/i.test(css) ? '' : css.replace(/url\(\s*(['"]?)(?!\s*['"]?#)[^)]*\)/gi, 'none')
/** SVG files can carry scripts and remote references. Keeps drawing elements only; undefined when nothing usable is left. */
export function sanitizeSvg(source: string): { svg: string; width?: number; height?: number } | undefined {
  const $ = load(source.replace(/^\uFEFF/, '').replace(/<!DOCTYPE[^>[]*(?:\[[\s\S]*?\])?[^>]*>/gi, '').replace(/<\?[\s\S]*?\?>/g, ''), { xml: { xmlMode: true, decodeEntities: true } })
  const root = $.root().children('svg').first()
  if (!root.length) return undefined
  root.find('*').contents().add(root.contents()).each((_, n) => { if (n.type === 'comment' || n.type === 'directive') $(n).remove() })
  root.find('*').each((_, el) => { if (!SVG_TAGS.has(el.tagName)) $(el).remove() })
  root.add(root.find('*')).each((_, node) => {
    const el = node as unknown as { tagName: string; attribs: Record<string, string> }
    for (const [name, value] of Object.entries(el.attribs)) {
      const n = name.toLowerCase()
      const drop = n.startsWith('on') || !/^[a-z_][\w.-]*(?::[a-z][\w.-]*)?$/i.test(name) || (n.startsWith('xmlns:') && n !== 'xmlns:xlink')
        || (n.includes(':') && !/^(?:xlink:href|xmlns:xlink|xml:space|xml:lang)$/.test(n))
        || (/(?:^|:)href$|^src$/.test(n) && !/^\s*(?:#|data:image\/(?:png|jpe?g|gif|webp);)/i.test(value))
      if (drop) delete el.attribs[name]
      else if (/url\(|javascript:|\\/i.test(value) || n === 'style') { if (!/href$/.test(n)) el.attribs[name] = safeCss(value) }
    }
    if (el.tagName === 'style') $(node).text(safeCss($(node).text()))
  })
  root.attr('xmlns', 'http://www.w3.org/2000/svg')
  if (!root.children().length) return undefined
  const box = (root.attr('viewBox') ?? '').trim().split(/[\s,]+/).map(Number)
  const dim = (name: string, i: number) => { const a = root.attr(name); const n = a && !a.includes('%') ? parseFloat(a) : NaN; return n > 0 ? n : box[i]! > 0 ? box[i] : undefined }
  const width = dim('width', 2), height = dim('height', 3)
  return { svg: $.xml(root), ...(width && height ? { width: Math.round(width), height: Math.round(height) } : {}) }
}
