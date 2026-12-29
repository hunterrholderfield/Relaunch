import type { BrowserPage, PageBrowser } from '../contracts'

export type ImageType = 'image/jpeg' | 'image/png' | 'image/webp' | 'image/gif'
export interface ModelImage { data: string; mediaType: ImageType }

/** Reads type and pixel size from the file header, ignoring the (untrusted) extension. */
export function sniff(b: Buffer): { type: ImageType; width: number; height: number } | undefined {
  if (b.length > 24 && b.readUInt32BE(0) === 0x89504e47) return { type: 'image/png', width: b.readUInt32BE(16), height: b.readUInt32BE(20) }
  if (b.length > 10 && b.toString('latin1', 0, 4) === 'GIF8') return { type: 'image/gif', width: b.readUInt16LE(6), height: b.readUInt16LE(8) }
  if (b.length > 30 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') {
    const kind = b.toString('latin1', 12, 16)
    if (kind === 'VP8X') return { type: 'image/webp', width: 1 + b.readUIntLE(24, 3), height: 1 + b.readUIntLE(27, 3) }
    if (kind === 'VP8 ') return { type: 'image/webp', width: b.readUInt16LE(26) & 0x3fff, height: b.readUInt16LE(28) & 0x3fff }
    if (kind === 'VP8L') { const n = b.readUInt32LE(21); return { type: 'image/webp', width: 1 + (n & 0x3fff), height: 1 + ((n >>> 14) & 0x3fff) } }
  }
  if (b.length > 4 && b[0] === 0xff && b[1] === 0xd8) {
    for (let i = 2; i + 9 < b.length;) {
      if (b[i] !== 0xff) { i++; continue }
      const m = b[i + 1]
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { type: 'image/jpeg', height: b.readUInt16BE(i + 5), width: b.readUInt16BE(i + 7) }
      if (m === 0xff || (m >= 0xd0 && m <= 0xd9) || m === 0x01) { i += m === 0xff ? 1 : 2; continue }
      i += 2 + b.readUInt16BE(i + 2)
    }
  }
  return undefined
}

interface Drawn { data: string; width: number; height: number }

/**
 * Resizing, converting and slicing images on a canvas in the app's own browser, so the app needs no
 * native image library. Everything degrades to "undefined" when the browser cannot help.
 */
export class ImageLab {
  private page?: Promise<BrowserPage | undefined>
  constructor(private browser: PageBrowser, private hostUrl: () => Promise<string>, private signal?: AbortSignal) {}

  private open() {
    return this.page ??= (async () => {
      try { return await this.browser.open(await this.hostUrl(), { width: 400, height: 300, timeoutMs: 15_000, signal: this.signal }) } catch { return undefined }
    })()
  }

  private async draw(src: Buffer, mime: string, o: { maxWidth: number; maxEdge: number; type: string; quality: number; sliceHeight?: number; maxSlices?: number }): Promise<Drawn[] | undefined> {
    if (src.length > 25_000_000) return undefined
    const page = await this.open()
    if (!page) return undefined
    const script = `(async () => {
      const o = ${JSON.stringify(o)}, img = new Image()
      img.src = ${JSON.stringify(`data:${mime};base64,${src.toString('base64')}`)}
      await img.decode()
      const w = img.naturalWidth || 800, h = img.naturalHeight || 600, out = []
      const step = o.sliceHeight ? Math.min(h, Math.round(o.sliceHeight * w / Math.min(w, o.maxWidth))) : h
      for (let y = 0; y < h && out.length < (o.maxSlices || 1); y += step) {
        const sh = Math.min(step, h - y), k = Math.min(1, o.maxWidth / w, o.maxEdge / Math.max(w, sh))
        const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(w * k)); c.height = Math.max(1, Math.round(sh * k))
        const g = c.getContext('2d')
        if (o.type === 'image/jpeg') { g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height) }
        g.drawImage(img, 0, y, w, sh, 0, 0, c.width, c.height)
        const url = c.toDataURL(o.type, o.quality)
        out.push({ data: url.startsWith('data:' + o.type) ? url.slice(url.indexOf(',') + 1) : '', width: c.width, height: c.height })
      }
      return out
    })()`
    try {
      const out = await page.evaluate<Drawn[]>(script)
      return Array.isArray(out) && out.length && out.every(d => d?.data) ? out : undefined
    } catch { return undefined }
  }

  /** An image Claude can look at: supported type, no edge over maxEdge. */
  async forModel(src: Buffer, mimeHint = 'image/png', maxEdge = 1500): Promise<ModelImage | undefined> {
    const s = sniff(src)
    if (s && Math.max(s.width, s.height) <= maxEdge && src.length < 3_000_000) return { data: src.toString('base64'), mediaType: s.type }
    const [d] = await this.draw(src, s?.type ?? mimeHint, { maxWidth: maxEdge, maxEdge, type: 'image/jpeg', quality: 0.82 }) ?? []
    return d && { data: d.data, mediaType: 'image/jpeg' }
  }

  /** Cuts a tall page screenshot into readable pieces, top to bottom. */
  async slices(src: Buffer, maxSlices: number): Promise<ModelImage[]> {
    const s = sniff(src)
    if (!s) return []
    if (s.height > 1500) {
      const cut = await this.draw(src, s.type, { maxWidth: 1280, maxEdge: 1500, type: 'image/jpeg', quality: 0.75, sliceHeight: 1500, maxSlices })
      if (cut) return cut.map(d => ({ data: d.data, mediaType: 'image/jpeg' as const }))
    }
    // Claude scales it down itself. Requests with few images may have edges up to 8000px.
    return Math.max(s.width, s.height) <= 8000 && src.length < 5_000_000 ? [{ data: src.toString('base64'), mediaType: s.type }] : []
  }

  /** Smaller WebP for the web, or undefined when the original is already the better file. */
  async forWeb(src: Buffer, maxWidth: number): Promise<{ data: Buffer; width: number; height: number } | undefined> {
    const s = sniff(src)
    if (!s || s.type === 'image/gif') return undefined
    const [d] = await this.draw(src, s.type, { maxWidth, maxEdge: 4000, type: 'image/webp', quality: 0.82 }) ?? []
    if (!d) return undefined
    const data = Buffer.from(d.data, 'base64')
    return data.length < src.length ? { data, width: d.width, height: d.height } : undefined
  }

  async close() { await (await this.page)?.close().catch(() => {}); this.page = undefined }
}
