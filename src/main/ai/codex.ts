import { spawn } from 'node:child_process'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { JobContext } from '../contracts'
import { ask, childEnv, findCli, NOT_FOUND, stop, type RunOptions, type RunResult } from './cli'
import { abortError, throwIfAborted, UserError } from './errors'
import { mergeOpenAiModels, openAiUsage, type TokenCounts } from './models'

const win = process.platform === 'win32'
const IDLE_MS = 20 * 60_000
/** Each picture is one argument, and Windows limits the length of a command line. */
const MAX_IMAGES = 40

/** Codex only gives us sentences, so this looks for the few that matter. */
export function explain(message: string): string {
  const m = message.replace(/, url: \S+/g, '')
  if (/\b401\b|unauthori[sz]ed|not logged in|log ?in again|sign ?in again|refresh token/i.test(m)) return 'You are not signed in to ChatGPT. Open Settings, choose Sign in with ChatGPT, then try again.'
  if (/usage limit|rate limit|\b429\b|quota|out of credits/i.test(m)) return 'You have reached your ChatGPT usage limit. Wait for it to reset, or switch this project to another way to connect.'
  if (/model/i.test(m) && /not (supported|found|available|exist)|does not exist|unknown model|requires a newer version/i.test(m)) return 'This model is not available on your ChatGPT plan or in your version of Codex. Pick another model, or run "codex update" in a terminal, then try again.'
  if (/context (window|length)|too (long|large)/i.test(m)) return 'This website is too large for ChatGPT to read in one go. Try another model.'
  if (/sandbox/i.test(m)) return `Codex could not start its protected workspace on this computer: ${m.slice(0, 200)} Run "codex" once in a terminal to finish its setup, or switch this project to another way to connect.`
  if (/overloaded|at capacity|\b50[0234]\b/i.test(m)) return 'ChatGPT is very busy right now. Wait a minute and try again.'
  if (/stream disconnected|error sending request|connection|network|timed? ?out/i.test(m)) return 'Could not reach ChatGPT. Check your internet connection, VPN or firewall and try again.'
  return `Codex could not finish this step${m.trim() ? `: ${m.trim().slice(0, 300)}` : '.'} Try again, or pick another model.`
}

/**
 * The user's own Codex settings are left out of our runs, so personal servers and rules do not apply here. On Windows
 * their choice of sandbox is needed, though; without one, use the kind that asks for no administrator rights.
 */
async function windowsSandbox(): Promise<string[]> {
  if (!win) return []
  const file = path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'config.toml')
  const section = /^\[windows\]([^[]*)/m.exec(await fs.readFile(file, 'utf8').catch(() => ''))?.[1] ?? ''
  const mode = /^\s*sandbox\s*=\s*["'](elevated|unelevated|mxc)["']/m.exec(section)?.[1] ?? 'unelevated'
  return ['-c', `windows.sandbox="${mode}"`]
}

/**
 * One headless run of the user's own Codex. It has a shell, so its sandbox does the confining: reading only, or writing
 * only inside site/, without network either way.
 */
export async function runCodex(ctx: JobContext, o: RunOptions): Promise<RunResult> {
  throwIfAborted(ctx.signal)
  const cli = await findCli('codex')
  if (!cli) throw new UserError(NOT_FOUND.codex)
  const cwd = path.join(ctx.dir, o.schema ? '' : 'site')
  await fs.mkdir(cwd, { recursive: true })
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'curbpeal-'))
  const schemaFile = path.join(tmp, 'schema.json')
  if (o.schema) await fs.writeFile(schemaFile, JSON.stringify(o.schema))
  const args = [
    ...cli.args, 'exec', '--json', '--ignore-user-config', '--ignore-rules', '--skip-git-repo-check', '--web-search', 'disabled',
    '-c', 'approval_policy="never"', ...await windowsSandbox(),
    '-m', ctx.project.model, '--effort', ctx.project.effort, '-C', cwd, '-s', o.schema ? 'read-only' : 'workspace-write',
    ...(o.schema ? ['--ephemeral', '--output-schema', schemaFile] : []),
    ...(o.resume ? ['resume', o.resume] : ['--no-subagents']),
    ...(o.images ?? []).slice(0, MAX_IMAGES).flatMap(f => ['-i', f])
  ]
  try {
    return await new Promise<RunResult>((resolve, reject) => {
      const child = spawn(cli.file, args, { cwd, env: childEnv(cli), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, detached: !win })
      let stderr = '', buffer = '', text = '', sessionId = o.resume, done = false, finished = false, failure: string | undefined, lastError = ''
      let tokens: TokenCounts = o.spentTokens ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
      const finish = (err?: Error) => {
        if (done) return
        done = true
        clearTimeout(idle); ctx.signal.removeEventListener('abort', onAbort)
        err ? reject(err) : resolve({ text, sessionId, costUsd: 0, tokens })
      }
      const onAbort = () => { stop(child); finish(abortError()) }
      const onIdle = () => { stop(child); finish(new UserError('Codex stopped responding. Try again; if it keeps happening, run "codex" in a terminal to check it works.')) }
      const idle = setTimeout(onIdle, IDLE_MS)
      ctx.signal.addEventListener('abort', onAbort, { once: true })
      if (ctx.signal.aborted) return onAbort()

      const handle = (line: string) => {
        let e: any
        try { e = JSON.parse(line) } catch { return }
        if (!e || typeof e !== 'object') return
        const item = e.item
        if (e.type === 'thread.started' && typeof e.thread_id === 'string') sessionId = e.thread_id
        else if (e.type === 'item.completed' && item?.type === 'agent_message') { text = String(item.text ?? ''); if (!o.schema) ctx.stream(`${text}\n`) }
        else if (e.type === 'item.completed' && item?.type === 'file_change' && item.status === 'completed') {
          for (const c of Array.isArray(item.changes) ? item.changes : []) o.onTool?.(c.kind === 'add' ? 'Write' : 'Edit', { file_path: path.resolve(cwd, String(c.path)) })
        } else if (e.type === 'error') {
          lastError = String(e.message ?? '')
          if (/^Reconnecting/.test(lastError)) ctx.log('warn', 'ChatGPT is busy or unreachable. Trying again shortly')
        } else if (e.type === 'turn.failed') failure = String(e.error?.message ?? lastError)
        else if (e.type === 'turn.completed') {
          finished = true
          const u = e.usage ?? {}, n = (v: unknown) => Number(v) || 0
          const cacheRead = n(u.cached_input_tokens), cacheWrite = n(u.cache_write_input_tokens)
          const now = { input: Math.max(0, n(u.input_tokens) - cacheRead - cacheWrite), output: n(u.output_tokens), cacheRead, cacheWrite }
          const part = (k: keyof TokenCounts) => Math.max(0, now[k] - tokens[k])
          ctx.addUsage(openAiUsage(ctx.project.model, { input: part('input'), output: part('output'), cacheRead: part('cacheRead'), cacheWrite: part('cacheWrite') }, false))
          tokens = now
        }
      }
      child.stdout.setEncoding('utf8').on('data', (s: string) => {
        idle.refresh()
        buffer += s
        for (let i; (i = buffer.indexOf('\n')) >= 0; buffer = buffer.slice(i + 1)) if (i) handle(buffer.slice(0, i))
      })
      child.stderr.setEncoding('utf8').on('data', (s: string) => { stderr = (stderr + s).slice(-4000) })
      child.on('error', e => finish(new UserError(`Codex could not be started (${(e as NodeJS.ErrnoException).code ?? 'unknown error'}). Reinstall it, or switch this project to another way to connect.`)))
      child.on('close', () => {
        if (buffer.trim()) handle(buffer)
        if (failure !== undefined) finish(new UserError(explain(failure)))
        else if (finished) finish()
        else if (/unexpected argument|unrecognized/i.test(stderr)) finish(new UserError('Your version of Codex is too old for this app. Run "codex update" in a terminal, then try again.'))
        else finish(new UserError(explain(lastError || (stderr.split('\n').findLast(l => /^Error/.test(l)) ?? ''))))
      })
      child.stdin.on('error', () => {})
      // Codex has no separate place for instructions in this mode, so they lead the first message of a session.
      child.stdin.end(o.resume ? o.prompt : `<instructions>\n${o.system}\n</instructions>\n\n${o.prompt}`)
    })
  } finally { await fs.rm(tmp, { recursive: true, force: true }).catch(() => {}) }
}

/** The models Codex offers on this computer, or nothing when it will not say. */
export async function codexModels() {
  const cli = await findCli('codex').catch(() => undefined)
  if (!cli) return []
  const { out } = await ask(cli, ['debug', 'models'])
  try {
    const list = (JSON.parse(out).models as any[]).filter(m => m.visibility === 'list' && m.input_modalities?.includes('image'))
    return mergeOpenAiModels(list.map(m => String(m.slug)))
  } catch { return [] }
}
