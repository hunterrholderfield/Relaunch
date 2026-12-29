import { mkdir, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { load } from 'cheerio'
import { describe, expect, it } from 'vitest'
import { makePublisher } from '../src/main/publish/index'
import { hostedProposal } from '../src/main/publish/proposal'
import { capture, deps, page, plan, project, projectDir, review, settings } from './publish-helpers'

const shot = { screenshotDesktop: 'capture/screens/home.jpg', screenshotMobile: 'capture/screens/home-m.jpg' }
const input = async (over: object = {}) => {
  const dir = await projectDir({ 'capture/screens/home.jpg': 'JPEG', 'capture/screens/home-m.jpg': 'JPEGM' })
  return { project: project(), dir, capture: capture([page('/', shot)]), review, plan, agency: settings.agency, site: new Map([['index.html', Buffer.from('<h1>New</h1>')]]), ...over }
}

describe('proposal page', () => {
  it('shows both versions, findings with fixes, pages and contact details', async () => {
    const files = await hostedProposal(await input())
    expect([...files.keys()].sort()).toEqual(['_proposal/before-desktop.jpg', '_proposal/before-mobile.jpg', 'proposal/index.html'])
    const $ = load(files.get('proposal/index.html')!.toString())
    expect($('h1').text()).toBe('A new website for Acme Plumbing & Heating')
    expect($('.before img').attr('src')).toBe('/_proposal/before-desktop.jpg')
    expect($('.stage iframe').attr('src')).toBe('/')
    expect($('.fixes article').first().text()).toContain('A call button stays visible')
    expect($('.scores dt')).toHaveLength(8)
    expect($('.pages a').eq(1).attr('href')).toBe('/services')
    expect($('footer').text()).toContain('hello@north.example')
    expect($('footer').text()).toContain('not the official website')
    expect($('meta[name=robots]').attr('content')).toContain('noindex')
  })
  it('escapes everything that came from the website or the model', async () => {
    const bad = '"><script>alert(1)</script>'
    const html = (await hostedProposal(await input({
      review: { ...review, business: { ...review.business, name: bad }, keep: [bad], findings: [{ title: bad, detail: bad, impact: 'high', fix: bad }] },
      plan: { ...plan, headline: bad, openQuestions: [bad], design: { ...plan.design, colors: [{ name: '', hex: 'red;}</style>', role: 'primary' }] }, pages: [{ ...plan.pages[0]!, title: bad, file: 'javascript:alert(1)' }] },
      agency: { name: bad, email: bad, phone: bad, website: 'javascript:alert(1)' },
    }))).get('proposal/index.html')!.toString()
    const $ = load(html)
    expect($('script')).toHaveLength(1)
    expect($('style')).toHaveLength(1)
    expect($('a').get().every(a => /^(\/|https?:|mailto:|tel:)/.test($(a).attr('href')!))).toBe(true)
  })
  it('never reads images outside the project', async () => {
    const i = await input({ capture: capture([page('/', { screenshotDesktop: '../../../etc/hosts.jpg', screenshotMobile: 'capture/link.jpg' })]) })
    await writeFile(join(i.dir, '..', 'outside.jpg'), 'x')
    await symlink(join(i.dir, '..', 'outside.jpg'), join(i.dir, 'capture/link.jpg')).catch(() => {})
    expect([...(await hostedProposal(i)).keys()]).toEqual(['proposal/index.html'])
  })
  it('still works when nothing but the site exists', async () => {
    const $ = load((await hostedProposal(await input({ capture: undefined, review: undefined, plan: undefined, agency: { name: '', email: '', phone: '', website: '' } }))).get('proposal/index.html')!.toString())
    expect($('h1').text()).toBe('A new website for Acme')
    expect($.html()).not.toMatch(/undefined|NaN/)
  })
  it('exports one file with images, styles and the new page inside', async () => {
    const dir = await projectDir({ 'capture/screens/home.jpg': 'JPEG', 'capture.json': JSON.stringify(capture([page('/', shot)])) })
    await mkdir(join(dir, 'site/js'), { recursive: true })
    const $ = load(await makePublisher(deps(fetch)).proposalHtml({ project: project(), dir }))
    expect($('.before img').attr('src')).toBe(`data:image/jpeg;base64,${Buffer.from('JPEG').toString('base64')}`)
    const frame = $('.stage iframe')
    expect(frame.attr('sandbox')).toBe('allow-scripts')
    const inner = load(frame.attr('srcdoc')!)
    expect(inner('style').text()).toContain('url("data:image/png;base64,Qg==")')
    expect(inner('img').attr('src')).toBe('data:image/png;base64,QQ==')
    expect($('a').get().some(a => $(a).attr('href')!.startsWith('/'))).toBe(false)
  })
})
