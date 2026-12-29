import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron } from 'playwright-core'
import { expect, it } from 'vitest'

/** Someone who used the app as Curbpeal opens it as Relaunch. Linux only, where the settings folder can be moved for a test. */
it.skipIf(process.platform !== 'linux').each([true, false])('keeps earlier Curbpeal settings (used before: %s)', async before => {
  const home = await mkdtemp(join(tmpdir(), 'relaunch-e2e-')), old = join(home, 'Curbpeal')
  if (before) { await mkdir(old); await writeFile(join(old, 'settings.json'), JSON.stringify({ projectsDir: join(home, 'my sites') })) }
  const env = { ...process.env as Record<string, string>, XDG_CONFIG_HOME: home, CURBPEAL_CLAUDE_PATH: join(home, 'none'), CURBPEAL_CODEX_PATH: join(home, 'none') }
  delete (env as any).CURBPEAL_USER_DATA; delete (env as any).CURBPEAL_PROJECTS_DIR
  const app = await _electron.launch({ args: ['--no-sandbox', process.cwd()], env })
  try {
    const page = await app.firstWindow(), used = join(home, before ? 'Curbpeal' : 'Relaunch')
    await page.getByRole('button', { name: 'Settings' }).click()
    expect(await page.title()).toMatch(/Relaunch/)
    if (before) await page.getByText(join(home, 'my sites')).waitFor()
    expect(await app.evaluate(({ app }) => app.getPath('userData'))).toBe(used)
    // Windows keeps the key that unlocks saved API keys in this file, so it has to come from the same folder.
    await expect.poll(() => existsSync(join(used, 'Local State')), { timeout: 15_000 }).toBe(true)
    if (before) expect(existsSync(join(home, 'Relaunch', 'Local State'))).toBe(false)
  } finally { await app.close(); await rm(home, { recursive: true, force: true }) }
}, 60_000)
