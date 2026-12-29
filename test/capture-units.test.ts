import { describe, expect, it } from 'vitest'
import { detectPlatform, dropRepeatedLines, findContact, mergeColors, mergeFonts, pageProblem, socialOf } from '../src/main/capture/detect'
import { sanitizeSvg, sniff } from '../src/main/capture/files'
import { bestSrcset, cleanUrl, CrawlQueue, isBlogPost, isCrawlable, isPrivateHost, pageKey, parseRobots, parseSitemap, sameSite, slug, startCandidates, uniqueNames } from '../src/main/capture/urls'

describe('addresses', () => {
  it('treats variants of one page as the same', () => {
    const k = pageKey('https://www.shop.com/About/')
    for (const u of ['http://shop.com/about', 'https://shop.com/about/?utm_source=x#team', 'https://shop.com//about']) expect(pageKey(u)).toBe(k)
    expect(pageKey('https://shop.com/index.html')).toBe(pageKey('https://shop.com'))
    expect(pageKey('https://shop.com/index.php?page=services')).not.toBe(pageKey('https://shop.com/index.php?page=about'))
    expect(cleanUrl('https://a:b@shop.com/x?utm_source=1#y')).toBe('https://shop.com/x')
    expect(cleanUrl('javascript:alert(1)')).toBeUndefined()
  })
  it('knows which hosts belong to the site', () => {
    expect(sameSite('https://www.shop.co.uk/a', 'http://shop.co.uk')).toBe(true)
    expect(sameSite('https://blog.shop.co.uk', 'https://shop.co.uk')).toBe(true)
    expect(sameSite('https://webmail.shop.co.uk', 'https://shop.co.uk')).toBe(false)
    expect(sameSite('https://other.co.uk', 'https://shop.co.uk')).toBe(false)
    expect(sameSite('https://a.wixsite.com/x', 'https://b.wixsite.com/x')).toBe(false)
    expect(sameSite('http://127.0.0.1:1', 'http://127.0.0.1:2')).toBe(false)
  })
  it('skips addresses that are not pages', () => {
    for (const u of ['/wp-admin/', '/login', '/cart/', '/feed/', '/a.pdf', '/photo.JPG', '/?add-to-cart=4', '/blog/page/2/', '/cgi-bin/x.pl', '/tag/pipes']) expect(isCrawlable('https://s.com' + u), u).toBe(false)
    for (const u of ['/', '/services', '/tree-removal', '/about.html', '/index.php?page=x', '/printing']) expect(isCrawlable('https://s.com' + u), u).toBe(true)
    expect(isBlogPost('https://s.com/blog/how-to')).toBe(true)
    expect(isBlogPost('https://s.com/blog')).toBe(false)
  })
  it('tries https, http and www', () => {
    expect(startCandidates('https://shop.com/')).toEqual(['https://shop.com/', 'http://shop.com/', 'https://www.shop.com/', 'http://www.shop.com/'])
    expect(startCandidates('www.shop.com')[2]).toBe('https://shop.com/')
    expect(startCandidates('https://a.shop.com/')).toHaveLength(2)
    expect(startCandidates('http://127.0.0.1:80/x')).toEqual(['http://127.0.0.1/x'])
  })
  it('recognises private hosts', () => {
    for (const h of ['localhost', '127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.1', '169.254.169.254', '[::1]', 'nas.local', 'router']) expect(isPrivateHost(h), h).toBe(true)
    for (const h of ['example.com', '8.8.8.8', '172.32.0.1', '[2606:4700::1]']) expect(isPrivateHost(h), h).toBe(false)
  })
  it('names files safely', () => {
    expect(slug('../../Etc/Pässwd')).toBe('etc-passwd')
    expect(slug('CON')).toBe('con-file')
    expect(slug('%%%', 'image')).toBe('image')
    const n = uniqueNames(); expect([n('a', '.png'), n('a', '.png')]).toEqual(['a.png', 'a-2.png'])
  })
})

describe('crawl rules', () => {
  it('honours robots.txt for everyone', () => {
    const r = parseRobots('User-agent: BadBot\nDisallow: /\n\nUser-agent: *\nDisallow: /private\nAllow: /private/ok\nDisallow: /*.cgi$\nSitemap: https://s.com/map.xml')
    expect(r.allowed('https://s.com/')).toBe(true)
    expect(r.allowed('https://s.com/private/x')).toBe(false)
    expect(r.allowed('https://s.com/private/ok')).toBe(true)
    expect(r.allowed('https://s.com/a.cgi')).toBe(false)
    expect(r.sitemaps).toEqual(['https://s.com/map.xml'])
    expect(parseRobots('User-agent: *\nDisallow:').allowed('https://s.com/x')).toBe(true)
  })
  it('reads sitemaps', () => {
    expect(parseSitemap('<urlset><url><loc> https://s.com/a?x=1&amp;y=2 </loc><image:image><image:loc>https://s.com/i.jpg</image:loc></image:image></url><url><loc><![CDATA[https://s.com/b]]></loc></url></urlset>').urls).toEqual(['https://s.com/a?x=1&y=2', 'https://s.com/b'])
    expect(parseSitemap('<?xml?><sitemapindex><sitemap><loc>https://s.com/s1.xml</loc></sitemap></sitemapindex>').sitemaps).toEqual(['https://s.com/s1.xml'])
  })
  it('reads menu pages first and limits blog posts', () => {
    const q = new CrawlQueue('https://s.com', 6, 2, (u) => !u.includes('secret'))
    for (let i = 0; i < 9; i++) q.add(`https://s.com/blog/p${i}`, '', 'nav')
    q.add('https://s.com/deep/er/page', '', 'home'); q.add('https://s.com/footer', '', 'home'); q.add('https://s.com/services', 'Services', 'nav'); q.add('https://s.com/services/#x', '', 'nav')
    q.add('https://s.com/secret', '', 'nav'); q.add('https://else.com/', '', 'nav')
    expect(q.total).toBe(5)
    const got = []; for (let i = q.next(); i; i = q.next()) got.push(new URL(i.url).pathname)
    expect(got).toEqual(['/services', '/footer', '/deep/er/page', '/blog/p0', '/blog/p1'])
  })
  it('chooses srcset candidates, also with commas in addresses', () => {
    expect(bestSrcset('a.jpg 400w, b.jpg 1600w, c.jpg 6000w')).toBe('b.jpg')
    expect(bestSrcset('https://x/w_1,h_2/a.jpg 1x, https://x/w_2,h_4/a.jpg 2x')).toBe('https://x/w_2,h_4/a.jpg')
    expect(bestSrcset('only.jpg')).toBe('only.jpg')
    expect(bestSrcset('')).toBeUndefined()
  })
})

describe('files', () => {
  it('makes SVG files harmless', () => {
    const r = sanitizeSvg(`<?xml version="1.0"?><!DOCTYPE svg [<!ENTITY x "y">]><svg viewBox="0 0 10 20" onload="a()" xmlns:evil="x"><script>1</script><foreignObject><iframe src="x"/></foreignObject>
      <a href="javascript:1"><rect/></a><g onclick="b()"><path d="M0 0" fill="url(#g)" style="fill:url(https://e.com/x)"/><use href="https://e.com/a.svg#x"/><use xlink:href="#ok"/></g><animate attributeName="href"/><style>@import "x"; a{}</style><image href="data:image/svg+xml,x"/></svg>`)!
    expect(r).toMatchObject({ width: 10, height: 20 })
    expect(r.svg).not.toMatch(/script|onload|onclick|foreignObject|iframe|javascript|e\.com|evil|animate|@import|ENTITY|svg\+xml/)
    expect(r.svg).toContain('url(#g)'); expect(r.svg).toContain('xlink:href="#ok"')
    expect(sanitizeSvg('<html><svg/></html>')).toBeUndefined()
    expect(sanitizeSvg('<svg><script>1</script></svg>')).toBeUndefined()
  })
  it('identifies files by content', () => {
    expect(sniff(Buffer.from('<html><body><svg></svg>'))).toBeUndefined()
    expect(sniff(Buffer.from('GIF89a\x02\x00\x03\x00', 'latin1'))).toEqual({ ext: '.gif', width: 2, height: 3 })
    expect(sniff(Buffer.from('%PDF-1.4'))).toEqual({ ext: '.pdf' })
    expect(sniff(Buffer.alloc(0))).toBeUndefined()
  })
})

describe('detection', () => {
  const page = (text: string, hrefs: string[] = [], jsonLd: unknown[] = []) => ({ text, jsonLd, links: hrefs.map((href) => ({ href, text: '', internal: false })) })
  it('finds contact details once each', () => {
    const c = findContact([page('Call (937) 555-0142 or Fax: 937-555-0143\nSuite info@shop.org logo@2x.png\n1418 Wayne Avenue\nDayton, OH 45410\nSince 1974-2009, order 12345-67890',
      ['tel:+19375550142', 'mailto:Info@shop.org?subject=x', 'https://facebook.com/shop', 'https://www.facebook.com/shop/', 'https://www.facebook.com/sharer.php?u=x'],
      [{ '@graph': [{ telephone: '+1-937-555-0142', address: { streetAddress: '1418 Wayne Avenue', addressLocality: 'Dayton', addressRegion: 'OH', postalCode: '45410' } }] }])])
    expect(c.phones).toEqual(['(937) 555-0142'])
    expect(c.emails.map((e) => e.toLowerCase())).toEqual(['info@shop.org'])
    expect(c.addresses).toEqual(['1418 Wayne Avenue, Dayton, OH 45410'])
    expect(c.socials).toHaveLength(1)
  })
  it('finds UK details and opening hours', () => {
    const c = findContact([page('Tel: 020 7946 0958\n12 High Street, Camden, London NW1 7JE\n\nMonday - Friday | 9am - 5pm\nSaturday | Closed\nWe open on time')])
    expect(c.phones).toEqual(['020 7946 0958'])
    expect(c.addresses[0]).toContain('NW1 7JE')
    expect(c.hours).toBe('Monday - Friday 9am - 5pm\nSaturday Closed')
  })
  it('knows music services', () => { expect(socialOf('https://open.spotify.com/artist/abc')?.platform).toBe('Spotify'); expect(socialOf('https://music.apple.com/us/artist/x/1')?.platform).toBe('Apple Music') })
  it('ignores share links', () => { expect(socialOf('https://twitter.com/intent/tweet?x')).toBeUndefined(); expect(socialOf('https://x.com/shop')?.platform).toBe('X'); expect(socialOf('https://netflix.com/a')).toBeUndefined() })
  it('names platforms', () => {
    expect(detectPlatform('https://s.com/wp-content/plugins/elementor/a.js')).toBe('WordPress (Elementor)')
    expect(detectPlatform('https://static.wixstatic.com/x')).toBe('Wix')
    expect(detectPlatform('plain')).toBeUndefined()
  })
  it('recognises pages that are not the website', () => {
    const p = { status: 200, title: 'Shop', text: 'Hello and welcome to our small shop in the town centre.', images: 3 }
    expect(pageProblem(p)).toBeUndefined()
    expect(pageProblem({ ...p, status: 403, title: 'Just a moment...' })).toBe('wall')
    expect(pageProblem({ ...p, text: '', images: 0 })).toBe('empty')
    expect(pageProblem({ ...p, status: 404 })).toBe('error')
    expect(pageProblem({ ...p, text: 'This domain is for sale' })).toBe('parked')
  })
  it('merges colours and fonts', () => {
    const c = mergeColors([[{ hex: '#ffffff', weight: 90 }, { hex: '#fefefe', weight: 5 }, { hex: '#cc2020', weight: 5 }]])
    expect(c).toEqual([{ hex: '#ffffff', weight: 0.95 }, { hex: '#cc2020', weight: 0.05 }])
    expect(mergeFonts([[{ name: 'FontAwesome', weight: 9 }, { name: 'sans-serif', weight: 9 }, { name: 'Lato', weight: 1 }]])).toEqual(['Lato'])
  })
  it('keeps menus and footers once', () => {
    expect(dropRepeatedLines(['Menu\nHome text\nFooter', 'Menu\nAbout\nFooter', 'Menu\nServices\nFooter'])).toEqual(['Menu\nHome text\nFooter', 'About', 'Services'])
  })
})
