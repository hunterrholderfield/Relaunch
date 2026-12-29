import type { ModelInfo, Usage } from '../../shared/types'

/** USD per million tokens. Cache writes use the 5-minute TTL rate. */
interface Price { input: number; output: number; cacheRead: number; cacheWrite: number }
interface Row { name: string; blurb: string; price: Price; recommended?: boolean }

const price = (input: number, output: number, cacheRead: number): Price => ({ input, output, cacheRead, cacheWrite: input * 1.25 })

/** Curated facts for models we know. Anything newer still shows up through the Models API, without a price. */
const TABLE: Record<string, Row> = {
  'claude-opus-5-6': { name: 'Claude Opus 5.6', blurb: 'Best balance of design quality and cost. The right choice for most websites.', price: price(4, 20, 0.2), recommended: true },
  'claude-fable-5-2': { name: 'Claude Fable 5.2', blurb: 'The most capable model. Slower and costlier; for showcase projects.', price: price(8, 40, 0.2) },
  'claude-sonnet-5-6': { name: 'Claude Sonnet 5.6', blurb: 'Quicker and cheaper than Opus, with good results on simpler sites.', price: price(2, 10, 0.1) },
  'claude-haiku-5-5': { name: 'Claude Haiku 5.5', blurb: 'Fastest and cheapest. Good for rough drafts and trying the app out.', price: price(0.1, 0.5, 0.01) }
}
/** Older or restricted Claude 5 models, only listed when the user's key offers them. */
const OLDER: Record<string, Row> = {
  'claude-fable-5-1': { name: 'Claude Fable 5.1', blurb: 'Previous Fable model.', price: price(10, 50, 0.25) },
  'claude-fable-5': { name: 'Claude Fable 5', blurb: 'Earlier Fable model.', price: price(10, 50, 1) },
  'claude-opus-5-5': { name: 'Claude Opus 5.5', blurb: 'Previous Opus model. Works for accounts with zero data retention.', price: price(4, 20, 0.2) },
  'claude-opus-5': { name: 'Claude Opus 5', blurb: 'Earlier Opus model.', price: price(5, 25, 0.5) },
  'claude-sonnet-5-5': { name: 'Claude Sonnet 5.5', blurb: 'Previous Sonnet model.', price: price(2, 10, 0.1) },
  'claude-sonnet-5': { name: 'Claude Sonnet 5', blurb: 'Earlier Sonnet model.', price: price(2, 10, 0.2) },
  'claude-mythos-5-2': { name: 'Claude Mythos 5.2', blurb: 'For verified organisations only.', price: price(8, 40, 0.2) },
  'claude-mythos-5-1': { name: 'Claude Mythos 5.1', blurb: 'For verified organisations only.', price: price(10, 50, 0.25) },
  // Not offered as a choice, but a refusal fallback can run on it.
  'claude-opus-4-8': { name: 'Claude Opus 4.8', blurb: '', price: price(5, 25, 0.5) }
}

const info = (id: string, row: Row): ModelInfo => ({
  id, name: row.name, blurb: row.blurb, inputPrice: row.price.input, outputPrice: row.price.output,
  ...(row.recommended ? { recommended: true } : {})
})

export const staticModels = (): ModelInfo[] => Object.entries(TABLE).map(([id, row]) => info(id, row))

const parse = (id: string) => {
  const m = /^claude-([a-z]+)-(\d{1,2})(?:-(\d{1,2}))?(?:-\d{8})?$/.exec(id)
  return m ? { tier: m[1], version: Number(m[2]) * 100 + Number(m[3] ?? 0) } : undefined
}
const TIERS = ['opus', 'fable', 'sonnet', 'haiku', 'mythos']

/** Live list → what we show: Claude 5 and later, newest of each tier first, then older ones. */
export function mergeModels(live: { id: string; display_name?: string; vision?: boolean }[]): ModelInfo[] {
  const rows = live.flatMap(m => {
    const p = parse(m.id)
    return p && p.version >= 500 && m.vision !== false ? [{ ...m, ...p }] : []
  })
  rows.sort((a, b) => b.version - a.version || a.id.length - b.id.length)
  const seen = new Set<string>()
  const newest: typeof rows = [], older: typeof rows = []
  for (const r of rows) {
    if (seen.has(r.tier + r.version)) continue
    ;(seen.has(r.tier) ? older : newest).push(r)
    seen.add(r.tier).add(r.tier + r.version)
  }
  const rank = (t: string) => (TIERS.indexOf(t) + 1) || TIERS.length + 1
  const byTier = (a: { tier: string; version: number }, b: { tier: string; version: number }) => rank(a.tier) - rank(b.tier) || b.version - a.version
  const list = [...newest.sort(byTier), ...older.sort(byTier)].map((r): ModelInfo => {
    const known = TABLE[r.id] ?? OLDER[r.id]
    return known ? info(r.id, known) : { id: r.id, name: r.display_name || r.id, blurb: 'New model from Anthropic.' }
  })
  if (list.length && !list.some(m => m.recommended)) (list.find(m => m.id.startsWith('claude-opus-')) ?? list[0]).recommended = true
  return list
}

/** Request options that not every Claude 5 model accepts. */
export function modelFeatures(id: string) {
  const haiku = id.startsWith('claude-haiku-')
  return {
    /** Server-side retry on another model when a safety classifier declines by mistake. */
    fallbacks: !haiku && !/^claude-sonnet-5(-\d{8})?$/.test(id),
    /** Short progress notes between tool calls. */
    progressNotes: !haiku && !/^claude-(opus|sonnet)-5(-\d{8})?$/.test(id)
  }
}

export interface TokenCounts { input: number; output: number; cacheRead: number; cacheWrite: number }

export function toUsage(model: string, t: TokenCounts): Usage {
  const id = model.replace(/-\d{8}$/, '')
  let p: Price | undefined = (TABLE[id] ?? OLDER[id])?.price
  if (!p) { // unknown newer model: closest known relative, so the running total is an estimate and not zero
    const tier = parse(id)?.tier
    p = Object.entries(TABLE).find(([k]) => parse(k)?.tier === tier)?.[1].price
  }
  let cost = 0
  if (p) {
    // Haiku 5.5 has a second rate card for prompts above 100K tokens.
    const factor = id.startsWith('claude-haiku-5') && t.input + t.cacheRead + t.cacheWrite > 100_000 ? 5 : 1
    cost = (t.input * p.input + t.output * p.output + t.cacheRead * p.cacheRead + t.cacheWrite * p.cacheWrite) * factor / 1e6
  }
  return { inputTokens: t.input, outputTokens: t.output, cacheReadTokens: t.cacheRead, cacheWriteTokens: t.cacheWrite, costUsd: cost }
}

// ───────────── OpenAI ─────────────

/** Prices for prompts up to 272K tokens. Above that, input costs double and output half as much again. */
const OPENAI: Record<string, Row> = {
  'gpt-6.2-sol': { name: 'GPT-6.2 Sol', blurb: 'Good design and writing at a moderate cost. The right choice for most websites.', price: price(2, 10, 0.1), recommended: true },
  'gpt-6.3-astra': { name: 'GPT-6.3 Astra', blurb: "OpenAI's most capable model. Slower and costlier; for showcase projects.", price: price(8, 40, 0.4) },
  'gpt-6.1-terra': { name: 'GPT-6.1 Terra', blurb: 'Lighter and cheaper, for simpler sites.', price: price(1, 5, 0.05) },
  'gpt-6-luna': { name: 'GPT-6 Luna', blurb: 'Fastest and cheapest. Good for rough drafts and trying the app out.', price: price(0.1, 0.5, 0.01) }
}
export const staticOpenAiModels = (): ModelInfo[] => Object.entries(OPENAI).map(([id, row]) => info(id, row))

const parseGpt = (id: string) => {
  const m = /^gpt-(\d{1,2})(?:\.(\d{1,2}))?-([a-z]+)$/.exec(id)
  return m ? { family: m[3], version: Number(m[1]) * 100 + Number(m[2] ?? 0) } : undefined
}
/** What the account offers → what we show: the models we know, plus anything newer in the same families. */
export function mergeOpenAiModels(ids: string[]): ModelInfo[] {
  const known = staticOpenAiModels().filter(m => ids.includes(m.id))
  const newest = new Map(Object.keys(OPENAI).map(id => { const p = parseGpt(id)!; return [p.family, p.version] }))
  const newer = [...new Set(ids)].filter(id => { const p = parseGpt(id); return p && newest.has(p.family) && p.version > newest.get(p.family)! })
    .map((id): ModelInfo => ({ id, name: id.replace(/^gpt-/, 'GPT-').replace(/-([a-z])([a-z]*)$/, (_, a: string, b: string) => ` ${a.toUpperCase()}${b}`), blurb: 'New model from OpenAI.' }))
  const list = [...known, ...newer]
  if (list.length && !list.some(m => m.recommended)) list[0].recommended = true
  return list
}

/** `t` is one request, or with perRequest false the sum of several, which says nothing about the size of any one prompt. */
export function openAiUsage(model: string, t: TokenCounts, perRequest = true): Usage {
  const p = (OPENAI[model] ?? Object.entries(OPENAI).find(([id]) => parseGpt(id)!.family === parseGpt(model)?.family)?.[1])?.price
  const long = perRequest && t.input + t.cacheRead + t.cacheWrite > 272_000
  const cost = p ? ((t.input * p.input + t.cacheRead * p.cacheRead + t.cacheWrite * p.cacheWrite) * (long ? 2 : 1) + t.output * p.output * (long ? 1.5 : 1)) / 1e6 : 0
  return { inputTokens: t.input, outputTokens: t.output, cacheReadTokens: t.cacheRead, cacheWriteTokens: t.cacheWrite, costUsd: cost }
}
