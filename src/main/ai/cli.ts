import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { z } from 'zod'
import { aiName, type CliStatus, type SignInEngine } from '../../shared/types'
import type { JobContext } from '../contracts'
import { abortError, throwIfAborted, UserError } from './errors'
import type { TokenCounts } from './models'
import type { Spec } from './schemas'

/** How to start Claude Code or Codex. Always an executable plus arguments, never a shell command line. */
export interface Cli { file: string; args: string[]; path: string }

const isFile = (p: string) => fs.stat(p).then(s => s.isFile(), () => false)
const win = process.platform === 'win32'

/** Folders where installers put `claude` and `codex`. Apps started from the Dock or Start menu get a much shorter PATH than a terminal. */
async function searchDirs(): Promise<string[]> {
  const home = os.homedir(), env = process.env
  const fromPath = (env.PATH ?? env.Path ?? '').split(path.delimiter).filter(d => path.isAbsolute(d))
  const usual = win
    ? [path.join(home, '.local', 'bin'), env.APPDATA && path.join(env.APPDATA, 'npm'), env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs', 'OpenAI', 'Codex', 'bin'), env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links'), env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'pnpm'), path.join(home, '.volta', 'bin'), path.join(home, '.bun', 'bin')]
    : [path.join(home, '.local', 'bin'), path.join(home, '.claude', 'local'), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/snap/bin', '/home/linuxbrew/.linuxbrew/bin', path.join(home, '.npm-global', 'bin'), path.join(home, '.volta', 'bin'), path.join(home, '.bun', 'bin'), path.join(home, 'Library', 'pnpm'), path.join(home, '.local', 'share', 'pnpm'), path.join(home, '.local', 'share', 'mise', 'shims'), path.join(home, '.asdf', 'shims')]
  const nvm = path.join(home, '.nvm', 'versions', 'node')
  const nodes = win ? [] : (await fs.readdir(nvm).catch(() => [] as string[])).sort((a, b) => b.localeCompare(a, undefined, { numeric: true })).map(v => path.join(nvm, v, 'bin'))
  return [...new Set([...fromPath, ...usual.filter((d): d is string => !!d), ...nodes])]
}

/** npm's Windows shim is a batch file, which Node only runs through a shell. Read which program it starts and run that instead. */
export async function resolveShim(cmd: string): Promise<{ file: string; args: string[] } | undefined> {
  const text = await fs.readFile(cmd, 'utf8').catch(() => '')
  for (const m of [...text.matchAll(/"%(?:~dp0|dp0%)[\\/]+([^"%]+\.(exe|js|cjs|mjs))"/gi)].reverse()) {
    const target = path.join(path.dirname(cmd), ...m[1].split(/[\\/]+/))
    if (/^node\.exe$/i.test(path.basename(target)) || !await isFile(target)) continue
    if (m[2].toLowerCase() === 'exe') return { file: target, args: [] }
    for (const d of [path.dirname(cmd), ...await searchDirs()]) if (await isFile(path.join(d, 'node.exe'))) return { file: path.join(d, 'node.exe'), args: [target] }
  }
  return undefined
}

const PROGRAM: Record<SignInEngine, { command: string; override: string; name: string; login: string[]; hint: string }> = {
  'claude-code': { command: 'claude', override: 'CURBPEAL_CLAUDE_PATH', name: 'Claude Code', login: ['auth', 'login', '--claudeai'], hint: 'claude auth login' },
  codex: { command: 'codex', override: 'CURBPEAL_CODEX_PATH', name: 'Codex', login: ['login'], hint: 'codex login' }
}
export const NOT_FOUND: Record<SignInEngine, string> = {
  'claude-code': 'Claude sign-in needs Claude Code, which was not found on this computer. Settings shows how to install it. You can also switch this project to another way to connect.',
  codex: 'ChatGPT sign-in needs OpenAI Codex, which was not found on this computer. Settings shows how to install it. You can also switch this project to another way to connect.'
}

const cached = new Map<SignInEngine, Cli>()
export async function findCli(engine: SignInEngine): Promise<Cli | undefined> {
  const { command, override: variable } = PROGRAM[engine], override = process.env[variable]
  if (override) return await isFile(override) ? { file: override, args: [], path: process.env.PATH ?? '' } : undefined
  const known = cached.get(engine)
  if (known && await isFile(known.file)) return known
  const keep = (c: Cli) => { cached.set(engine, c); return c }
  const dirs = await searchDirs()
  const PATH = dirs.join(path.delimiter)
  for (const d of dirs) {
    const at = path.join(d, command)
    if (!win && await fs.access(at, fs.constants.X_OK).then(() => isFile(at), () => false)) return keep({ file: at, args: [], path: PATH })
    if (win && await isFile(`${at}.exe`)) return keep({ file: `${at}.exe`, args: [], path: PATH })
    if (win && await isFile(`${at}.cmd`)) { const s = await resolveShim(`${at}.cmd`); if (s) return keep({ ...s, path: PATH }) }
  }
  if (!win) { // last resort: ask the user's own login shell, with a fixed command
    const shell = process.env.SHELL && path.isAbsolute(process.env.SHELL) ? process.env.SHELL : '/bin/sh'
    const out = await new Promise<string>(resolve => execFile(shell, ['-lic', `command -v ${command}`], { timeout: 6000 }, (_e, stdout) => resolve(String(stdout ?? ''))).stdin?.end())
    const found = out.split('\n').map(l => l.trim()).findLast(l => path.isAbsolute(l))
    if (found && await isFile(found)) return keep({ file: found, args: [], path: [path.dirname(found), PATH].join(path.delimiter) })
  }
  return undefined
}

/** A stray API key in the environment would quietly bill that key instead of using the sign-in the user chose. */
const KEYS = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'CODEX_API_KEY']
export const childEnv = (cli: Cli) => {
  const { CLAUDECODE: _a, CLAUDE_CODE_ENTRYPOINT: _b, ELECTRON_RUN_AS_NODE: _c, NODE_OPTIONS: _d, PATH: _e, Path: _f, ...env } = process.env
  for (const k of KEYS) delete env[k]
  return { ...env, PATH: cli.path }
}

/** Runs a quick question such as --version. Never rejects. */
export const ask = (cli: Cli, args: string[], timeout = 15_000) => new Promise<{ code: number; out: string }>(resolve => {
  execFile(cli.file, [...cli.args, ...args], { timeout, env: childEnv(cli), windowsHide: true, maxBuffer: 20_000_000 }, (err, stdout, stderr) =>
    resolve({ code: err ? typeof err.code === 'number' ? err.code : -1 : 0, out: `${stdout}${args[0] === 'login' ? stderr : ''}` })).stdin?.end()
})

/** Whether the program says it is signed in; undefined when it cannot tell us. */
async function signedIn(engine: SignInEngine, cli: Cli): Promise<boolean | undefined> {
  if (engine === 'codex') {
    const { code, out } = await ask(cli, ['login', 'status'])
    return code === 0 ? true : /not logged in/i.test(out) ? false : undefined
  }
  const { out } = await ask(cli, ['auth', 'status'])
  try { const v = JSON.parse(out).loggedIn; return typeof v === 'boolean' ? v : undefined } catch { return undefined }
}

export async function cliStatus(engine: SignInEngine): Promise<CliStatus> {
  const cli = await findCli(engine).catch(() => undefined)
  if (!cli) return { found: false }
  const [version, inside] = await Promise.all([ask(cli, ['--version']), signedIn(engine, cli)])
  if (version.code !== 0) return { found: false }
  const number = /\d+\.\d+\.\d+/.exec(version.out)?.[0]
  return { found: true, ...(number ? { version: number } : {}), ...(inside === undefined ? {} : { signedIn: inside }) }
}

const SIGN_IN_MS = 10 * 60_000
/**
 * Starts the vendor's own sign-in, which opens the user's browser and finishes there. We only wait for it to end:
 * its output, which holds one-time links, is neither read nor shown, and no credential passes through this app.
 */
export async function signIn(engine: SignInEngine, signal: AbortSignal): Promise<void> {
  throwIfAborted(signal)
  const { name, login, hint } = PROGRAM[engine], cli = await findCli(engine)
  if (!cli) throw new UserError(NOT_FOUND[engine])
  const failed = `The sign-in did not finish. Try again. If no browser window opens, open a terminal, run "${hint}", then choose Check again here.`
  await new Promise<void>((resolve, reject) => {
    const child = spawn(cli.file, [...cli.args, ...login], { env: childEnv(cli), stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true, detached: !win })
    const done = (err?: Error) => { clearTimeout(timer); signal.removeEventListener('abort', cancel); err ? reject(err) : resolve() }
    const cancel = () => { stop(child); done(new UserError('Sign-in cancelled.')) }
    const timer = setTimeout(() => { stop(child); done(new UserError(failed)) }, SIGN_IN_MS)
    signal.addEventListener('abort', cancel, { once: true })
    if (signal.aborted) return cancel()
    child.stdin.on('error', () => {})
    child.on('error', () => done(new UserError(`${name} could not be started. Reinstall it and try again.`)))
    child.on('exit', code => done(code === 0 ? undefined : new UserError(failed)))
  })
  if (await signedIn(engine, cli) === false) throw new UserError(failed)
}

export function stop(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode || !child.pid) return
  if (win) { execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], () => {}); return }
  const kill = (s: NodeJS.Signals) => { try { process.kill(-child.pid!, s) } catch { try { child.kill(s) } catch { /* gone */ } } }
  kill('SIGTERM')
  setTimeout(() => { if (child.exitCode === null && !child.signalCode) kill('SIGKILL') }, 2500).unref()
}

export interface RunOptions {
  system: string
  prompt: string
  tools: string[]
  /** Rules for what may be edited, relative to the project folder. Everything else that would need a yes is refused. */
  allow?: string[]
  schema?: Record<string, unknown>
  /** Picture files to show with the prompt (Codex; Claude Code opens them itself). */
  images?: string[]
  /** Continue this session. */
  resume?: string
  /** Cost already reported for the session, because a resumed run reports the running total. */
  spent?: number
  spentTokens?: TokenCounts
  onTool?(name: string, input: Record<string, unknown>): void
}
export interface RunResult { text: string; structured?: unknown; sessionId?: string; costUsd: number; /** Codex: tokens so far, because a resumed run reports the running total. */ tokens?: TokenCounts }

const PROBLEMS: Record<string, string> = {
  authentication_failed: 'You are not signed in to Claude. Open Settings, choose Sign in with Claude, then try again.',
  oauth_org_not_allowed: 'Your organisation does not allow this Claude Code sign-in. Ask your administrator, or use an API key in Settings.',
  account_on_hold: 'Your Claude account is on hold. Check it at claude.ai, then try again.',
  billing_error: 'Your Claude account has a billing problem or no credit left. Check your plan, then try again.',
  rate_limit: 'You have reached your Claude usage limit. Wait for it to reset, or switch this project to an API key.',
  overloaded: 'Claude is very busy right now. Wait a minute and try again.',
  model_not_found: 'This model is not available on your Claude Code plan. Pick another model and try again.',
  server_error: 'Anthropic had a problem on its side. Wait a minute and try again.'
}
const IDLE_MS = 20 * 60_000

/** One headless run of the user's own Claude Code, in the project folder. */
export async function runClaude(ctx: JobContext, o: RunOptions): Promise<RunResult> {
  throwIfAborted(ctx.signal)
  const cli = await findCli('claude-code')
  if (!cli) throw new UserError(NOT_FOUND['claude-code'])
  // Instructions go in a file and the prompt over stdin: no length limits, nothing for a shell to interpret.
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'curbpeal-'))
  const systemFile = path.join(tmp, 'instructions.md')
  await fs.writeFile(systemFile, o.system)
  const args = [
    ...cli.args, '-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
    '--model', ctx.project.model, '--effort', ctx.project.effort,
    '--append-system-prompt-file', systemFile,
    '--tools', o.tools.join(','),
    '--permission-mode', 'dontAsk',
    // The user's personal hooks, rules and servers are for their own work. Leaving them out also stops their allow rules widening ours.
    '--setting-sources', 'project', '--strict-mcp-config', '--disable-slash-commands',
    ...(o.schema ? ['--json-schema', JSON.stringify(o.schema)] : []),
    ...(o.resume ? ['--resume', o.resume] : o.schema ? ['--no-session-persistence'] : []),
    ...(o.allow?.length ? ['--allowedTools', ...o.allow] : []),
    '--disallowedTools', 'Bash', 'PowerShell', 'WebFetch', 'WebSearch', 'Task', 'Agent', 'NotebookEdit', 'mcp__*'
  ]
  try {
    return await new Promise<RunResult>((resolve, reject) => {
      const child = spawn(cli.file, args, { cwd: ctx.dir, env: childEnv(cli), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, detached: !win })
      let stderr = '', buffer = '', category = '', sessionId: string | undefined, done = false
      let result: RunResult | undefined, failure: string | undefined
      const finish = (err?: Error) => {
        if (done) return
        done = true
        clearTimeout(idle); ctx.signal.removeEventListener('abort', onAbort)
        err ? reject(err) : resolve(result!)
      }
      const onAbort = () => { stop(child); finish(abortError()) }
      const onIdle = () => { stop(child); finish(new UserError('Claude Code stopped responding. Try again; if it keeps happening, run "claude" in a terminal to check it works.')) }
      let idle = setTimeout(onIdle, IDLE_MS)
      ctx.signal.addEventListener('abort', onAbort, { once: true })
      if (ctx.signal.aborted) return onAbort()

      const handle = (line: string) => {
        let e: any
        try { e = JSON.parse(line) } catch { return }
        if (!e || typeof e !== 'object') return
        if (typeof e.session_id === 'string') sessionId = e.session_id
        if (e.type === 'stream_event' && !e.parent_tool_use_id) {
          const d = e.event?.delta
          if (d?.type === 'text_delta' && !o.schema) ctx.stream(String(d.text))
          if (d?.type === 'thinking_delta' && d.thinking) ctx.stream(String(d.thinking))
        } else if (e.type === 'assistant') {
          if (e.error) category = String(e.error)
          for (const b of Array.isArray(e.message?.content) ? e.message.content : []) if (b?.type === 'tool_use') o.onTool?.(String(b.name), b.input ?? {})
        } else if (e.type === 'system' && e.subtype === 'api_retry') {
          category = String(e.error ?? '')
          ctx.log('warn', 'Claude is busy or unreachable. Trying again shortly')
        } else if (e.type === 'result') {
          const total = Number(e.total_cost_usd) || 0, u = e.usage ?? {}
          ctx.addUsage({
            inputTokens: u.input_tokens ?? 0, outputTokens: u.output_tokens ?? 0, cacheReadTokens: u.cache_read_input_tokens ?? 0,
            cacheWriteTokens: u.cache_creation_input_tokens ?? 0, costUsd: Math.max(0, total - (result?.costUsd ?? o.spent ?? 0))
          })
          result = { text: typeof e.result === 'string' ? e.result : '', structured: e.structured_output, sessionId, costUsd: total }
          failure = e.is_error || (e.subtype && e.subtype !== 'success') ? PROBLEMS[category] ?? (result.text ? `Claude Code could not finish: ${result.text.slice(0, 300)}` : 'Claude Code could not finish this step. Try again.') : undefined
        }
      }
      child.stdout.setEncoding('utf8').on('data', (s: string) => {
        idle.refresh()
        buffer += s
        for (let i; (i = buffer.indexOf('\n')) >= 0; buffer = buffer.slice(i + 1)) if (i) handle(buffer.slice(0, i))
      })
      child.stderr.setEncoding('utf8').on('data', (s: string) => { stderr = (stderr + s).slice(-4000) })
      child.on('error', e => finish(new UserError(`Claude Code could not be started (${(e as NodeJS.ErrnoException).code ?? 'unknown error'}). Reinstall it, or switch this project to an API key.`)))
      child.on('close', code => {
        if (buffer.trim()) handle(buffer)
        if (failure) finish(new UserError(failure))
        else if (result) finish()
        else if (/unknown option/i.test(stderr)) finish(new UserError('Your version of Claude Code is too old for this app. Run "claude update" in a terminal, then try again.'))
        else finish(new UserError(PROBLEMS[category] ?? `Claude Code stopped unexpectedly (code ${code})${stderr.trim() ? `: ${stderr.trim().split('\n').at(-1)!.slice(0, 200)}` : ''}. Run "claude" in a terminal to check it works.`))
      })
      child.stdin.on('error', () => {}) // it may exit before reading everything; 'close' reports why
      child.stdin.end(o.prompt)
    })
  } finally { await fs.rm(tmp, { recursive: true, force: true }).catch(() => {}) }
}

/** Read-only run that returns data. The schema is also in the prompt, so an answer in plain JSON still counts. */
export async function structuredCli<T>(ctx: JobContext, run: typeof runClaude, o: { system: string; prompt: string; spec: Spec<T>; images?: string[] }): Promise<T> {
  const { $schema: _, ...schema } = z.toJSONSchema(o.spec.schema) as Record<string, unknown>
  const base = `${o.prompt}\n\nAnswer with the structured result only. If you cannot return it directly, reply with nothing but JSON matching this schema:\n${JSON.stringify(schema)}`
  let prompt = base
  for (let attempt = 0; attempt < 3; attempt++) {
    const r = await run(ctx, { system: o.system, prompt, tools: ['Read'], schema, images: o.images })
    let raw = r.structured
    if (raw === undefined) try { raw = JSON.parse(r.text.slice(r.text.indexOf('{'), r.text.lastIndexOf('}') + 1)) } catch { /* handled below */ }
    const parsed = o.spec.schema.safeParse(raw)
    if (!parsed.success) continue
    const problems = o.spec.problems(parsed.data)
    if (!problems.length || attempt > 0) return o.spec.finish(parsed.data)
    ctx.log('info', 'Tidying up a few details')
    prompt = `${base}\n\nA first draft exists:\n${JSON.stringify(parsed.data)}\n\nReturn the complete corrected result. Problems to fix:\n- ${problems.join('\n- ')}`
  }
  throw new UserError(`${aiName(ctx.project.engine)} did not return a usable result. Try again, or pick another model.`)
}
