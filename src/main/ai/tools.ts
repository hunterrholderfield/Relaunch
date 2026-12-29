import type Anthropic from '@anthropic-ai/sdk'
import path from 'node:path'
import { z } from 'zod'
import type { Capture, Plan } from '../../shared/types'
import type { AiDeps, JobContext } from '../contracts'
import { checkSite, describeIssues, type Issue } from './check'
import { describePage, wrapCaptured } from './dossier'
import { throwIfAborted } from './errors'
import { extOf, Folder, SiteFolder, ToolError } from './files'
import { ImageLab, sniff, type ModelImage } from './images'
import { lookAt, type Viewport } from './shots'

type ToolContent = Exclude<Anthropic.Beta.BetaToolResultBlockParam['content'], string | undefined>
export type ToolOutput = string | ToolContent

/** Friendly page name for progress lines. */
export const pageName = (f: string) => f === 'index.html' ? 'the home page' : f === '404.html' ? 'the not-found page' : f.endsWith('.html') ? `the ${f.replace(/\.html$/, '').replace(/[-/]/g, ' ')} page` : f
const image = (i: ModelImage) => ({ type: 'image' as const, source: { type: 'base64' as const, media_type: i.mediaType, data: i.data } })

const sitePath = z.string().describe('Path inside the site folder, e.g. "services.html" or "assets/site.css"')
const SPECS = {
  list_files: { schema: z.object({}), description: 'Lists every file in the new site with its size.' },
  read_file: { schema: z.object({ path: sitePath }), description: 'Returns the content of a text file in the new site. Read a file before editing it if you did not just write it.' },
  write_file: { schema: z.object({ path: sitePath, content: z.string().describe('The complete file') }), description: 'Creates or replaces a text file (html, css, js, svg, xml, txt, json, webmanifest).' },
  edit_file: {
    schema: z.object({ path: sitePath, old_text: z.string().describe('Exact text to replace, including whitespace. Must occur once unless replace_all is true.'), new_text: z.string(), replace_all: z.boolean().optional() }),
    description: 'Replaces exact text in a file. Best for changes after the first version is written.'
  },
  delete_file: { schema: z.object({ path: sitePath }), description: 'Deletes one file from the new site.' },
  view_asset: { schema: z.object({ path: z.string().describe('Path from the Assets list, or an image in the new site such as "assets/logo.svg"') }), description: 'Shows you an image. Use it before building a layout around a photo or logo.' },
  use_asset: {
    schema: z.object({
      asset: z.string().describe('Path from the Assets list'),
      name: z.string().describe('Descriptive file name to save as in assets/, e.g. "workshop.jpg". The extension may change.'),
      max_width: z.number().int().optional().describe('Largest width in pixels it is shown at, doubled for sharp screens. Default 1600.')
    }),
    description: 'Copies a captured image or document into the new site, shrinking and converting photos for the web. Returns the final path, width and height to put in the HTML.'
  },
  read_captured_page: { schema: z.object({ path: z.string().describe('Path from the Paths list, e.g. "/about"') }), description: 'Returns everything captured from one page of the old website, with its full text.' },
  check_site: { schema: z.object({}), description: 'Runs the quality checks: broken links, missing files and metadata, outside resources, missing contact details, form problems.' },
  screenshot: {
    schema: z.object({ page: z.string().describe('HTML file to look at'), viewport: z.enum(['desktop', 'mobile']), from: z.number().optional().describe('Start this many pixels down the page. Use the value from the previous result to continue a long page.') }),
    description: 'Renders a page of the new site in a real browser and shows it to you screen by screen, with measured layout and contrast problems. A sticky header appears in every picture; that is normal.'
  },
  finish: { schema: z.object({ summary: z.string().describe('For the project owner, in plain text: what you built, the choices worth knowing, and which facts are missing and needed from the business.') }), description: 'Ends the job. Call it on its own once the site has been reviewed on desktop and mobile and check_site is clean.' }
}
export type ToolName = keyof typeof SPECS

export function toolDefs(names = Object.keys(SPECS) as ToolName[]): Anthropic.Beta.BetaTool[] {
  return names.map(name => {
    const { $schema: _, ...schema } = z.toJSONSchema(SPECS[name].schema, { io: 'input' }) as Record<string, unknown>
    return { name, description: SPECS[name].description, eager_input_streaming: true, input_schema: { ...schema, type: 'object', additionalProperties: false } }
  })
}

// API requests may hold 32 MB and Claude looks at each picture again on every turn, so old habits get expensive.
const IMAGE_BYTES_BUDGET = 20_000_000
const IMAGE_COUNT_BUDGET = 95

/** Runs tool calls for one job. The only state is about this job. */
export class ToolBox {
  readonly site: SiteFolder
  readonly lab: ImageLab
  private capture: Folder
  private imageBytes = 0
  private images = 0
  private seen = new Set<string>()
  private refusals = 0
  edited = false
  finished?: { summary: string; problems: Issue[] }

  constructor(private ctx: JobContext, private deps: AiDeps, private data: { capture?: Capture; plan?: Plan }) {
    this.site = new SiteFolder(path.join(ctx.dir, 'site'))
    this.capture = new Folder(ctx.dir)
    this.lab = new ImageLab(deps.browser, () => deps.previewUrl(ctx.project.id), ctx.signal)
  }

  /** Counts pictures that enter the conversation, wherever they come from. */
  claim(i: ModelImage) {
    if (this.images >= IMAGE_COUNT_BUDGET || this.imageBytes + i.data.length > IMAGE_BYTES_BUDGET) return false
    this.images++; this.imageBytes += i.data.length
    return true
  }

  async run(name: string, input: unknown): Promise<{ content: ToolOutput; isError?: boolean }> {
    throwIfAborted(this.ctx.signal)
    const spec = SPECS[name as ToolName]
    if (!spec) return { content: `There is no tool called ${name}.`, isError: true }
    const parsed = spec.schema.safeParse(input)
    if (!parsed.success) return { content: JSON.stringify({ INVALID_JSON: JSON.stringify(input)?.slice(0, 2000), problem: z.prettifyError(parsed.error) }), isError: true }
    try {
      return { content: await (this[name as ToolName] as (i: any) => Promise<ToolOutput>).call(this, parsed.data) }
    } catch (e) {
      throwIfAborted(this.ctx.signal)
      if (e instanceof ToolError) return { content: e.message, isError: true }
      return { content: `${name} failed: ${e instanceof Error ? e.message : String(e)}`, isError: true }
    }
  }

  async check() {
    return checkSite({
      files: await this.site.snapshot(), contact: this.data.capture?.contact,
      oldHost: this.data.capture && new URL(this.data.capture.url).hostname, expectedPages: this.data.plan?.pages.map(p => p.file)
    })
  }

  private changed() { this.edited = true; this.ctx.siteChanged() }

  /** Same rule for reading captures everywhere: only screens/ and assets/ inside capture/. */
  private async captured(p: string) {
    const rel = p.trim().replace(/\\/g, '/').replace(/^\.?\//, '')
    if (!/^capture\/(assets|screens)\//.test(rel)) throw new ToolError(`"${p.slice(0, 120)}" is not a captured file. Use a path from the Assets list.`)
    return { rel, data: await this.capture.read(rel) }
  }

  // ── tools ──
  async list_files() { return (await this.site.list()).map(f => `${f.path}  ${Math.max(1, Math.round(f.bytes / 1024))} KB`).join('\n') || 'The site folder is empty.' }

  async read_file({ path: p }: { path: string }) {
    const text = await this.site.readText(p)
    return text.length > 120_000 ? `${text.slice(0, 120_000)}\n[…cut here: ${text.length - 120_000} more characters]` : text
  }

  async write_file({ path: p, content }: { path: string; content: string }) {
    const rel = await this.site.writeText(p, content)
    this.changed()
    return `Saved ${rel}.`
  }

  async edit_file({ path: p, old_text, new_text, replace_all }: { path: string; old_text: string; new_text: string; replace_all?: boolean }) {
    if (!old_text) throw new ToolError('old_text is empty. Use write_file to create a file.')
    const crlf = (await this.site.readText(p))
    const text = crlf.includes(old_text) ? crlf : crlf.replace(/\r\n/g, '\n')
    const count = text.split(old_text).length - 1
    if (!count) throw new ToolError('old_text was not found. Read the file again and copy the text exactly.')
    if (count > 1 && !replace_all) throw new ToolError(`old_text occurs ${count} times. Include more surrounding text, or set replace_all.`)
    this.ctx.log('info', `Improving ${pageName(p)}`)
    const rel = await this.site.writeText(p, text.split(old_text).join(new_text))
    this.changed()
    return `Changed ${count} place${count > 1 ? 's' : ''} in ${rel}.`
  }

  async delete_file({ path: p }: { path: string }) {
    const rel = await this.site.remove(p)
    this.ctx.log('info', `Removing ${rel}`)
    this.changed()
    return `Deleted ${rel}.`
  }

  async view_asset({ path: p }: { path: string }): Promise<ToolOutput> {
    const fromCapture = /^\.?\/?capture\//.test(p.trim().replace(/\\/g, '/'))
    const data = fromCapture ? (await this.captured(p)).data : await this.site.read(p)
    const ext = extOf(p)
    this.ctx.log('info', `Looking at ${path.posix.basename(p)}`)
    const size = sniff(data)
    const img = await this.lab.forModel(data, ext === 'svg' ? 'image/svg+xml' : ext === 'avif' ? 'image/avif' : 'image/png')
    const about = `${p}: ${size ? `${size.width}x${size.height}, ` : ''}${Math.round(data.length / 1024)} KB`
    if (img && this.claim(img)) return [{ type: 'text', text: about }, image(img)]
    if (ext === 'svg') return `${about}. The drawing could not be rendered; its code is:\n${wrapCaptured(data.toString('utf8').slice(0, 6000))}`
    return `${about}. The picture cannot be shown. You can still use it if its name and alt text tell you enough.`
  }

  async use_asset({ asset, name, max_width }: { asset: string; name: string; max_width?: number }) {
    const { rel, data } = await this.captured(asset)
    if (!rel.startsWith('capture/assets/')) throw new ToolError('Only files from the Assets list can be used in the site.')
    const saved = await this.importAsset(data, extOf(rel), name, max_width)
    this.changed()
    return `Saved ${saved.path}${saved.width ? ` (${saved.width}x${saved.height}, use these as width and height)` : ''}, ${Math.round(saved.bytes / 1024)} KB.`
  }

  /** Shared with the Claude Code engine, which copies assets up front. */
  async importAsset(data: Buffer, realExt: string, name: string, maxWidth = 1600) {
    const s = sniff(data)
    const stem = path.posix.basename(name.replace(/\\/g, '/')).replace(/\.[a-z0-9]+$/i, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'image'
    const limit = Math.max(32, Math.min(2400, maxWidth))
    const small = s && (s.width > limit || data.length > 150_000) ? await this.lab.forWeb(data, limit) : undefined
    const ext = small ? 'webp' : s ? { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' }[s.type] : realExt
    const out = small?.data ?? data
    return { path: await this.site.writeBinary(`assets/${stem}.${ext}`, out), width: small?.width ?? s?.width, height: small?.height ?? s?.height, bytes: out.length }
  }

  async read_captured_page({ path: p }: { path: string }) {
    const c = this.data.capture
    if (!c) throw new ToolError('No capture of the old website is available.')
    const norm = (x: string) => '/' + x.replace(/^\/+|\/+$/g, '').toLowerCase()
    const page = c.pages.find(x => norm(x.path) === norm(p)) ?? c.pages.find(x => x.url === p)
    if (!page) throw new ToolError(`No captured page "${p.slice(0, 120)}". Available: ${c.pages.map(x => x.path).join(', ')}`)
    this.ctx.log('info', `Rereading the current ${page.path === '/' ? 'home page' : page.path}`)
    return wrapCaptured(describePage(page, 60_000, '', new URL(c.url).host))
  }

  async check_site() {
    this.ctx.log('info', 'Checking links, details and accessibility')
    return describeIssues((await this.check()).issues)
  }

  async screenshot({ page, viewport, from }: { page: string; viewport: Viewport; from?: number }): Promise<ToolOutput> {
    const { rel } = await this.site.resolve(page)
    if (!rel.endsWith('.html') || !await this.site.exists(rel)) throw new ToolError(`There is no page "${rel}" yet.`)
    this.ctx.log('info', `Checking ${pageName(rel)} on ${viewport}`)
    let look
    try { look = await lookAt(this.deps.browser, await this.deps.previewUrl(this.ctx.project.id), rel, viewport, from, this.ctx.signal) } catch (e) {
      throwIfAborted(this.ctx.signal)
      // A broken browser must not trap the job in the finish check.
      this.seen.add(`${rel}:${viewport}`)
      this.ctx.log('warn', `Could not take a picture of ${pageName(rel)}`)
      throw new ToolError(`The page could not be rendered (${e instanceof Error ? e.message : e}). Review the code carefully instead.`)
    }
    this.seen.add(`${rel}:${viewport}`)
    const out: ToolContent = [{ type: 'text', text: `${rel} on ${viewport}, ${look.height}px tall.\n${look.report}` }]
    let dropped = 0
    for (const s of look.shots) {
      const img = await this.lab.forModel(s.jpeg)
      if (img && this.claim(img)) out.push({ type: 'text', text: `From ${s.top}px:` }, image(img)); else dropped++
    }
    if (dropped) out.push({ type: 'text', text: `${dropped} picture(s) left out: this conversation has reached its picture limit. Rely on the measurements and wrap up.` })
    if (look.next !== undefined) out.push({ type: 'text', text: `The page continues. Call again with from: ${look.next} to see the rest.` })
    return out
  }

  async finish({ summary }: { summary: string }) {
    const { issues } = await this.check()
    const errors = issues.filter(i => i.level === 'error')
    const unseen = (['desktop', 'mobile'] as const).filter(v => !this.seen.has(`index.html:${v}`))
    if ((errors.length || unseen.length) && this.refusals < 4) {
      this.refusals++
      throw new ToolError(`Not finished yet.${unseen.length ? ` Take a screenshot of index.html on ${unseen.join(' and ')} and fix what you see.` : ''}${errors.length ? `\nThese errors remain:\n${describeIssues(errors)}` : ''}`)
    }
    this.finished = { summary: summary.trim(), problems: errors }
    return 'Finished.'
  }
}

