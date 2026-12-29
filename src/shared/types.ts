/** Shared contracts. Every module codes against this file. Keep it free of Node/Electron/DOM imports. */

// ───────────── Models & engines ─────────────
export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max'
/**
 * 'claude-code' = Anthropic's own `claude` program, if the user already has it and signed in to it themselves. Anthropic does
 * not let other apps offer Claude login, so nothing here may start that sign-in or suggest it.
 * 'chatgpt' = the user's ChatGPT plan, through OpenAI's sign-in for open-source apps. 'api' = Anthropic API key. 'openai' = OpenAI API key.
 */
export type EngineKind = 'claude-code' | 'chatgpt' | 'api' | 'openai'
export const ENGINES: readonly EngineKind[] = ['claude-code', 'chatgpt', 'api', 'openai']
/** Engines that use up a plan instead of costing money per request. */
export const onPlan = (e: EngineKind) => e === 'claude-code' || e === 'chatgpt'
/** Reads a stored engine. Until v0.3.0 the ChatGPT plan went through Codex. */
export const asEngine = (v: unknown) => ENGINES.find(k => k === (v === 'codex' ? 'chatgpt' : v))
export const aiName = (e: EngineKind) => e === 'chatgpt' || e === 'openai' ? 'ChatGPT' : 'Claude'
export interface CliStatus { found: boolean; version?: string; /** Absent when the program is too old to say. */ signedIn?: boolean }
export interface ChatGptStatus { signedIn: boolean; email?: string }
export interface ModelInfo {
  id: string
  name: string
  blurb: string
  /** USD per million tokens, when known. */
  inputPrice?: number
  outputPrice?: number
  recommended?: boolean
}

// ───────────── Projects ─────────────
export type Stage = 'capture' | 'review' | 'plan' | 'build' | 'publish' | 'golive'
export type StageStatus = 'idle' | 'running' | 'done' | 'error'
export interface StageState { status: StageStatus; startedAt?: string; finishedAt?: string; error?: string }

export interface Project {
  id: string
  name: string
  /** Normalised absolute URL of the existing website. */
  sourceUrl: string
  /** Free text from the user: goals, tone, things to keep. */
  brief: string
  engine: EngineKind
  model: string
  effort: Effort
  /** true = stop after the plan so the user can edit/approve before building. */
  pauseAfterPlan: boolean
  createdAt: string
  updatedAt: string
  stages: Record<Stage, StageState>
  usage: Usage
  versions: SiteVersion[]
  /** id of the version currently in site/ */
  currentVersion?: string
  deployment?: Deployment
  golive?: GoLive
  archived?: boolean
}
/** Row on the home screen. */
export interface ProjectSummary {
  id: string; name: string; sourceUrl: string; updatedAt: string
  /** Furthest stage finished, or running/error stage. */
  stage: Stage; status: StageStatus
  /** media URL for a thumbnail, see mediaUrl() in shared/ipc.ts */
  thumbnail?: string
  previewUrl?: string
  archived?: boolean
}
export interface NewProjectInput {
  sourceUrl: string; name?: string; brief?: string
  engine: EngineKind; model: string; effort: Effort; pauseAfterPlan: boolean
}
export interface Usage { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number; costUsd: number }
export interface SiteVersion { id: string; createdAt: string; label: string; pages: string[] }

// ───────────── Capture (current website) ─────────────
export interface Capture {
  url: string            // final URL after redirects
  capturedAt: string
  title: string
  pages: CapturedPage[]
  assets: CapturedAsset[]
  brand: { colors: { hex: string; weight: number }[]; fonts: string[]; logo?: string /* path of an asset */ }
  contact: { emails: string[]; phones: string[]; addresses: string[]; socials: { platform: string; url: string }[]; hours?: string }
  /** Detected platform/builder e.g. WordPress, Wix, Squarespace. */
  platform?: string
  /** Measured, not guessed. */
  metrics: { homeLoadMs?: number; homeBytes?: number; homeRequests?: number; https: boolean; mobileFriendly: boolean; brokenLinks: string[] }
  /** Things the crawl could not do (blocked page, timeouts…). */
  warnings: string[]
}
export interface CapturedPage {
  url: string; path: string; title: string; description: string; lang?: string
  status: number
  headings: { level: number; text: string }[]
  /** Visible text as light markdown, max ~20k chars. */
  text: string
  links: { href: string; text: string; internal: boolean }[]
  images: { src: string; alt: string; asset?: string; width?: number; height?: number }[]
  forms: { action: string; method: string; fields: { name: string; type: string; label: string; required: boolean }[] }[]
  embeds: string[]        // iframes: maps, video, booking widgets
  jsonLd: unknown[]
  /** Project-relative paths */
  screenshotDesktop?: string; screenshotMobile?: string
  screenshotFull?: string // full-page desktop, height-capped
}
/** File saved under capture/assets/. `path` is relative to the project folder. */
export interface CapturedAsset { path: string; sourceUrl: string; kind: 'image' | 'logo' | 'icon' | 'document'; width?: number; height?: number; bytes: number; alt?: string }

// ───────────── Review & plan ─────────────
export type ScoreKey = 'design' | 'content' | 'mobile' | 'speed' | 'seo' | 'accessibility' | 'conversion' | 'trust'
export interface Review {
  summary: string
  business: { name: string; industry: string; location?: string; audience: string; offer: string; goal: string }
  scores: Record<ScoreKey, { score: number /* 0-100 */; note: string }>
  findings: { title: string; detail: string; impact: 'high' | 'medium' | 'low'; page?: string; fix: string }[]
  keep: string[]
  /** Facts the new site must preserve verbatim (phone, address, prices…). */
  facts: string[]
}
export interface Plan {
  headline: string        // the one-line idea of the redesign
  strategy: string
  design: {
    direction: string
    colors: { name: string; hex: string; role: 'background' | 'surface' | 'text' | 'muted' | 'primary' | 'accent' }[]
    fonts: { heading: string; body: string; rationale: string }   // Google Fonts family names
    signature: string     // the memorable visual idea
    imagery: string
  }
  pages: PlanPage[]
  improvements: { from: string; to: string }[]
  /** Questions for the business; never blocks building. */
  openQuestions: string[]
}
export interface PlanPage {
  file: string            // e.g. "index.html", "services.html"
  title: string; purpose: string
  /** Old paths that should redirect here. */
  replaces: string[]
  sections: { name: string; layout: 'hero' | 'split' | 'grid' | 'list' | 'gallery' | 'quote' | 'stats' | 'steps' | 'faq' | 'form' | 'map' | 'cta' | 'text' | 'footer'; content: string }[]
}

// ───────────── Publishing ─────────────
export type HostKind = 'vercel' | 'netlify' | 'cloudflare-temp'
export interface Deployment {
  host: HostKind
  url: string             // public preview URL
  proposalUrl?: string    // public before/after page for the client
  siteId?: string         // host-side project/site id, reused on republish and go-live
  teamId?: string
  versionId: string
  publishedAt: string
  expiresAt?: string      // temporary hosts
  claimUrl?: string       // sensitive: whoever has it owns the deployment
  /** Preview = noindex + concept ribbon. false once live. */
  preview: boolean
}
export interface PublishOptions { host: HostKind; includeProposal: boolean; ribbon: boolean }

// ───────────── Go live / DNS ─────────────
export type DnsType = 'A' | 'AAAA' | 'CNAME' | 'TXT' | 'MX' | 'NS' | 'CAA'
export interface DnsRecord { type: DnsType; name: string /* "@" or "www" */; value: string; ttl?: number; priority?: number }
export interface DnsChange { action: 'add' | 'replace' | 'remove' | 'keep'; record: DnsRecord; previous?: DnsRecord; why: string; done?: boolean }
export interface GoLive {
  domain: string          // apex, e.g. example.com
  host: Exclude<HostKind, 'cloudflare-temp'>
  /** Where the domain's DNS is managed, from its nameservers. */
  dnsProvider: { name: string; url?: string; nameservers: string[] }
  current: DnsRecord[]    // snapshot taken before any change: the rollback reference
  changes: DnsChange[]
  warnings: string[]
  status: 'waiting-dns' | 'partial' | 'live'
  checkedAt?: string
  sslReady?: boolean
}

// ───────────── Settings ─────────────
/** Secret values never cross to the renderer; it only learns whether they are set. */
export type SecretKey = 'anthropic' | 'openai' | 'vercel' | 'netlify'
export interface Settings {
  projectsDir: string
  defaultEngine: EngineKind; defaultModel: string; defaultEffort: Effort; pauseAfterPlan: boolean
  defaultHost: HostKind
  vercelTeamId?: string
  /** Shown on the proposal page. */
  agency: { name: string; email: string; phone: string; website: string }
}
export interface SettingsView extends Settings {
  secrets: Record<SecretKey, boolean>
  /** false when the OS offers no keychain; secrets are then kept for this session only. */
  secureStorage: boolean
  claudeCode: CliStatus
  chatgpt: ChatGptStatus
  npxFound: boolean
}

// ───────────── Live events (main → renderer) ─────────────
export type AppEvent =
  | { type: 'project'; project: Project }                                   // any change to project.json
  | { type: 'log'; projectId: string; entry: LogEntry }
  | { type: 'stream'; projectId: string; stage: Stage; text: string }       // incremental text from the model
  | { type: 'site-changed'; projectId: string }                             // site/ changed; reload preview
export interface LogEntry { at: string; stage: Stage; level: 'info' | 'success' | 'warn' | 'error'; message: string }
export interface ChatMessage { id: string; at: string; role: 'user' | 'assistant'; text: string; versionId?: string }
