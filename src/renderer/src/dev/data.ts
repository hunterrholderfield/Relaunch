// Sample content for the in-memory Api. The business is invented.
import type { Capture, CapturedPage, GoLive, ModelInfo, Plan, Review } from '../../../shared/types'

export const models: ModelInfo[] = [
  { id: 'claude-opus-5-6', name: 'Claude Opus 5.6', blurb: 'Strong design sense and careful copy. The best fit for most websites.', inputPrice: 5, outputPrice: 25, recommended: true },
  { id: 'claude-fable-5-2', name: 'Claude Fable 5.2', blurb: 'The most capable model. For large or unusual websites.', inputPrice: 10, outputPrice: 50 },
  { id: 'claude-sonnet-5-6', name: 'Claude Sonnet 5.6', blurb: 'Faster and cheaper, with good results on small websites.', inputPrice: 3, outputPrice: 15 },
  { id: 'claude-haiku-5-5', name: 'Claude Haiku 5.5', blurb: 'The quickest and cheapest. Good for trying things out.', inputPrice: 1, outputPrice: 5 }
]
const page = (path: string, title: string, headings: string[], status = 200): CapturedPage => ({
  url: `https://www.tidewellvets.example${path}`, path, title, description: '', status, headings: headings.map(text => ({ level: 2, text })), text: '', links: [], images: [], forms: [], embeds: [], jsonLd: [],
  screenshotDesktop: 'capture/screens/old.svg', screenshotFull: 'capture/screens/old.svg', screenshotMobile: 'capture/screens/old-phone.svg'
})
export const capture: Capture = {
  url: 'https://www.tidewellvets.example/', capturedAt: '2026-12-28T09:12:00Z', title: 'Tidewell Veterinary Clinic - Home',
  pages: [page('/', 'Tidewell Veterinary Clinic', ['Welcome to our website']), page('/services.php', 'Our Services', ['Services']), page('/about-us.php', 'About Us', ['Meet the team']), page('/prices.php', 'Price List 2021', ['Prices']), page('/new-clients.php', 'New Client Form (PDF)', ['Register']), page('/contact.php', 'Contact Us', ['Find us']), page('/news-old.php', 'News', [], 500)],
  assets: [], brand: { colors: [{ hex: '#1b5e8c', weight: 46 }, { hex: '#f7f3d0', weight: 28 }, { hex: '#7fb03a', weight: 14 }, { hex: '#cc0000', weight: 7 }, { hex: '#333333', weight: 5 }], fonts: ['Verdana', 'Trebuchet MS'], logo: 'capture/assets/logo.svg' },
  contact: { emails: ['reception@tidewellvets.example'], phones: ['01632 960 144', '01632 960 199 (out of hours)'], addresses: ['14 Quay Road, Tidewell TD4 2QH'], socials: [{ platform: 'Facebook', url: 'https://facebook.example/tidewellvets' }], hours: 'Mon to Fri 8:30 to 18:30, Sat 9:00 to 13:00' },
  platform: 'WordPress', metrics: { homeLoadMs: 6840, homeBytes: 5_300_000, homeRequests: 94, https: true, mobileFriendly: false, brokenLinks: ['/puppy-club.php', '/files/register-2019.pdf'] },
  warnings: ['The news page returned an error, so its text was not saved.']
}
export const review: Review = {
  summary: 'A well-liked clinic with a website that hides its best points. The phone number is small, prices are four years old, and on a phone the page has to be pinched and dragged. The reviews and the team are strong and deserve the front seat.',
  business: { name: 'Tidewell Veterinary Clinic', industry: 'Veterinary clinic', location: 'Tidewell', audience: 'Pet owners within about ten miles, often worried and on a phone', offer: 'Small animal care with same-day appointments and an out-of-hours line', goal: 'Get people to call or book, and make urgent help easy to find' },
  scores: { design: { score: 31, note: 'Five typefaces and no clear order on the page.' }, content: { score: 52, note: 'Useful facts, but buried in long paragraphs.' }, mobile: { score: 18, note: 'Fixed width. Text is unreadable without zooming.' }, speed: { score: 27, note: '6.8 seconds to load, mostly large photos.' }, seo: { score: 44, note: 'Every page has the same description.' }, accessibility: { score: 35, note: 'Red on blue text and pictures without descriptions.' }, conversion: { score: 24, note: 'Booking is a PDF to print and post.' }, trust: { score: 71, note: 'Great reviews and a named team.' } },
  findings: [
    { title: 'Urgent help is three clicks away', detail: 'The out-of-hours number only appears at the bottom of the contact page.', impact: 'high', page: '/contact.php', fix: 'Put the urgent number in a bar at the top of every page, as a link that starts a call.' },
    { title: 'New clients must print a PDF', detail: 'Registration asks people to print, fill in and post a form from 2019. The link is also broken.', impact: 'high', page: '/new-clients.php', fix: 'Replace it with a short form that asks for the owner, the pet and a good time to call.' },
    { title: 'Prices are out of date', detail: 'The page is titled Price List 2021, which makes people doubt everything on it.', impact: 'medium', page: '/prices.php', fix: 'Show starting prices for the five most common visits and date the page.' },
    { title: 'Photos are far too large', detail: 'Three photos on the home page make up 4.6 MB of the 5.3 MB total.', impact: 'medium', page: '/', fix: 'Resize and compress them. The page drops under 600 KB.' },
    { title: 'The same page title everywhere', detail: 'Search results show the same line for all seven pages.', impact: 'low', fix: 'Write a title and description for each page that names the service and the town.' }
  ],
  keep: ['The team photos and first-name introductions', 'The line "We treat them like our own", which customers repeat in reviews', 'The navy blue, which is also on the shop sign'],
  facts: ['01632 960 144', '01632 960 199 out of hours', '14 Quay Road, Tidewell TD4 2QH', 'Consultation from £42', 'Open Saturday 9:00 to 13:00']
}
export const plan: Plan = {
  headline: 'The vet you can reach in one tap',
  strategy: 'Most visitors arrive worried and on a phone. Every page answers three things first: can you see my pet today, what will it cost, and how do I reach you now. The team and the reviews then do the convincing.',
  design: {
    direction: 'Calm harbour tones with plenty of room. Clear, large type. Nothing that looks like a hospital form.',
    colors: [{ name: 'Sea mist', hex: '#f3f6f4', role: 'background' }, { name: 'Sailcloth', hex: '#dfe8e4', role: 'surface' }, { name: 'Harbour navy', hex: '#15324a', role: 'text' }, { name: 'Slate', hex: '#61788a', role: 'muted' }, { name: 'Tidewell blue', hex: '#1b5e8c', role: 'primary' }, { name: 'Buoy', hex: '#e8743b', role: 'accent' }],
    fonts: { heading: 'Gabarito', body: 'Karla', rationale: 'Gabarito is round and friendly without being childish. Karla stays readable at small sizes on a phone.' },
    signature: 'A tide line that rises along the edge of the page as you scroll, from the quay up to the clinic door.',
    imagery: 'Real photos of the team at work. Close, natural light, animals at eye level.'
  },
  pages: [
    { file: 'index.html', title: 'Home', purpose: 'Reassure, then get the call or booking', replaces: ['/'], sections: [
      { name: 'We can see them today', layout: 'hero', content: 'Same-day appointments for cats, dogs and small pets on Quay Road. Call 01632 960 144 or book a time online.' },
      { name: 'Open now, and who to call after', layout: 'stats', content: 'Mon to Fri 8:30 to 18:30\nSat 9:00 to 13:00\nOut of hours 01632 960 199' },
      { name: 'What people come to us for', layout: 'grid', content: 'Check-ups and vaccines. Teeth. Lumps, limps and mystery moods. Each links to a plain page with a starting price.' },
      { name: 'We treat them like our own', layout: 'quote', content: '"They rang the next morning just to ask how Biscuit slept." From a Google review by a client of six years.' },
      { name: 'Meet Priya, Tom and Hannah', layout: 'split', content: 'Two vets and a head nurse, with 41 years between them. You see the same faces each visit.' },
      { name: 'Book a visit', layout: 'cta', content: 'Tell us about your pet and we will call you back within the hour.' },
      { name: 'Find us', layout: 'footer', content: '14 Quay Road, Tidewell TD4 2QH. Free parking behind the clinic.' }] },
    { file: 'services.html', title: 'Services and prices', purpose: 'Answer "do you do this and what does it cost"', replaces: ['/services.php', '/prices.php'], sections: [
      { name: 'Services and prices', layout: 'text', content: 'What we do, in plain words, with starting prices. Reviewed January 2027.' },
      { name: 'Common visits', layout: 'list', content: 'Consultation from £42\nVaccines from £55\nNeutering from £120\nDental clean from £210' },
      { name: 'What happens on the day', layout: 'steps', content: 'Drop off from 8:30. We call after surgery. Collect the same afternoon.' },
      { name: 'Questions we get a lot', layout: 'faq', content: 'Do you take insurance? Can I stay with my pet? What if it is an emergency?' },
      { name: 'Find us', layout: 'footer', content: 'Same as home.' }] },
    { file: 'team.html', title: 'Team', purpose: 'Let people meet the vets before they visit', replaces: ['/about-us.php'], sections: [
      { name: 'The people in the green scrubs', layout: 'hero', content: 'Three familiar faces, and a clinic cat called Admiral.' },
      { name: 'Everyone at Tidewell', layout: 'gallery', content: 'Existing team photos, cropped the same way.' }, { name: 'Find us', layout: 'footer', content: 'Same as home.' }] },
    { file: 'contact.html', title: 'Book and find us', purpose: 'One short form, one map, two numbers', replaces: ['/contact.php', '/new-clients.php'], sections: [
      { name: 'Book a visit', layout: 'form', content: 'Your name, phone number, pet, and a good time to call.' }, { name: 'On the quay, by the blue crane', layout: 'map', content: '14 Quay Road, Tidewell TD4 2QH.' }, { name: 'Find us', layout: 'footer', content: 'Same as home.' }] }
  ],
  improvements: [{ from: 'A PDF to print and post', to: 'A form that takes under a minute' }, { from: 'Out-of-hours number hidden on one page', to: 'One tap away at the top of every page' }, { from: '6.8 seconds to load', to: 'Under one second on the same connection' }],
  openQuestions: ['Are the starting prices still right for 2027?', 'May we use the Google review by name?']
}
export const golive: GoLive = {
  domain: 'tidewellvets.example', host: 'vercel', dnsProvider: { name: 'GoDaddy', url: 'https://dcc.godaddy.com/', nameservers: ['ns41.domaincontrol.com', 'ns42.domaincontrol.com'] },
  current: [{ type: 'A', name: '@', value: '192.0.2.44', ttl: 3600 }, { type: 'AAAA', name: '@', value: '2001:db8:85a3::8a2e:370:7334', ttl: 3600 }, { type: 'CNAME', name: 'www', value: 'tidewellvets.example', ttl: 3600 }, { type: 'MX', name: '@', value: 'tidewellvets-example.mail.protection.outlook.com', priority: 0 }, { type: 'TXT', name: '@', value: 'v=spf1 include:spf.protection.outlook.com -all' }],
  changes: [
    { action: 'replace', record: { type: 'A', name: '@', value: '203.0.113.21', ttl: 600 }, previous: { type: 'A', name: '@', value: '192.0.2.44' }, why: 'Sends the main address to the new website.', done: true },
    { action: 'replace', record: { type: 'CNAME', name: 'www', value: 'cname.host.example', ttl: 600 }, previous: { type: 'CNAME', name: 'www', value: 'tidewellvets.example' }, why: 'Sends the www address to the new website.' },
    { action: 'remove', record: { type: 'AAAA', name: '@', value: '2001:db8:85a3::8a2e:370:7334' }, why: 'Still points some visitors at the old server.' },
    { action: 'add', record: { type: 'TXT', name: '_vercel', value: 'vc-domain-verify=tidewellvets.example,8f1c09d27ab34e55' }, why: 'Proves to the host that the owner agreed.' },
    { action: 'keep', record: { type: 'MX', name: '@', value: 'tidewellvets-example.mail.protection.outlook.com', priority: 0 }, why: 'Delivers the clinic\'s email.' },
    { action: 'keep', record: { type: 'TXT', name: '@', value: 'v=spf1 include:spf.protection.outlook.com -all' }, why: 'Stops the clinic\'s email being marked as spam.' }],
  warnings: ['Email for this domain runs on Microsoft 365. Do not touch the MX record.'], status: 'partial', checkedAt: new Date().toISOString()
}
