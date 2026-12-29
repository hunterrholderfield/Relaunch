import type {
  AppEvent, Capture, ChatMessage, Deployment, Effort, EngineKind, GoLive, HostKind, LogEntry, ModelInfo, NewProjectInput,
  Plan, Project, ProjectSummary, PublishOptions, Review, SecretKey, Settings, SettingsView, Stage
} from './types'

/** Exposed as window.curbpeal. Every method rejects with an Error whose message is fit to show the user. */
export interface Api {
  settings: {
    get(): Promise<SettingsView>
    save(patch: Partial<Settings>): Promise<SettingsView>
    /** Verifies with the service before saving. Empty string removes it. */
    setSecret(key: SecretKey, value: string): Promise<SettingsView>
    chooseProjectsDir(): Promise<SettingsView>
    /** Looks again for the sign-in programs and whether they are signed in. */
    recheck(): Promise<SettingsView>
    /** Runs the vendor's own sign-in, which opens the browser. Resolves once signed in; rejects when it fails or is cancelled. */
    /** ChatGPT only: Claude login must never be offered here. */
    signInChatGPT(another?: boolean): Promise<SettingsView>
    /** `confirmed` is false when OpenAI could not be told; the sign-in is gone from this computer either way. */
    signOutChatGPT(): Promise<{ settings: SettingsView; confirmed: boolean }>
    cancelSignIn(): Promise<void>
  }
  models: { list(engine: EngineKind): Promise<ModelInfo[]> }
  projects: {
    list(): Promise<ProjectSummary[]>
    create(input: NewProjectInput): Promise<Project>
    get(id: string): Promise<Project>
    update(id: string, patch: { name?: string; brief?: string; engine?: EngineKind; model?: string; effort?: Effort; pauseAfterPlan?: boolean; archived?: boolean }): Promise<Project>
    /** Moves the folder to the OS trash. */
    remove(id: string): Promise<void>
    openFolder(id: string): Promise<void>
    capture(id: string): Promise<Capture | null>
    review(id: string): Promise<Review | null>
    plan(id: string): Promise<Plan | null>
    savePlan(id: string, plan: Plan): Promise<void>
    log(id: string): Promise<LogEntry[]>
    chat(id: string): Promise<ChatMessage[]>
  }
  run: {
    /** Runs stages from `from` onward: capture→review→plan→(pause?)→build. Returns immediately; progress arrives as events. */
    start(id: string, from: Exclude<Stage, 'publish' | 'golive'>): Promise<void>
    stop(id: string): Promise<void>
    /** Ask for a change to the built site. Returns immediately; reply arrives in chat + events. */
    revise(id: string, message: string): Promise<void>
    restoreVersion(id: string, versionId: string): Promise<Project>
  }
  preview: {
    /** Local http URL (127.0.0.1) serving the project's site/ folder. */
    url(id: string): Promise<string>
    openExternal(url: string): Promise<void>
  }
  publish: {
    deploy(id: string, options: PublishOptions): Promise<Deployment>
    exportZip(id: string): Promise<string | null>
    /** Writes proposal html to a user-chosen file. */
    exportProposal(id: string): Promise<string | null>
    hosts(): Promise<{ kind: HostKind; ready: boolean; reason?: string }[]>
  }
  golive: {
    /** Attaches the domain at the host, republishes without ribbon/noindex, reads current DNS, computes changes. */
    prepare(id: string, domain: string): Promise<GoLive>
    check(id: string): Promise<GoLive>
    /** Plain-text instructions to send to whoever controls the domain. */
    instructions(id: string): Promise<string>
  }
  on(listener: (e: AppEvent) => void): () => void
}

/** IPC channel is `${group}.${method}`, args passed positionally. Events go over 'event'. */
export const CHANNELS = {
  settings: ['get', 'save', 'setSecret', 'chooseProjectsDir', 'recheck', 'signInChatGPT', 'signOutChatGPT', 'cancelSignIn'],
  models: ['list'],
  projects: ['list', 'create', 'get', 'update', 'remove', 'openFolder', 'capture', 'review', 'plan', 'savePlan', 'log', 'chat'],
  run: ['start', 'stop', 'revise', 'restoreVersion'],
  preview: ['url', 'openExternal'],
  publish: ['deploy', 'exportZip', 'exportProposal', 'hosts'],
  golive: ['prepare', 'check', 'instructions']
} as const

/** Project files (screenshots, assets) are readable in the renderer through a custom protocol. */
export const mediaUrl = (projectId: string, relPath: string) =>
  `curbpeal-media://${projectId}/${relPath.split('/').map(encodeURIComponent).join('/')}`
