import type { Capture, ChatMessage, CliStatus, SignInEngine, Deployment, GoLive, ModelInfo, Plan, Project, PublishOptions, Review, SecretKey, Settings, SiteVersion, Stage, Usage, EngineKind, LogEntry, HostKind } from '../shared/types'

/**
 * Seams between main-process modules. Nothing but src/main/index.ts, src/main/app/* and
 * src/main/capture/browser.ts may import 'electron', so the rest runs under vitest.
 *
 * Project folder:  project.json  capture.json  review.json  plan.json  chat.json  log.jsonl
 *                  capture/{screens,assets}/   site/ (built website)   versions/<id>/ (copies of site/)
 */
export interface JobContext {
  project: Project
  /** Absolute project folder. */
  dir: string
  signal: AbortSignal
  log(level: LogEntry['level'], message: string): void
  stream(text: string): void
  addUsage(u: Usage): void
  siteChanged(): void
}

/** Loads pages in a real browser. Implemented on Electron (capture/browser.ts); faked in tests. */
export interface PageBrowser {
  open(url: string, opts: { width: number; height: number; mobile?: boolean; timeoutMs?: number; signal?: AbortSignal }): Promise<BrowserPage>
  dispose(): Promise<void>
}
export interface BrowserPage {
  finalUrl: string; status: number
  stats: { loadMs: number; bytes: number; requests: number; failed: string[]; consoleErrors: string[] }
  evaluate<T>(script: string): Promise<T>
  /** JPEG. fullPage is capped at maxHeight (default 8000). */
  screenshot(opts?: { fullPage?: boolean; maxHeight?: number; quality?: number }): Promise<Buffer>
  close(): Promise<void>
}

// src/main/capture/index.ts
export type CaptureSite = (ctx: JobContext, browser: PageBrowser) => Promise<Capture>

// src/main/ai/index.ts
export interface AiDeps {
  getApiKey(provider: 'anthropic' | 'openai'): Promise<string | undefined>
  browser: PageBrowser
  /** Local URL serving ctx.dir/site */
  previewUrl(projectId: string): Promise<string>
}
export interface Ai {
  listModels(engine: EngineKind, apiKey?: string): Promise<ModelInfo[]>
  detectCli(engine: SignInEngine): Promise<CliStatus>
  /** Starts the vendor's own browser sign-in and waits for it. */
  signIn(engine: SignInEngine, signal: AbortSignal): Promise<void>
  review(ctx: JobContext, capture: Capture): Promise<Review>
  plan(ctx: JobContext, capture: Capture, review: Review): Promise<Plan>
  /** Writes ctx.dir/site from scratch. */
  build(ctx: JobContext, capture: Capture, review: Review, plan: Plan): Promise<{ summary: string }>
  /** Edits ctx.dir/site in place. */
  revise(ctx: JobContext, history: ChatMessage[], message: string): Promise<{ reply: string }>
}
export type CreateAi = (deps: AiDeps) => Ai

// src/main/publish/index.ts
export interface PublishDeps { getSecret(key: SecretKey): Promise<string | undefined>; getSettings(): Promise<Settings>; fetch?: typeof fetch }
export interface Publisher {
  /** Throws a user-facing Error if the token is not accepted. */
  verifyToken(kind: 'vercel' | 'netlify', token: string): Promise<void>
  hosts(): Promise<{ kind: HostKind; ready: boolean; reason?: string }[]>
  deploy(ctx: JobContext, opts: PublishOptions): Promise<Deployment>
  proposalHtml(ctx: Pick<JobContext, 'project' | 'dir'>): Promise<string>
  prepareGoLive(ctx: JobContext, domain: string): Promise<{ golive: GoLive; deployment: Deployment }>
  checkGoLive(project: Project): Promise<GoLive>
  instructions(project: Project): string
}
export type CreatePublisher = (deps: PublishDeps) => Publisher
export type { SiteVersion, Stage }
