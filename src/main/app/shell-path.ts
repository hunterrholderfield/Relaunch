import { execFile } from 'node:child_process'
import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'

/** Apps opened from the Dock or a desktop menu get a bare PATH; add the user's own so `claude` and `npx` are found. */
export async function useShellPath(): Promise<void> {
  if (process.platform === 'win32') return
  const mark = '__CURBPEAL__'
  const fromShell = await new Promise<string>((resolve) => {
    const child = execFile(process.env.SHELL || '/bin/sh', ['-ilc', `printf '${mark}%s${mark}' "$PATH"`], { timeout: 4000, killSignal: 'SIGKILL' },
      (_err, stdout) => resolve(String(stdout ?? '').split(mark)[1] ?? ''))
    child.stdin?.end()
  })
  const home = homedir()
  const extra = [join(home, '.local/bin'), join(home, '.claude/local'), join(home, '.volta/bin'), '/opt/homebrew/bin', '/usr/local/bin']
  process.env.PATH = [...new Set([...(process.env.PATH ?? '').split(delimiter), ...fromShell.split(delimiter), ...extra])].filter(Boolean).join(delimiter)
}
