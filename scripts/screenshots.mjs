/**
 * Takes the README pictures: the real interface with an invented business, in docs/.
 * Needs Chrome or Chromium (set CHROME_PATH if it is not found) and ffmpeg for the animation.
 */
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import react from '@vitejs/plugin-react'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'

const chrome = [process.env.CHROME_PATH, '/opt/pw-browsers/chromium', '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'].find(p => p && existsSync(p))
const server = await createServer({ configFile: false, root: 'src/renderer', plugins: [react()], logLevel: 'warn', server: { host: '127.0.0.1' } })
await server.listen()
const browser = await chromium.launch({ executablePath: chrome })
const tmp = await mkdtemp(join(tmpdir(), 'shots-'))
try {
  await mkdir('docs', { recursive: true })
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2, colorScheme: 'light' })
  const frames = []
  /** Saves a picture for the README, and a frame for the animation shown for `seconds`. */
  const shot = async (name, seconds, still = true) => {
    await page.mouse.move(0, 0)
    await page.waitForTimeout(900)
    const file = join(still ? 'docs' : tmp, `${name}.png`)
    await page.screenshot({ path: file })
    if (seconds) frames.push({ file: join(process.cwd(), still ? file : ''), ...(still ? {} : { file }), seconds })
  }
  const url = `${server.resolvedUrls.local[0]}?scene=showcase`
  await page.goto(url)
  await page.getByLabel('What website are we replacing?').fill('tidewellvets.example')
  await shot('home', 1.8, false)
  await page.getByText('Tidewell Vets', { exact: true }).first().click()
  const go = name => page.getByRole('navigation', { name: 'Stages' }).getByRole('button', { name }).click()
  await go(/Capture/); await shot('capture', 2)
  await go(/Review/); await shot('review', 2.4)
  await go(/Plan/); await shot('plan', 2.4)
  await go(/Build/); await page.getByRole('radio', { name: 'Before' }).check(); await shot('before', 1.6, false)
  await page.getByRole('radio', { name: 'After' }).check(); await shot('build', 2.8)
  await go(/Publish/); await shot('publish', 2)
  await go(/Go live/); await shot('go-live', 2.6)
  await writeFile(join(tmp, 'list.txt'), [...frames, frames.at(-1)].map(f => `file '${f.file}'\nduration ${f.seconds}`).join('\n'))
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', join(tmp, 'list.txt'), '-vf', 'fps=5,scale=1200:-1:flags=lanczos,split[a][b];[a]palettegen=stats_mode=full[p];[b][p]paletteuse=dither=none', '-loop', '0', 'docs/demo.gif'])
} finally {
  await browser.close(); await server.close(); await rm(tmp, { recursive: true, force: true })
}
