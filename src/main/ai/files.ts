import { promises as fs } from 'node:fs'
import path from 'node:path'

const TEXT = new Set(['html', 'css', 'js', 'svg', 'xml', 'txt', 'json', 'webmanifest'])
const BINARY = new Set(['png', 'jpg', 'jpeg', 'webp', 'avif', 'gif', 'ico', 'pdf', 'woff2', 'woff'])
export const MAX_TEXT_BYTES = 1_000_000
export const MAX_BINARY_BYTES = 25_000_000
const MAX_TOTAL_BYTES = 150_000_000
const MAX_FILES = 600

/** Message is written for Claude: it comes back as the tool result. */
export class ToolError extends Error { override name = 'ToolError' }

export const extOf = (p: string) => path.posix.extname(p).slice(1).toLowerCase()
export const isTextFile = (p: string) => TEXT.has(extOf(p))
export interface SiteFile { path: string; bytes: number; text?: string }

/** Validates an untrusted relative path. Purely lexical; see Folder.resolve for the on-disk part. */
export function cleanPath(input: string): string {
  const p = input.trim().replace(/\\/g, '/').replace(/^(\.\/)+/, '')
  const bad = (why: string) => new ToolError(`Path "${input.slice(0, 120)}" is not allowed: ${why}.`)
  if (!p) throw bad('it is empty')
  if (p.length > 180) throw bad('it is too long')
  if (p.startsWith('/') || /^[a-z]:/i.test(p)) throw bad('use a path relative to the site folder, without a leading slash')
  for (const s of p.split('/')) {
    if (s === '..' || s === '.' || s === '') throw bad('it must stay inside the folder')
    if (s.startsWith('.')) throw bad('hidden files are not allowed')
    if (/[<>:"|?*\u0000-\u001f]/.test(s) || /[. ]$/.test(s)) throw bad('it has characters that do not work on every system')
    if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(s)) throw bad('that name is reserved on Windows')
  }
  return p
}

/** A folder that untrusted paths cannot escape: no "..", no absolute paths, no symbolic links. */
export class Folder {
  constructor(readonly root: string) {}

  async resolve(input: string): Promise<{ rel: string; abs: string }> {
    const rel = cleanPath(input)
    let cur = this.root
    for (const seg of ['', ...rel.split('/')]) {
      cur = seg ? path.join(cur, seg) : cur
      const st = await fs.lstat(cur).catch((e: NodeJS.ErrnoException) => { if (e.code === 'ENOENT') return undefined; throw new ToolError(`"${rel}" cannot be opened.`) })
      if (!st) break
      if (st.isSymbolicLink()) throw new ToolError(`"${rel}" goes through a link and is not allowed.`)
    }
    return { rel, abs: path.join(this.root, ...rel.split('/')) }
  }

  async list(): Promise<{ path: string; bytes: number }[]> {
    const out: { path: string; bytes: number }[] = []
    const walk = async (dir: string, prefix: string) => {
      const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => [])
      for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        if (e.isDirectory()) await walk(path.join(dir, e.name), `${prefix}${e.name}/`)
        else if (e.isFile()) out.push({ path: prefix + e.name, bytes: (await fs.stat(path.join(dir, e.name))).size })
      }
    }
    await walk(this.root, '')
    return out
  }

  async exists(input: string) {
    const { abs } = await this.resolve(input)
    return fs.stat(abs).then(s => s.isFile(), () => false)
  }

  async read(input: string, max = MAX_BINARY_BYTES): Promise<Buffer> {
    const { rel, abs } = await this.resolve(input)
    const st = await fs.stat(abs).catch(() => undefined)
    if (!st?.isFile()) throw new ToolError(`There is no file "${rel}".`)
    if (st.size > max) throw new ToolError(`"${rel}" is too large (${Math.round(st.size / 1024)} KB).`)
    return fs.readFile(abs)
  }
}

/** The one place the model may write: the project's site/ folder. */
export class SiteFolder extends Folder {
  override resolve(input: string) {
    // "site/index.html" and "index.html" mean the same file.
    return super.resolve(input.trim().replace(/\\/g, '/').replace(/^(\.?\/)?site\//, ''))
  }

  async readText(input: string) {
    if (!isTextFile(input)) throw new ToolError(`"${input}" is not a text file.`)
    return (await this.read(input, MAX_TEXT_BYTES * 2)).toString('utf8')
  }

  async writeText(input: string, content: string) {
    const { rel } = await this.resolve(input)
    if (!TEXT.has(extOf(rel))) throw new ToolError(`Cannot write "${rel}". Allowed types: ${[...TEXT].join(', ')}. Use use_asset for images.`)
    if (extOf(rel) === 'svg' && unsafeSvg(content)) throw new ToolError('SVG files must not contain scripts, event handlers or embedded HTML.')
    if (Buffer.byteLength(content) > MAX_TEXT_BYTES) throw new ToolError(`"${rel}" is over 1 MB. Split it up or make it smaller.`)
    return this.put(input, Buffer.from(content, 'utf8'))
  }

  async writeBinary(input: string, data: Buffer) {
    const { rel } = await this.resolve(input)
    const ext = extOf(rel)
    if (!BINARY.has(ext) && ext !== 'svg') throw new ToolError(`Cannot copy a .${ext} file into the site.`)
    if (ext === 'svg' && unsafeSvg(data.toString('utf8'))) throw new ToolError('This SVG contains scripts or embedded HTML and was not copied. Redraw it as a clean SVG or use text instead.')
    if (data.length > MAX_BINARY_BYTES) throw new ToolError(`"${rel}" is over 25 MB, which some hosts reject.`)
    return this.put(input, data)
  }

  private async put(input: string, data: Buffer) {
    const { rel, abs } = await this.resolve(input)
    const files = await this.list()
    if (files.length >= MAX_FILES && !files.some(f => f.path === rel)) throw new ToolError(`The site already has ${MAX_FILES} files. Delete some first.`)
    if (files.reduce((n, f) => n + (f.path === rel ? 0 : f.bytes), data.length) > MAX_TOTAL_BYTES) throw new ToolError('The site would be over 150 MB in total.')
    await fs.mkdir(path.dirname(abs), { recursive: true })
    await fs.writeFile(abs, data)
    return rel
  }

  async remove(input: string) {
    const { rel, abs } = await this.resolve(input)
    const st = await fs.lstat(abs).catch(() => undefined)
    if (!st) throw new ToolError(`There is no file "${rel}".`)
    if (!st.isFile()) throw new ToolError(`"${rel}" is a folder. Delete its files one by one.`)
    await fs.unlink(abs)
    return rel
  }

  /** Everything in the site, with text loaded, for the checker. */
  async snapshot(): Promise<SiteFile[]> {
    return Promise.all((await this.list()).map(async f =>
      isTextFile(f.path) && f.bytes <= MAX_TEXT_BYTES * 2 ? { ...f, text: await fs.readFile(path.join(this.root, f.path), 'utf8') } : f))
  }

  /** Empties the folder but keeps it, so a preview server watching it stays attached. */
  async clear() {
    const st = await fs.lstat(this.root).catch(() => undefined)
    if (st && !st.isDirectory()) await fs.rm(this.root, { force: true })
    await fs.mkdir(this.root, { recursive: true })
    for (const name of await fs.readdir(this.root)) await fs.rm(path.join(this.root, name), { recursive: true, force: true })
  }

  /** Removes links and file types we never publish. Used after a tool we do not control has written here. */
  async purge(): Promise<string[]> {
    const removed: string[] = []
    const walk = async (dir: string, prefix: string) => {
      for (const e of await fs.readdir(dir, { withFileTypes: true })) {
        const abs = path.join(dir, e.name), rel = prefix + e.name
        if (e.isDirectory() && !e.name.startsWith('.')) { await walk(abs, rel + '/'); continue }
        const ok = e.isFile() && !e.name.startsWith('.') && (TEXT.has(extOf(rel)) || BINARY.has(extOf(rel)))
          && !(extOf(rel) === 'svg' && unsafeSvg(await fs.readFile(abs, 'utf8')))
        if (!ok) { await fs.rm(abs, { recursive: true, force: true }); removed.push(rel) }
      }
    }
    await walk(this.root, '')
    return removed
  }
}

const unsafeSvg = (s: string) => /<script|<foreignObject|\son\w+\s*=|javascript:/i.test(s)
