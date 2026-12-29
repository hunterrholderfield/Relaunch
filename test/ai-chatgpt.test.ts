import { promises as fs } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { createAi } from '../src/main/ai'
import { ChatGptAccount } from '../src/main/ai/chatgpt'
import { fakeBrowser, makeJob } from './helpers/ai-fixtures'
import { mockChatGptAuth } from './helpers/mock-chatgpt-auth'
import { startMockOpenAi, type MockOpenAi } from './helpers/mock-openai'

let job: Awaited<ReturnType<typeof makeJob>>, api: MockOpenAi, auth: ReturnType<typeof mockChatGptAuth>, stored: string | undefined, account: ChatGptAccount, file: string
const never = new AbortController().signal
const make = () => new ChatGptAccount({ file, readTokens: () => stored, writeTokens: async t => { stored = t }, openBrowser: u => auth.browser(u), apiBase: api.url })
beforeEach(async () => {
  auth = mockChatGptAuth(); vi.stubGlobal('fetch', auth.fetch)
  api = await startMockOpenAi(true)
  job = await makeJob({ engine: 'chatgpt', model: 'gpt-6.2-sol' })
  file = path.join(job.dir, 'chatgpt.json'); stored = undefined; account = make()
})
afterEach(async () => { vi.unstubAllGlobals(); expect(api.violations).toEqual([]); await api.close(); await job.clean() })

test('signs in the way OpenAI describes, and keeps tokens out of the plain file', async () => {
  await account.signIn(never)
  const q = auth.authorize[0]
  expect(Object.fromEntries(q)).toMatchObject({ client_id: 'dynamic_agent_client', agent_name_hint: 'Relaunch', response_type: 'code', resource: 'https://api.openai.com/v1', code_challenge_method: 'S256' })
  expect(q.get('scope')).toBe('openid profile email offline_access resource.invoke chatgpt.tokens.use.direct')
  expect(q.get('redirect_uri')).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/auth\/callback$/)
  expect(q.get('ext_agent_host_id')).toMatch(/^urn:uuid:[0-9a-f-]{36}$/)
  expect(account.status()).toEqual({ signedIn: true, email: 'sam@example.com' })
  expect(await account.accessToken()).toMatch(/^plan-/)
  await vi.waitFor(() => expect(auth.pages[0]).toMatch(/^200 .*You are signed in/s))
  const plain = await fs.readFile(file, 'utf8')
  expect(JSON.parse(plain)).toEqual({ hostId: q.get('ext_agent_host_id'), clientId: auth.tokenCalls[0].get('client_id') })

  // Signing out tells OpenAI, and signing in again uses the same registration, also after a restart.
  expect(await account.signOut()).toBe(true)
  expect(auth.revoked).toHaveLength(1)
  expect([stored, account.status()]).toEqual([undefined, { signedIn: false }])
  account = make()
  await account.signIn(never)
  expect(auth.authorize[1].get('client_id')).toBe(JSON.parse(plain).clientId)
  expect(auth.authorize[1].has('agent_name_hint')).toBe(false)
  expect(auth.authorize[1].get('ext_agent_host_id')).toBe(q.get('ext_agent_host_id'))
  // Another account is a new registration, and the first one's session is ended.
  await account.signIn(never, true)
  expect(auth.authorize[2].get('client_id')).toBe('dynamic_agent_client')
  await vi.waitFor(() => expect(auth.revoked).toHaveLength(2))
})

test.each([['deny', /did not allow/], ['forged', /could not be verified/], ['wrong-nonce', /could not be verified/], ['no-plan', /permission to use its plan/], ['down', /problem on its side/]] as const)('%s: nothing is connected', async (mode, message) => {
  auth.mode = mode
  await expect(account.signIn(never)).rejects.toThrow(message)
  expect(stored).toBeUndefined()
  if (mode === 'deny') expect(auth.tokenCalls).toHaveLength(0)
})

test('an answer that is not ours is ignored, and waiting can be cancelled', async () => {
  auth.mode = 'wrong-state'
  const stop = new AbortController(), run = account.signIn(stop.signal)
  await vi.waitFor(() => expect(auth.pages[0]).toMatch(/^404/))
  stop.abort()
  await expect(run).rejects.toThrow('Sign-in cancelled.')
  expect(auth.tokenCalls).toHaveLength(0)
})

test('renews once for many requests, and says when the sign-in has ended', async () => {
  auth.expiresIn = 60
  await account.signIn(never)
  auth.expiresIn = 3600
  const all = await Promise.all([account.accessToken(), account.accessToken(), account.accessToken()])
  expect(new Set(all).size).toBe(1)
  expect(auth.tokenCalls.filter(q => q.get('grant_type') === 'refresh_token')).toHaveLength(1)
  expect(JSON.parse(stored!).refresh).toBe(all[0].replace('plan', 'refresh'))

  stored = JSON.stringify({ ...JSON.parse(stored!), expiresAt: Date.now() - 1000 })
  auth.mode = 'down'
  await expect(account.accessToken()).rejects.toThrow(/could not renew/)
  expect(account.status().signedIn).toBe(true)
  auth.mode = 'ended'
  await expect(account.accessToken()).rejects.toThrow(/sign-in has ended/)
  expect(account.status().signedIn).toBe(false)
})

test('a project runs on the plan', async () => {
  const ai = createAi({ getApiKey: async () => undefined, chatgpt: account, browser: fakeBrowser().browser, previewUrl: async () => 'http://127.0.0.1:1/' })
  await expect(ai.review(job.ctx, job.capture)).rejects.toThrow(/not signed in to ChatGPT/)
  await account.signIn(never)
  const models = await ai.listModels('chatgpt')
  expect(models.map(m => m.id)).toEqual(['gpt-6.2-sol', 'gpt-6.3-astra'])
  expect(models[0]).not.toHaveProperty('inputPrice') // a plan is not billed per token
  const review = await ai.review(job.ctx, job.capture), plan = await ai.plan(job.ctx, job.capture, review)
  const { summary } = await ai.build(job.ctx, job.capture, review, plan)
  expect(summary).toMatch(/three-page site/)

  // A sign-in that ends halfway is explained, not retried.
  stored = JSON.stringify({ ...JSON.parse(stored!), expiresAt: 0 }); auth.mode = 'ended'
  const calls = auth.tokenCalls.length
  await expect(ai.review(job.ctx, job.capture)).rejects.toThrow(/sign-in has ended/)
  expect(auth.tokenCalls).toHaveLength(calls + 1)
  auth.mode = ''
  await account.signIn(never)
  const sent = api.requests.length
  api.override = () => ({ status: 429, code: 'subscription_sharing_usage_limit_exceeded' })
  await expect(ai.review(job.ctx, job.capture)).rejects.toThrow(/limit of your ChatGPT plan/)
  api.override = () => ({ failed: 'subscription_sharing_usage_limit_exceeded' })
  await expect(ai.review(job.ctx, job.capture)).rejects.toThrow(/limit of your ChatGPT plan/)
  expect(api.requests).toHaveLength(sent + 2)
  api.override = () => ({ status: 403, code: 'subscription_sharing_user_not_eligible' })
  await expect(ai.review(job.ctx, job.capture)).rejects.toThrow(/cannot be used with other apps/)
}, 30_000)
