import { randomBytes } from 'node:crypto'
import { cp, lstat, mkdir, open, readdir, realpath, rename, rm, stat } from 'node:fs/promises'
import { dirname, join, relative, sep } from 'node:path'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** Rename that rides out the brief locks Windows virus scanners and indexers hold. */
export async function renameRetry(from: string, to: string): Promise<void> {
  for (let i = 0; ; i++) {
    try { return await rename(from, to) } catch (e) {
      const code = (e as NodeJS.ErrnoException).code ?? ''
      if (i >= 6 || !['EPERM', 'EACCES', 'EBUSY'].includes(code)) throw e
      await sleep(30 * 2 ** i)
    }
  }
}

export async function writeAtomic(file: string, data: string | Uint8Array): Promise<void> {
  await mkdir(dirname(file), { recursive: true })
  const tmp = `${file}.${randomBytes(4).toString('hex')}.tmp`
  try {
    const fh = await open(tmp, 'w', 0o600)
    try { await fh.writeFile(data); await fh.sync() } finally { await fh.close() }
    await renameRetry(tmp, file)
  } catch (e) {
    await rm(tmp, { force: true }).catch(() => {})
    throw e
  }
}

export const removeDir = (dir: string) => rm(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 60 })
export const exists = (p: string) => lstat(p).then(() => true, () => false)

/** Copies a folder without following or copying symlinks; `to` appears only once complete. */
export async function copyDir(from: string, to: string): Promise<void> {
  const tmp = `${to}.partial`
  await removeDir(tmp)
  await mkdir(tmp, { recursive: true })
  if (await exists(from)) {
    await cp(from, tmp, { recursive: true, filter: async (src) => !(await lstat(src)).isSymbolicLink() })
  }
  await removeDir(to)
  await renameRetry(tmp, to)
}

/** Relative forward-slash paths of every regular file under dir. */
export async function listFiles(dir: string): Promise<string[]> {
  const out: string[] = []
  const walk = async (d: string) => {
    for (const e of await readdir(d, { withFileTypes: true }).catch(() => [])) {
      const p = join(d, e.name)
      if (e.isDirectory()) await walk(p)
      else if (e.isFile()) out.push(relative(dir, p).split(sep).join('/'))
    }
  }
  await walk(dir)
  return out.sort()
}

/**
 * Resolves an untrusted, already-decoded relative path to a real file or folder inside root.
 * null if it is missing, hidden, or leads outside (including through symlinks).
 */
export async function resolveInside(root: string, rel: string): Promise<{ path: string; isFile: boolean; size: number } | null> {
  // eslint-disable-next-line no-control-regex
  if (/[\\:\x00-\x1f]/.test(rel)) return null
  const parts = rel.split('/').filter(Boolean)
  if (parts.some((p) => p.startsWith('.'))) return null
  try {
    const base = await realpath(root)
    const path = await realpath(join(base, ...parts))
    if (path !== base && !path.startsWith(base.endsWith(sep) ? base : base + sep)) return null
    const s = await stat(path)
    if (!s.isFile() && !s.isDirectory()) return null
    return { path, isFile: s.isFile(), size: s.size }
  } catch { return null }
}
