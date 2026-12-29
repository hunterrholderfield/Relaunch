import { z } from 'zod'
import type { Capture, Plan, Review } from '../../shared/types'

const score = z.object({ score: z.number().describe('0 to 100, whole number'), note: z.string().describe('One sentence of evidence') })
export const ReviewSchema = z.object({
  summary: z.string(),
  business: z.object({
    name: z.string(), industry: z.string(),
    location: z.string().nullable().describe('null when the site does not say'),
    audience: z.string(), offer: z.string(), goal: z.string().describe('The one action the site should get visitors to take')
  }),
  scores: z.object({ design: score, content: score, mobile: score, speed: score, seo: score, accessibility: score, conversion: score, trust: score }),
  findings: z.array(z.object({
    title: z.string(), detail: z.string(), impact: z.enum(['high', 'medium', 'low']),
    page: z.string().nullable().describe('Path of the page, or null when it applies everywhere'), fix: z.string()
  })),
  keep: z.array(z.string()),
  facts: z.array(z.string()).describe('Copied verbatim from the captured site')
})

export const PlanSchema = z.object({
  headline: z.string(), strategy: z.string(),
  design: z.object({
    direction: z.string(),
    colors: z.array(z.object({ name: z.string(), hex: z.string().describe('#rrggbb'), role: z.enum(['background', 'surface', 'text', 'muted', 'primary', 'accent']) })),
    fonts: z.object({ heading: z.string(), body: z.string(), rationale: z.string() }),
    signature: z.string(), imagery: z.string()
  }),
  pages: z.array(z.object({
    file: z.string().describe('Lower-case file name such as index.html or services.html'),
    title: z.string(), purpose: z.string(), replaces: z.array(z.string()).describe('Old paths, exactly as listed'),
    sections: z.array(z.object({
      name: z.string(),
      layout: z.enum(['hero', 'split', 'grid', 'list', 'gallery', 'quote', 'stats', 'steps', 'faq', 'form', 'map', 'cta', 'text', 'footer']),
      content: z.string()
    }))
  })),
  improvements: z.array(z.object({ from: z.string(), to: z.string() })),
  openQuestions: z.array(z.string())
})

/** A stage's schema plus the rules JSON Schema cannot express. */
export interface Spec<T> {
  schema: z.ZodType
  /** Problems worth asking Claude to fix. */
  problems(value: any): string[]
  /** Final tidy-up. Must return something usable or throw. */
  finish(value: any): T
}

export function reviewSpec(): Spec<Review> {
  return {
    schema: ReviewSchema,
    problems: (r: z.infer<typeof ReviewSchema>) => [
      ...(r.findings.length ? [] : ['findings is empty; list the most important problems.']),
      ...(r.summary.trim() ? [] : ['summary is empty.'])
    ],
    finish: (r: z.infer<typeof ReviewSchema>) => {
      const { location, ...business } = r.business
      const rank = { high: 0, medium: 1, low: 2 }
      return {
        ...r,
        business: { ...business, ...(location?.trim() ? { location } : {}) },
        scores: Object.fromEntries(Object.entries(r.scores).map(([k, s]) => [k, { ...s, score: Math.max(0, Math.min(100, Math.round(s.score))) }])) as Review['scores'],
        findings: r.findings.map(({ page, ...f }) => ({ ...f, ...(page ? { page } : {}) })).sort((a, b) => rank[a.impact] - rank[b.impact])
      }
    }
  }
}

const pathKey = (p: string) => {
  let s = p.split(/[?#]/)[0]
  try { s = decodeURIComponent(s) } catch { /* keep */ }
  return '/' + s.replace(/^\/+|\/+$/g, '').toLowerCase()
}
export const oldPaths = (c: Capture) => [...new Set(c.pages.filter(p => p.status < 400).map(p => p.path || '/'))]
const goodFile = /^[a-z0-9]+(?:-[a-z0-9]+)*\.html$/

export function planSpec(capture: Capture): Spec<Plan> {
  const uncovered = (p: Plan) => { const have = new Set(p.pages.flatMap(x => x.replaces.map(pathKey))); return oldPaths(capture).filter(o => !have.has(pathKey(o))) }
  return {
    schema: PlanSchema,
    problems: (p: Plan) => {
      const out: string[] = []
      if (!p.pages.some(x => x.file === 'index.html')) out.push('pages must include index.html.')
      const seen = new Set<string>()
      for (const x of p.pages) {
        if (!goodFile.test(x.file) || x.file === '404.html') out.push(`"${x.file}" is not a valid page file. Use lower-case words joined by hyphens, ending in .html, in the top folder. 404.html is added automatically.`)
        if (seen.has(x.file)) out.push(`${x.file} is listed twice.`)
        seen.add(x.file)
        if (x.sections.length < 2) out.push(`${x.file} needs real sections with copy direction.`)
      }
      for (const c of p.design.colors) if (!/^#[0-9a-f]{6}$/i.test(c.hex)) out.push(`Colour "${c.name}" needs a #rrggbb value.`)
      for (const role of ['background', 'text', 'primary'] as const) if (!p.design.colors.some(c => c.role === role)) out.push(`design.colors has no ${role} colour.`)
      const missing = uncovered(p)
      if (missing.length) out.push(`These old paths are in no page's "replaces": ${missing.join(', ')}. Add each to the page that best serves its visitors.`)
      return out
    },
    finish: (p: Plan) => {
      const pages: Plan['pages'] = []
      for (const x of p.pages) {
        const file = (x.file.toLowerCase().replace(/\.html?$/, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'page') + '.html'
        const same = pages.find(q => q.file === file)
        if (file === '404.html') continue
        if (same) { same.sections.push(...x.sections); same.replaces.push(...x.replaces) } else pages.push({ ...x, file, replaces: [...x.replaces] })
      }
      if (!pages.length) throw new Error('The plan has no pages.')
      if (!pages.some(x => x.file === 'index.html')) pages[0].file = 'index.html'
      const home = pages.find(x => x.file === 'index.html')!
      // Each old path redirects to exactly one page, and none is left out.
      const known = new Map(oldPaths(capture).map(o => [pathKey(o), o]))
      const taken = new Set<string>()
      for (const x of [home, ...pages.filter(q => q !== home)]) {
        x.replaces = x.replaces.flatMap(r => { const k = pathKey(r); if (!known.has(k) || taken.has(k) || (k === '/' && x !== home)) return []; taken.add(k); return [known.get(k)!] })
      }
      for (const [k, o] of known) {
        if (taken.has(k)) continue
        const words = new Set(k.split(/[^a-z0-9]+/).filter(w => w.length > 2))
        const best = pages.map(x => ({ x, n: `${x.file} ${x.title}`.toLowerCase().split(/[^a-z0-9]+/).filter(w => words.has(w)).length })).sort((a, b) => b.n - a.n)[0]
        ;(best.n && k !== '/' ? best.x : home).replaces.push(o)
      }
      const colors = p.design.colors.filter(c => /^#[0-9a-f]{6}$/i.test(c.hex))
      for (const [role, hex] of [['background', '#ffffff'], ['text', '#1c1c1c'], ['primary', capture.brand.colors[0]?.hex ?? '#1f4e5f']] as const) if (!colors.some(c => c.role === role)) colors.push({ name: role, hex, role })
      return { ...p, design: { ...p.design, colors }, pages: [home, ...pages.filter(x => x !== home)] }
    }
  }
}
