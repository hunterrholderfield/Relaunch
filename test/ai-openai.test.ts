import { promises as fs } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { createAi } from '../src/main/ai'
import { explain } from '../src/main/ai/codex'
import { mergeOpenAiModels, openAiUsage } from '../src/main/ai/models'
import { fakeBrowser, makeJob } from './helpers/ai-fixtures'
import { startMockOpenAi, type MockOpenAi } from './helpers/mock-openai'

let job: Awaited<ReturnType<typeof makeJob>>, mock: MockOpenAi
const ai = createAi({ getApiKey: async p => p === 'openai' ? 'sk-test' : undefined, browser: fakeBrowser().browser, previewUrl: async () => 'http://127.0.0.1:1/' })
beforeEach(async () => { mock = await startMockOpenAi(); process.env.OPENAI_BASE_URL = mock.url; job = await makeJob({ engine: 'openai', model: 'gpt-6.2-sol' }) })
afterEach(async () => { delete process.env.OPENAI_BASE_URL; expect(mock.violations).toEqual([]); await mock.close(); await job.clean() })

test('models: known ones first, newer ones without a price, a bad key explained', async () => {
  const list = await ai.listModels('openai', 'sk-good')
  expect(list.map(m => m.id)).toEqual(['gpt-6.2-sol', 'gpt-6.3-astra', 'gpt-6-luna', 'gpt-6.4-sol'])
  expect(list[0]).toMatchObject({ recommended: true, inputPrice: 2, outputPrice: 10 })
  expect(list[3]).toEqual({ id: 'gpt-6.4-sol', name: 'GPT-6.4 Sol', blurb: 'New model from OpenAI.' })
  await expect(ai.listModels('openai', 'wrong')).rejects.toThrow(/OpenAI did not accept the API key/)
  expect(mergeOpenAiModels(['gpt-4o'])).toEqual([])
})

test('review, plan, build and revise a site', async () => {
  const review = await ai.review(job.ctx, job.capture)
  expect(review.business.name).toContain('Oak')
  expect(mock.requests[0].input[0].content.some((c: any) => c.type === 'input_image')).toBe(true)
  const plan = await ai.plan(job.ctx, job.capture, review)
  await fs.writeFile(path.join(job.dir, 'plan.json'), JSON.stringify(plan))
  const { summary } = await ai.build(job.ctx, job.capture, review, plan)
  expect(summary).toMatch(/three-page site/)
  expect(await fs.readdir(path.join(job.dir, 'site'))).toEqual(expect.arrayContaining(['index.html', 'services.html', 'contact.html', 'assets']))
  expect(job.logs).toContain('Writing index.html')
  // Screenshots reach the model as pictures inside tool results.
  expect(mock.requests.at(-1).input.some((i: any) => i.type === 'function_call_output' && Array.isArray(i.output) && i.output.some((c: any) => c.type === 'input_image'))).toBe(true)
  const { reply } = await ai.revise(job.ctx, [], 'Make the accent warmer please')
  expect(reply).toMatch(/warmed up the accent/)
  expect(job.usage[0]).toMatchObject({ inputTokens: 1200, cacheReadTokens: 5000, cacheWriteTokens: 800, outputTokens: 900 })
  expect(job.usage[0].costUsd).toBeCloseTo((1200 * 2 + 5000 * 0.1 + 800 * 2.5 + 900 * 10) / 1e6)
})

test('problems are explained and nothing is retried that cannot succeed', async () => {
  mock.override = () => ({ status: 429, code: 'insufficient_quota' })
  await expect(ai.review(job.ctx, job.capture)).rejects.toThrow(/run out of credit/)
  mock.override = () => ({ refusal: 'no' })
  await expect(ai.review(job.ctx, job.capture)).rejects.toThrow(/declined/)
  mock.override = () => ({ status: 404, code: 'model_not_found' })
  await expect(ai.review(job.ctx, job.capture)).rejects.toThrow(/not available to your OpenAI key/)
  job.ctx.project.engine = 'api'
  await expect(ai.review(job.ctx, job.capture)).rejects.toThrow(/Anthropic API key/)
}, 30_000)

test('an answer that was cut off is asked for again; a failed response is retried', async () => {
  mock.override = (_b, n) => n === 0 ? { incomplete: 'max_output_tokens' } : n === 1 ? { failed: 'server_error' } : undefined
  await ai.review(job.ctx, job.capture)
  expect(mock.requests).toHaveLength(3)
}, 15_000)

test('long prompts cost more', () => {
  expect(openAiUsage('gpt-6.2-sol', { input: 300_000, output: 1000, cacheRead: 0, cacheWrite: 0 }).costUsd).toBeCloseTo(0.3 * 4 + 0.015)
})

test('Codex messages become plain words', () => {
  expect(explain('unexpected status 401 Unauthorized: x, url: http://a')).toMatch(/not signed in to ChatGPT/)
  expect(explain("You've hit your usage limit.")).toMatch(/usage limit/)
  expect(explain("The 'x' model is not supported when using Codex with a ChatGPT account.")).toMatch(/model is not available/)
})
