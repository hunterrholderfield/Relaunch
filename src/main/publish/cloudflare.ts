import { spawn } from 'node:child_process'
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { readdirSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import type { HostContext } from './host'
import { stopped, type Fetch, type Sleep } from './http'
import type { SiteFiles } from './prepare'

/** Constant on purpose: on Windows this goes through a shell, so nothing variable may appear in it. */
const COMMAND = ['--yes', 'wrangler@latest', 'deploy', '--temporary'] as const
const COMPATIBILITY_DATE = '2026-12-01'
const MAX_FILES = 1000
const MAX_BYTES = 5 * 1024 * 1024

export type RunNpx = (args: readonly string[], opts: { cwd: string; env: NodeJS.ProcessEnv; signal?: AbortSignal; onLine(line: string): void }) => Promise<{ code: number; output: string }>

export interface TempResult { url: string; claimUrl?: string; expiresAt: string }

/** Remembers each project's throwaway Cloudflare home, so republishing within the hour keeps the same link. */
const homes = new Map<string, { dir: string; expires: number }>()

export async function deployTemporary(ctx: HostContext, files: SiteFiles, name: string, key: string, deps: { run: RunNpx; fetch: Fetch; sleep: Sleep }): Promise<TempResult> {
  if (files.size > MAX_FILES) throw new Error(`This site has ${files.size} files. Cloudflare's temporary previews allow ${MAX_FILES}. Connect Vercel or Netlify in Settings instead.`)
  const big = [...files].find(([, d]) => d.length > MAX_BYTES)
  if (big) throw new Error(`${big[0]} is larger than 5 MB, which Cloudflare's temporary previews do not allow. Ask for a smaller version of it, or connect Vercel or Netlify in Settings.`)

  const home = await tempHome(key)
  const work = await mkdtemp(join(tmpdir(), 'relaunch-publish-'))
  try {
    for (const [path, data] of files) {
      const abs = join(work, 'site', ...path.split('/'))
      await mkdir(dirname(abs), { recursive: true })
      await writeFile(abs, data)
    }
    await writeFile(join(work, 'wrangler.json'), JSON.stringify({
      name, compatibility_date: COMPATIBILITY_DATE, workers_dev: true, send_metrics: false,
      assets: { directory: './site', html_handling: 'drop-trailing-slash', not_found_handling: '404-page' },
    }, null, 2))
    const resultFile = join(work, 'result.ndjson')
    ctx.log('info', 'Creating a temporary Cloudflare link. The first time can take a minute or two. By continuing you accept Cloudflare\'s terms (cloudflare.com/terms).')
    const { code, output } = await deps.run(COMMAND, {
      cwd: work, env: isolatedEnv(process.env, home, resultFile), signal: ctx.signal,
      onLine: l => { if (/Uploaded|Solving|Temporary account/i.test(l) && !/https?:/.test(l)) ctx.log('info', l.trim().slice(0, 160)) },
    })
    if (ctx.signal?.aborted) throw stopped()
    const text = stripAnsi(output)
    if (code !== 0) throw explain(text)

    const url = await targetUrl(resultFile) ?? text.match(/https:\/\/[a-z0-9.-]+\.workers\.dev/i)?.[0]
    if (!url) throw new Error('Cloudflare finished but did not give a link. Try again, or connect Vercel or Netlify in Settings.')
    const claimUrl = text.match(/Claim URL:\s*(https:\/\/\S+)/i)?.[1]
    const expires = Date.now() + claimWindow(text)
    homes.set(key, { dir: home, expires })
    await untilOnline(url, deps, ctx)
    return { url: url.replace(/\/$/, ''), claimUrl, expiresAt: new Date(expires).toISOString() }
  } finally {
    await rm(work, { recursive: true, force: true, maxRetries: 3 }).catch(() => {})
  }
}

async function tempHome(key: string): Promise<string> {
  for (const [k, h] of homes) {
    if (h.expires > Date.now() + 60_000) continue
    homes.delete(k)
    await rm(h.dir, { recursive: true, force: true }).catch(() => {})
  }
  const known = homes.get(key)
  if (known) return known.dir
  const dir = await mkdtemp(join(tmpdir(), 'relaunch-cf-')) // readable by this user only
  homes.set(key, { dir, expires: Date.now() + 3_600_000 })
  return dir
}

/** A clean home hides any Cloudflare login on this computer: temporary deploys refuse to run when signed in. */
export function isolatedEnv(base: NodeJS.ProcessEnv, home: string, resultFile: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [k, v] of Object.entries(base)) if (!/^(CLOUDFLARE|CF|WRANGLER)_/i.test(k) && !/^(ELECTRON_|NODE_OPTIONS$)/i.test(k)) env[k] = v
  const real = homedir()
  // Keep npm's own cache and settings (company registries, proxies) despite the new home.
  env.npm_config_cache ??= process.platform === 'win32' ? join(base.LOCALAPPDATA ?? join(real, 'AppData', 'Local'), 'npm-cache') : join(real, '.npm')
  env.npm_config_userconfig ??= join(real, '.npmrc')
  return {
    ...env, PATH: searchPath(base).join(delimiter),
    HOME: home, USERPROFILE: home, APPDATA: join(home, 'AppData', 'Roaming'), LOCALAPPDATA: join(home, 'AppData', 'Local'),
    XDG_CONFIG_HOME: join(home, 'config'), XDG_CACHE_HOME: join(home, 'cache'),
    CI: '1', NO_COLOR: '1', DO_NOT_TRACK: '1', WRANGLER_SEND_METRICS: 'false', WRANGLER_OUTPUT_FILE_PATH: resultFile,
  }
}

async function targetUrl(file: string): Promise<string | undefined> {
  const lines = await readFile(file, 'utf8').catch(() => '')
  for (const line of lines.split('\n')) {
    try {
      const e = JSON.parse(line)
      const t = e.type === 'deploy' && Array.isArray(e.targets) ? e.targets.find((x: unknown) => typeof x === 'string' && /^https:\/\/\S+\.workers\.dev/.test(x)) : undefined
      if (t) return t
    } catch { /* not a JSON line */ }
  }
  return undefined
}

function claimWindow(text: string): number {
  const m = /Claim within:\s*(\d+)\s*(second|minute|hour|day)/i.exec(text)
  if (!m) return 3_600_000
  return Number(m[1]) * { second: 1000, minute: 60_000, hour: 3_600_000, day: 86_400_000 }[m[2]!.toLowerCase() as 'second']
}

async function untilOnline(url: string, deps: { fetch: Fetch; sleep: Sleep }, ctx: HostContext): Promise<void> {
  for (let i = 0; i < 10; i++) {
    const ok = await deps.fetch(url, { signal: AbortSignal.timeout(10_000) }).then(r => r.ok, () => false)
    if (ok) return
    await deps.sleep(2000, ctx.signal)
  }
  ctx.log('warn', 'The link was created but is not answering yet. Give it a minute before you share it.')
}

const stripAnsi = (s: string) => s.replace(/\u001b\[[0-9;?]*[A-Za-z]|\u001b\]8;[^\u0007\u001b]*(?:\u0007|\u001b\\)/g, '')

function explain(text: string): Error {
  if (/requires at least Node|Unsupported engine|EBADENGINE/i.test(text)) return new Error('Temporary links need a newer Node.js on this computer. Install the current version from nodejs.org, or connect Vercel or Netlify in Settings.')
  if (/already authenticated/i.test(text)) return new Error('This computer is signed in to Cloudflare, so a temporary link is not allowed. Run "npx wrangler logout" in a terminal and try again, or connect Vercel or Netlify in Settings.')
  if (/429|rate.?limit|too many/i.test(text)) return new Error('Cloudflare is limiting how many temporary links can be made. Wait a while, or connect Vercel or Netlify in Settings.')
  if (/ENOTFOUND|ETIMEDOUT|ECONNRE|EAI_AGAIN|network|fetch failed/i.test(text)) return new Error('Could not reach Cloudflare or npm. Check your internet connection and try again.')
  const line = text.split('\n').map(l => l.trim()).find(l => /error/i.test(l) && !/https?:/.test(l))
  return new Error(`Cloudflare could not publish the preview.${line ? ` It says: ${line.replace(/^\W*(\[?ERROR\]?)?\W*/i, '').slice(0, 200)}` : ''} You can connect Vercel or Netlify in Settings instead.`)
}

// ── Finding and running npx ──

/** Apps started from the Dock or a launcher get a short PATH, so add the usual Node locations. */
export function searchPath(env: NodeJS.ProcessEnv = process.env): string[] {
  const dirs = (env.PATH ?? env.Path ?? '').split(delimiter).filter(Boolean)
  const home = homedir()
  if (process.platform === 'win32') {
    dirs.push(join(env.ProgramFiles ?? 'C:\\Program Files', 'nodejs'), join(env.APPDATA ?? join(home, 'AppData', 'Roaming'), 'npm'))
  } else {
    dirs.push('/usr/local/bin', '/opt/homebrew/bin', '/usr/bin', join(home, '.volta', 'bin'), join(home, '.local', 'bin'))
    try {
      const nvm = join(home, '.nvm', 'versions', 'node')
      dirs.push(...readdirSync(nvm).sort((a, b) => b.localeCompare(a, undefined, { numeric: true })).map(v => join(nvm, v, 'bin')))
    } catch { /* no nvm */ }
  }
  return [...new Set(dirs)]
}

export async function npxFound(): Promise<boolean> {
  const name = process.platform === 'win32' ? 'npx.cmd' : 'npx'
  for (const dir of searchPath()) if (await access(join(dir, name)).then(() => true, () => false)) return true
  return false
}

export const runNpx: RunNpx = (args, opts) => new Promise((resolve, reject) => {
  if (opts.signal?.aborted) return reject(stopped())
  const win = process.platform === 'win32'
  // npx is a .cmd file on Windows and only starts through a shell.
  const base = { cwd: opts.cwd, env: opts.env, stdio: ['ignore', 'pipe', 'pipe'] as ['ignore', 'pipe', 'pipe'], windowsHide: true }
  const child = win ? spawn(`npx.cmd ${args.join(' ')}`, { ...base, shell: true }) : spawn('npx', [...args], { ...base, detached: true })
  let output = ''
  let partial = ''
  const take = (chunk: Buffer) => {
    const s = chunk.toString()
    output = (output + s).slice(-200_000)
    const lines = (partial + s).split(/\r?\n/)
    partial = lines.pop()!
    lines.forEach(l => opts.onLine(stripAnsi(l)))
  }
  child.stdout.on('data', take)
  child.stderr.on('data', take)
  const kill = () => {
    if (!child.pid) return
    if (win) spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true })
    else try { process.kill(-child.pid, 'SIGTERM') } catch { /* already gone */ }
  }
  const timer = setTimeout(kill, 8 * 60_000)
  opts.signal?.addEventListener('abort', kill, { once: true })
  const done = () => { clearTimeout(timer); opts.signal?.removeEventListener('abort', kill) }
  child.on('error', () => { done(); reject(new Error('Temporary links need Node.js, which was not found on this computer. Install it from nodejs.org, or connect Vercel or Netlify in Settings.')) })
  child.on('close', code => { done(); if (opts.signal?.aborted) reject(stopped()); else resolve({ code: code ?? 1, output }) })
})
