import { promises as fs } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { aiName, isCli, type Capture, type ChatMessage, type ModelInfo, type Plan, type Project, type Review } from '../../shared/types'
import type { Ai, AiDeps, CreateAi, JobContext } from '../contracts'
import { agentLoop, makeClient, structured, type Content, type LoopOptions } from './api'
import { describeIssues, type Issue } from './check'
import { cliStatus, findCli, NOT_FOUND, runClaude, signInChatGPT, structuredCli, type RunOptions, type RunResult } from './cli'
import { codexModels, runCodex } from './codex'
import { keyPages } from './dossier'
import { friendlyApiError, throwIfAborted, UserError } from './errors'
import { extOf, Folder } from './files'
import { ImageLab, type ModelImage } from './images'
import { mergeModels, mergeOpenAiModels, staticModels, staticOpenAiModels } from './models'
import * as openai from './openai'
import { ANALYST_SYSTEM, API_WORKFLOW, buildTask, builderSystem, CLI_WORKFLOW, CODEX_WORKFLOW, planTask, reviewTask, reviseTask, siteData } from './prompts'
import { planSpec, reviewSpec, type Spec } from './schemas'
import { lookAt } from './shots'
import { pageName, ToolBox, type ToolName } from './tools'

const BUILD_TURNS = 90
const REVISE_TURNS = 45
const REVISE_TOOLS: ToolName[] = ['list_files', 'read_file', 'write_file', 'edit_file', 'delete_file', 'view_asset', 'use_asset', 'read_captured_page', 'check_site', 'screenshot']

const text = (t: string) => ({ type: 'text' as const, text: t })
const picture = (i: ModelImage) => ({ type: 'image' as const, source: { type: 'base64' as const, media_type: i.mediaType, data: i.data } })

export const createAi: CreateAi = (deps: AiDeps): Ai => {
  /** The two ways of working with a key, behind one shape. */
  const client = async (ctx: JobContext) => {
    if (ctx.project.engine === 'openai') {
      const key = await deps.getApiKey('openai')
      if (!key) throw new UserError('Add your OpenAI API key in Settings first, or switch this project to another way to connect.')
      const c = openai.makeOpenAi(key)
      return { structured: <T>(o: { system: string; content: Content; spec: Spec<T> }) => openai.structured(c, ctx, o), loop: (box: ToolBox, o: LoopOptions) => openai.agentLoop(c, ctx, box, o) }
    }
    const key = await deps.getApiKey('anthropic')
    if (!key) throw new UserError('Add your Anthropic API key in Settings first, or switch this project to another way to connect.')
    const c = makeClient(key)
    return { structured: <T>(o: { system: string; content: Content; spec: Spec<T> }) => structured(c, ctx, o), loop: (box: ToolBox, o: LoopOptions) => agentLoop(c, ctx, box, o) }
  }

  /** The two sign-in programs. Claude Code works from the project folder; Codex from inside site/, the only place it may write. */
  const program = (p: Project) => p.engine === 'codex'
    ? { run: (ctx: JobContext, o: RunOptions) => runCodex(ctx, o), workflow: CODEX_WORKFLOW, site: '', up: '../', attach: true }
    : { run: (ctx: JobContext, o: RunOptions) => runClaude(ctx, o), workflow: CLI_WORKFLOW, site: 'site/', up: '', attach: false }

  /** Screenshots of the old site, labelled, home page in readable slices. */
  async function screenshots(ctx: JobContext, capture: Capture, lab: ImageLab, detail: 'full' | 'home'): Promise<Content> {
    const folder = new Folder(ctx.dir), out: Content = []
    const add = async (file: string | undefined, label: string, slices: number) => {
      if (!file) return
      const buf = await folder.read(file).catch(() => undefined)
      if (!buf) return
      const imgs = await lab.slices(buf, slices)
      imgs.forEach((i, n) => out.push(text(`${label}${imgs.length > 1 ? `, part ${n + 1} of ${imgs.length} from the top` : ''}:`), picture(i)))
    }
    for (const [n, p] of keyPages(capture, detail === 'full' ? 5 : 1).entries()) {
      const name = n ? `Current page ${p.path}` : 'Current home page'
      await add(p.screenshotFull ?? p.screenshotDesktop, `${name}, desktop`, n ? 2 : detail === 'full' ? 5 : 3)
      if (n < 2) await add(p.screenshotMobile, `${name}, mobile`, 1)
    }
    return out
  }

  async function analyse<T>(ctx: JobContext, capture: Capture, task: string, spec: Spec<T>): Promise<T> {
    const hint = 'The rest was not needed for this step.'
    if (ctx.project.engine === 'codex') {
      // Codex takes pictures as files, so the same readable slices the API gets are written out for it.
      const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'curbpeal-shots-'))
      const lab = new ImageLab(deps.browser, () => deps.previewUrl(ctx.project.id), ctx.signal)
      try {
        const images: string[] = [], labels: string[] = []
        for (const b of await screenshots(ctx, capture, lab, 'full')) {
          if (b.type === 'text') labels.push(b.text.replace(/:$/, ''))
          if (b.type !== 'image' || b.source.type !== 'base64') continue
          const file = path.join(tmp, `${images.length + 1}.${b.source.media_type.slice(6).replace('jpeg', 'jpg')}`)
          await fs.writeFile(file, Buffer.from(b.source.data, 'base64'))
          images.push(file)
        }
        return await structuredCli(ctx, runCodex, {
          system: ANALYST_SYSTEM, spec, images,
          prompt: `${labels.length ? `The attached pictures show, in order:\n${labels.map((l, n) => `${n + 1}. ${l}`).join('\n')}\n\n` : ''}${siteData(capture, 180_000, hint)}\n\n${task}\n\nEverything you need is in this message; you do not have to run commands.`
        })
      } finally {
        await lab.close()
        await fs.rm(tmp, { recursive: true, force: true }).catch(() => {})
      }
    }
    if (ctx.project.engine === 'claude-code') {
      const files = keyPages(capture, 5).flatMap((p, n) => [p.screenshotDesktop, p.screenshotFull, n < 2 ? p.screenshotMobile : undefined].filter(Boolean).map(f => `- ${f} (${p.path})`))
      return structuredCli(ctx, runClaude, {
        system: ANALYST_SYSTEM, spec,
        prompt: `${files.length ? `Look at these screenshots of the current website with the Read tool before you answer:\n${files.join('\n')}\n\n` : ''}${siteData(capture, 180_000, hint)}\n\n${task}`
      })
    }
    const api = await client(ctx)
    const lab = new ImageLab(deps.browser, () => deps.previewUrl(ctx.project.id), ctx.signal)
    try {
      const shots = await screenshots(ctx, capture, lab, 'full')
      return await api.structured({ system: ANALYST_SYSTEM, spec, content: [...shots, text(siteData(capture, 180_000, hint)), text(task)] })
    } finally { await lab.close() }
  }

  const readJson = <T>(ctx: JobContext, name: string): Promise<T | undefined> => fs.readFile(path.join(ctx.dir, name), 'utf8').then(s => JSON.parse(s) as T, () => undefined)

  function report(ctx: JobContext, issues: Issue[]) {
    const errors = issues.filter(i => i.level === 'error')
    if (errors.length) ctx.log('warn', `The site is ready, but ${errors.length === 1 ? 'one check' : `${errors.length} checks`} still need attention: ${errors.slice(0, 3).map(i => `${i.file}: ${i.message}`).join(' ')}`)
    return errors
  }

  // ── Claude Code and Codex: the model works with its own file tools; the app renders, checks and hands back the results ──

  function followCli(ctx: JobContext) {
    const site = path.join(ctx.dir, 'site')
    let last = ''
    return (name: string, input: Record<string, unknown>) => {
      const file = typeof input.file_path === 'string' ? path.resolve(ctx.dir, input.file_path) : ''
      const rel = path.relative(site, file).split(path.sep).join('/')
      if (!file || rel.startsWith('..')) return
      const line = name === 'Write' ? `Writing ${rel}` : name === 'Edit' ? `Improving ${pageName(rel)}` : ''
      if (line && line !== last) ctx.log('info', last = line)
      // The event precedes the write itself, so refresh a moment later.
      if (line) setTimeout(() => { if (!ctx.signal.aborted) ctx.siteChanged() }, 800)
    }
  }
  const CLI_TOOLS = ['Read', 'Write', 'Edit', 'Glob', 'Grep']
  const CLI_ALLOW = ['Edit(./site/**)']

  /** Renders pages to files that Claude Code can open, or that are attached for Codex. */
  async function renderForCli(ctx: JobContext, box: ToolBox, pages: string[]) {
    const dir = path.join(ctx.dir, 'review-shots')
    await fs.rm(dir, { recursive: true, force: true })
    await fs.mkdir(dir, { recursive: true })
    const lines: string[] = [], files: string[] = []
    const base = await deps.previewUrl(ctx.project.id)
    for (const p of pages) for (const v of ['desktop', 'mobile'] as const) {
      throwIfAborted(ctx.signal)
      ctx.log('info', `Checking ${pageName(p)} on ${v}`)
      try {
        const look = await lookAt(deps.browser, base, p, v, 0, ctx.signal, p === 'index.html' ? 5 : 3)
        const names: string[] = []
        for (const [i, s] of look.shots.entries()) { const n = `${p.replace(/[^a-z0-9]+/gi, '-')}-${v}-${i + 1}.jpg`; await fs.writeFile(path.join(dir, n), s.jpeg); names.push(`${program(ctx.project).up}review-shots/${n}`); files.push(path.join(dir, n)) }
        lines.push(`${p} on ${v} (${look.height}px tall): ${names.join(', ')}\n${look.report}`)
      } catch { throwIfAborted(ctx.signal); lines.push(`${p} on ${v}: could not be rendered.`) }
    }
    const { issues, ok } = await box.check()
    return { ok, files, message: `${lines.join('\n\n')}\n\nCheck results:\n${describeIssues(issues)}` }
  }

  async function refineCli(ctx: JobContext, box: ToolBox, first: RunResult, system: string, rounds: number, pages: () => Promise<string[]>, ending: string) {
    let run = first
    try {
      for (let round = 0; round < rounds; round++) {
        const removed = await box.site.purge()
        if (removed.length) ctx.log('warn', `Removed files that cannot be published: ${removed.slice(0, 5).join(', ')}`)
        const { ok, message, files } = await renderForCli(ctx, box, await pages())
        if (round > 0 && ok) break
        if (!run.sessionId) break
        ctx.log('info', 'Reviewing the result and polishing')
        const { run: go, attach } = program(ctx.project)
        run = await go(ctx, {
          system, tools: CLI_TOOLS, allow: CLI_ALLOW, onTool: followCli(ctx), resume: run.sessionId, spent: run.costUsd, spentTokens: run.tokens,
          ...(attach ? { images: files } : {}),
          prompt: `The app rendered the site. ${attach ? 'The screenshots are attached in the order listed below. Look at them' : 'Open the screenshots with Read'} and judge them as a demanding art director would: hierarchy, spacing, awkward wraps, weak or repetitive sections, contrast, anything broken or generic. Fix what you find, and clear every ERROR below. A sticky header appearing in every picture is normal.\n\n${message}\n\n${ending}`
        })
      }
    } finally {
      await fs.rm(path.join(ctx.dir, 'review-shots'), { recursive: true, force: true }).catch(() => {})
    }
    await box.site.purge()
    return run
  }

  async function buildCli(ctx: JobContext, box: ToolBox, capture: Capture, review: Review, plan: Plan) {
    const { run: go, workflow, site: at, up } = program(ctx.project)
    // Claude Code has no shell to copy images with, and Codex should not need one, so they are put in place first and unused ones removed after.
    const folder = new Folder(ctx.dir), placed: string[] = [], lines: string[] = []
    for (const a of capture.assets.slice(0, 80)) {
      throwIfAborted(ctx.signal)
      if (!a.path.startsWith('capture/assets/') || a.bytes > 25_000_000) continue
      try {
        const s = await box.importAsset(await folder.read(a.path), extOf(a.path), path.posix.basename(a.path))
        placed.push(s.path); lines.push(`${at}${s.path}${s.width ? ` ${s.width}x${s.height}` : ''} (${a.kind}${a.alt ? `, "${a.alt.slice(0, 80)}"` : ''}; was ${up}${a.path})`)
      } catch { /* unsupported file: the model simply does not get it */ }
    }
    const system = builderSystem(workflow)
    const first = await go(ctx, {
      system, tools: CLI_TOOLS, allow: CLI_ALLOW, onTool: followCli(ctx),
      prompt: `${siteData(capture, 200_000, `The full text is in ${up}capture.json.`)}\n\nImages ready to use:\n${lines.join('\n') || '(none)'}\n\n${buildTask(ctx.project, capture, review, plan)}`
    })
    if (!await box.site.exists('index.html')) throw new UserError(`${aiName(ctx.project.engine)} finished without writing the website. Try again, or pick another model.`)
    const run = await refineCli(ctx, box, first, system, 3, async () => plan.pages.map(p => p.file).slice(0, 8), 'When everything is right, end with the short plain-text summary for the project owner.')
    const all = (await box.site.snapshot()).map(f => f.text ?? '').join('\n')
    for (const p of placed) if (!all.includes(path.posix.basename(p))) await box.site.remove(p).catch(() => {})
    return run.text.trim()
  }

  return {
    async listModels(engine, apiKey) {
      // A sign-in uses the plan's allowance, so prices per token would only mislead.
      const unpriced = (l: ModelInfo[]) => l.map(({ inputPrice: _i, outputPrice: _o, ...m }) => m)
      if (engine === 'claude-code') return unpriced(staticModels())
      if (engine === 'codex') { const l = await codexModels(); return unpriced(l.length ? l : staticOpenAiModels()) }
      const key = apiKey ?? await deps.getApiKey(engine === 'openai' ? 'openai' : 'anthropic').catch(() => undefined)
      if (engine === 'openai') {
        if (!key && apiKey === undefined) return staticOpenAiModels()
        if (!key?.trim()) throw new UserError('Enter an OpenAI API key.')
        try {
          const ids: string[] = []
          for await (const m of openai.makeOpenAi(key.trim()).models.list()) ids.push(m.id)
          const list = mergeOpenAiModels(ids)
          if (!list.length && apiKey !== undefined) throw new UserError('This OpenAI key works, but it has no access to the GPT-6 models Curbpeal uses. Check the key\'s project and permissions at platform.openai.com.')
          return list.length ? list : staticOpenAiModels()
        } catch (e) {
          if (apiKey !== undefined) throw openai.friendlyOpenAiError(e)
          return staticOpenAiModels()
        }
      }
      if (!key && apiKey === undefined) return staticModels()
      if (!key?.trim()) throw new UserError('Enter an Anthropic API key.')
      try {
        const live: { id: string; display_name?: string; vision?: boolean }[] = []
        for await (const m of makeClient(key.trim()).models.list({ limit: 100 })) live.push({ id: m.id, display_name: m.display_name, vision: m.capabilities?.image_input?.supported })
        const list = mergeModels(live)
        return list.length ? list : staticModels()
      } catch (e) {
        if (apiKey !== undefined) throw friendlyApiError(e)
        return staticModels() // offline or a stale key: running a stage will explain
      }
    },

    detectCli: cliStatus,
    signInChatGPT,

    async review(ctx, capture) {
      ctx.log('info', 'Looking closely at the current website')
      const r = await analyse(ctx, capture, reviewTask(ctx.project), reviewSpec())
      ctx.log('success', `Review finished: ${r.findings.length} things to improve`)
      return r
    },

    async plan(ctx, capture, review) {
      ctx.log('info', 'Designing the replacement')
      const p = await analyse(ctx, capture, planTask(ctx.project, review), planSpec(capture))
      ctx.log('success', `Plan ready: ${p.pages.length} pages. ${p.headline}`)
      return p
    },

    async build(ctx, capture, review, plan) {
      const { engine } = ctx.project, viaCli = isCli(engine)
      // Fail before clearing the old build, not after.
      const api = viaCli ? undefined : await client(ctx)
      if (viaCli && !await findCli(engine)) throw new UserError(NOT_FOUND[engine])
      const box = new ToolBox(ctx, deps, { capture, plan })
      try {
        await box.site.clear()
        ctx.log('info', `Building ${plan.pages.length} pages`)
        let summary: string
        if (!api) summary = await buildCli(ctx, box, capture, review, plan)
        else {
          const shots = (await screenshots(ctx, capture, box.lab, 'home')).filter(b => b.type !== 'image' || (b.source.type === 'base64' && box.claim({ data: b.source.data, mediaType: b.source.media_type })))
          let nudges = 0
          const { text: said, ranOut } = await api.loop(box, {
            system: builderSystem(API_WORKFLOW), maxTurns: BUILD_TURNS,
            content: [...shots, text(siteData(capture, 200_000, 'Use read_captured_page for the rest.')), text(buildTask(ctx.project, capture, review, plan))],
            onStop: async () => ++nudges > 3 ? undefined : 'The job is not finished until you call finish. Continue: build anything missing, review it with screenshots, clear check_site, then call finish.'
          })
          if (!await box.site.exists('index.html')) throw new UserError(`${aiName(engine)} stopped before writing the website. Try again, or pick another model.`)
          if (ranOut) ctx.log('warn', `${aiName(engine)} used all its steps for this build. The site is complete enough to look at; ask for changes to refine it.`)
          summary = box.finished?.summary || said
        }
        const errors = report(ctx, (await box.check()).issues)
        ctx.siteChanged()
        if (!errors.length) ctx.log('success', 'The new website is ready')
        return { summary: summary || 'The new website is ready to look at.' }
      } finally { await box.lab.close() }
    },

    async revise(ctx: JobContext, history: ChatMessage[], message: string) {
      const [capture, plan] = await Promise.all([readJson<Capture>(ctx, 'capture.json'), readJson<Plan>(ctx, 'plan.json')])
      const box = new ToolBox(ctx, deps, { capture, plan })
      try {
        if (!await box.site.exists('index.html')) throw new UserError('There is no built website yet. Build it first, then ask for changes.')
        // The new message may already be the last entry of the history.
        const last = history.at(-1)
        const past = last?.role === 'user' && last.text === message ? history.slice(0, -1) : history
        const before = new Set((await box.check()).issues.filter(i => i.level === 'error').map(i => i.file + i.message))
        const fresh = async () => (await box.check()).issues.filter(i => i.level === 'error' && !before.has(i.file + i.message))
        const files = await box.list_files()
        let reply: string
        if (isCli(ctx.project.engine)) {
          const { run: go, workflow, site: at, up } = program(ctx.project)
          const system = builderSystem(workflow.replace(/\n- End with[^\n]*/, '').replace(/\n- Start with[^\n]*/, ''))
          const onTool = followCli(ctx)
          let edited = false
          let run = await go(ctx, {
            system, tools: CLI_TOOLS, allow: CLI_ALLOW, onTool: (n, i) => { if (n === 'Write' || n === 'Edit') edited = true; onTool(n, i) },
            prompt: `${capture ? `${siteData(capture, 30_000, `The full text is in ${up}capture.json.`)}\n\n` : ''}${reviseTask(ctx.project, past, message, plan, files.replace(/^/gm, at))}`
          })
          reply = run.text.trim()
          if (edited) {
            await box.site.purge()
            const problems = await fresh()
            if (problems.length && run.sessionId) {
              run = await go(ctx, { system, tools: CLI_TOOLS, allow: CLI_ALLOW, onTool, resume: run.sessionId, spent: run.costUsd, spentTokens: run.tokens, prompt: `Your change introduced these problems. Fix them, then repeat your short reply to the owner.\n${describeIssues(problems)}` })
              reply = run.text.trim() || reply
              await box.site.purge()
            }
            box.edited = true
          }
        } else {
          let nudges = 0
          const r = await (await client(ctx)).loop(box, {
            system: builderSystem(API_WORKFLOW.replace(/\n- Call finish[^\n]*/, '').replace(/\n- Start with[^\n]*/, '')), tools: REVISE_TOOLS, maxTurns: REVISE_TURNS,
            content: [...(capture ? [text(siteData(capture, 30_000, 'Use read_captured_page for the rest.'))] : []), text(reviseTask(ctx.project, past, message, plan, files))],
            onStop: async () => {
              if (!box.edited || nudges >= 2) return undefined
              const problems = await fresh()
              if (!problems.length) return undefined
              nudges++
              return `Your change introduced these problems. Fix them, then repeat your short reply to the owner.\n${describeIssues(problems)}`
            }
          })
          reply = r.text
          if (r.ranOut) ctx.log('warn', `${aiName(ctx.project.engine)} used all its steps for this change. Check the result and ask again if something is missing.`)
        }
        if (box.edited) { report(ctx, await fresh()); ctx.siteChanged() }
        return { reply: reply || (box.edited ? 'Done. Have a look at the preview.' : 'I did not change anything. Could you say a bit more about what you want?') }
      } finally { await box.lab.close() }
    }
  }
}
