/** Scripts evaluated inside captured pages. Kept as strings so bundling cannot change them. */

/** Browsers report an untrusted certificate as a console error with this prefix. */
export const CERT_PREFIX = 'certificate-error: '

/** Hides cookie banners (never accepts them) and un-freezes scrolling. */
const HIDE_BANNERS = String.raw`
  const hide = (el) => el.style.setProperty('display', 'none', 'important');
  const known = '#onetrust-consent-sdk,#onetrust-banner-sdk,#CybotCookiebotDialog,#CybotCookiebotDialogBodyUnderlay,#cookie-law-info-bar,#cookie-notice,#cookiescript_injected,#cookie-banner,#cookie-consent,#cookieConsent,#cookiebanner,#gdpr-cookie-message,#usercentrics-root,#usercentrics-cmp-ui,#qc-cmp2-container,#sp_message_container,#truste-consent-track,#didomi-host,#iubenda-cs-banner,#termly-code-snippet-support,#cmplz-cookiebanner-container,.cc-window,.cc-banner,.cookie-banner,.cookie-notice,.cookie-consent,.cookie-bar,.cky-consent-container,.cky-overlay,.cmplz-cookiebanner,.moove_gdpr_cookie_info_bar,.osano-cm-window,.qc-cmp-ui-container,.fc-consent-root,.sqs-cookie-banner-v2,.consent-banner,.gdpr-banner,[id^="sp_message_container"],[data-testid="cookie-banner"],[aria-label="cookieconsent"]';
  let hidden = 0;
  try { document.querySelectorAll(known).forEach((el) => { hide(el); hidden++; }); } catch (e) {}
  const all = document.body ? document.body.querySelectorAll('div,section,aside,form,dialog') : [];
  for (let i = 0; i < all.length && i < 6000; i++) {
    const el = all[i], cs = getComputedStyle(el);
    if ((cs.position !== 'fixed' && cs.position !== 'sticky' && el.tagName !== 'DIALOG') || cs.display === 'none') continue;
    const t = (el.textContent || '').slice(0, 3000);
    if (t.length < 2500 && /cookie|gdpr|\bconsent\b/i.test(t) && /accept|agree|allow|got it|\bok\b|reject|decline|manage|preferences|settings/i.test(t) && !el.querySelector('nav,h1')) { hide(el); hidden++; }
  }
  if (hidden) for (const el of [document.documentElement, document.body]) if (el && getComputedStyle(el).overflowY === 'hidden') el.style.setProperty('overflow', 'visible', 'important');
`

/** Hides banners, scrolls through the page so lazy content loads, then returns to the top. */
export const PREPARE_SCRIPT = String.raw`(async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const run = () => { ${HIDE_BANNERS} };
  run();
  document.querySelectorAll('img[loading=lazy]').forEach((i) => { i.loading = 'eager'; });
  document.documentElement.style.setProperty('scroll-behavior', 'auto', 'important');
  const step = Math.max(300, innerHeight * 0.8), end = Date.now() + 5000;
  for (let y = 0; y < Math.min(12000, document.documentElement.scrollHeight) && Date.now() < end; y += step) { scrollTo(0, y); await wait(70); }
  scrollTo(0, 0);
  await Promise.race([Promise.all([document.fonts ? document.fonts.ready : 0, ...[...document.images].slice(0, 200).map((i) => i.complete ? 0 : new Promise((r) => { i.onload = i.onerror = r; }))]), wait(3000)]);
  run();
  document.querySelectorAll('video,audio').forEach((m) => { try { m.pause(); } catch (e) {} });
  await wait(120);
  return true;
})()`

export const PAGE_HEIGHT_SCRIPT = 'Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0, innerHeight)'
export const MOBILE_CHECK_SCRIPT = String.raw`(() => {
  const v = document.querySelector('meta[name=viewport i]');
  return { viewport: !!v && /width\s*=\s*device-width/i.test(v.content || ''), overflow: document.documentElement.scrollWidth > innerWidth + 8, width: innerWidth };
})()`

/** What EXTRACT_SCRIPT returns. The page can lie, so index.ts normalises every field. */
export interface RawPage {
  title: string; description: string; lang: string
  headings: { level: number; text: string }[]
  text: string
  links: { href: string; text: string; nav: boolean }[]
  images: { src: string; srcset: string[]; alt: string; width: number; height: number; background: boolean }[]
  forms: { action: string; method: string; fields: { name: string; type: string; label: string; required: boolean }[] }[]
  embeds: string[]; frames: string[]; jsonLd: string[]
  colors: { hex: string; weight: number }[]; fonts: { name: string; weight: number }[]
  logo: { src: string; srcset: string[]; svg: string; alt: string } | null
  icons: { href: string; size: number }[]
  ogImage: string
  addresses: string[]
  signals: string
}

export const EXTRACT_SCRIPT = String.raw`(() => {
  const clean = (s) => String(s || '').replace(/[\u200b\u200e\u200f\u00ad\ufeff]/g, '').replace(/\s+/g, ' ').trim();
  /** Text of an element, with a space where a line break separates two words. */
  const lineText = (el) => { const c = el.cloneNode(true); for (const b of c.querySelectorAll('br')) b.replaceWith(' '); return clean(c.textContent); };
  const abs = (h) => { try { return new URL(h, document.baseURI).href; } catch (e) { return ''; } };
  const attr = (el, n) => (el && el.getAttribute && el.getAttribute(n)) || '';
  const cls = (el) => (attr(el, 'class') + ' ' + attr(el, 'id'));
  const meta = (n) => { const m = document.querySelector('meta[name="' + n + '" i],meta[property="' + n + '" i]'); return m ? clean(attr(m, 'content')) : ''; };
  const body = document.body || document.documentElement;
  const PANEL = /accordion|faq|tab-?(?:pane|content|panel)|collaps|toggle|answer/i;
  const styles = new WeakMap();
  const css = (el) => { let s = styles.get(el); if (!s) { s = getComputedStyle(el); styles.set(el, s); } return s; };
  // Closed accordions and tabs hold real content, so they count as visible
  const shown = (el) => {
    const s = css(el);
    if (s.display !== 'none' && s.visibility !== 'hidden') return true;
    return (PANEL.test(cls(el)) || !!el.closest('details') || attr(el, 'role') === 'tabpanel') && !el.closest('nav,header,[role=dialog]');
  };

  // ── text as light markdown ──
  const SKIP = /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|SVG|IFRAME|OBJECT|CANVAS|SELECT|OPTION|TEXTAREA|HEAD|VIDEO|AUDIO|FRAMESET)$/i;
  let out = '', budget = 60000;
  const nl = (n) => { out = out.replace(/[ \t]+$/, ''); const have = /\n*$/.exec(out)[0].length; if (out) out += '\n'.repeat(Math.max(0, n - have)); };
  const hasBlock = (el) => !!el.querySelector('p,div,table,ul,ol,h1,h2,h3,h4,h5,h6,form,blockquote');
  const walk = (node) => {
    if (out.length > budget) return;
    for (const c of node.childNodes) {
      if (c.nodeType === 3) {
        let t = c.nodeValue.replace(/[\u200b\u00ad\ufeff]/g, '').replace(/\s+/g, ' ');
        if (!out || /\s$/.test(out)) t = t.replace(/^ /, '');
        out += t; continue;
      }
      if (c.nodeType !== 1 || SKIP.test(c.tagName)) continue;
      if (c.tagName === 'BR') { nl(1); continue; }
      if (!shown(c)) continue;
      const tag = c.tagName, h = /^H([1-6])$/.exec(tag);
      if (h) { const t = lineText(c); if (t) { nl(2); out += '#'.repeat(+h[1]) + ' ' + t; nl(2); } continue; }
      if (tag === 'LI') { nl(1); out += '- '; const at = out.length; walk(c); if (!out.slice(at).trim()) out = out.slice(0, at - 2); nl(1); continue; }
      if (tag === 'HR') { nl(2); continue; }
      if (tag === 'TR') {
        const cells = [...c.children].filter((x) => /^T[DH]$/.test(x.tagName) && shown(x));
        if (cells.length > 1 && !cells.some(hasBlock) && cells.every((x) => x.textContent.length < 200)) {
          const row = cells.map((x) => clean(x.innerText || x.textContent)).filter(Boolean).join(' | ');
          if (row) { nl(1); out += row; nl(1); }
          continue;
        }
      }
      const d = css(c).display, block = !/^(inline|inline-block|inline-flex|contents)$/.test(d);
      if (block) nl(/^(P|BLOCKQUOTE|UL|OL|TABLE|SECTION|FORM|FIGURE|ADDRESS)$/.test(tag) ? 2 : 1);
      else if (d !== 'inline' || tag === 'A' || tag === 'BUTTON') { if (out && !/\s$/.test(out) && /^(A|BUTTON)$/.test((c.previousElementSibling || {}).tagName || '')) out += ' '; }
      walk(c);
      if (block) nl(/^(P|BLOCKQUOTE|UL|OL|TABLE|SECTION|FORM|FIGURE|ADDRESS)$/.test(tag) ? 2 : 1);
    }
  };
  walk(body);
  const text = out.split('\n').map((l) => l.trim()).filter((l) => !/^[-|•·\s]+$/.test(l) || l === '').join('\n').replace(/\n{3,}/g, '\n\n').trim();

  const headings = [...document.querySelectorAll('h1,h2,h3,h4,h5,h6')].filter(shown).map((h) => ({ level: +h.tagName[1], text: lineText(h).slice(0, 300) })).filter((h) => h.text).slice(0, 120);

  // ── links ──
  const links = [], seen = new Set();
  const inNav = (a) => {
    if (a.closest('nav,[role=navigation],header')) return true;
    for (let p = a, i = 0; p && i < 6; p = p.parentElement, i++) if (/(?:^|[\s_-])(?:nav|menu|navbar|navigation|mainmenu|topnav)/i.test(cls(p))) return true;
    return false;
  };
  for (const a of document.querySelectorAll('a[href],area[href]')) {
    const raw = attr(a, 'href').trim();
    if (!raw || raw[0] === '#' || /^(javascript|data|blob|about):/i.test(raw)) continue;
    const href = abs(raw); if (!href) continue;
    const img = a.querySelector && a.querySelector('img[alt]');
    const label = (clean(a.textContent) || clean(attr(a, 'aria-label')) || clean(attr(a, 'title')) || (img ? clean(img.alt) : '') || clean(attr(a, 'alt'))).slice(0, 200);
    const key = href + '|' + label; if (seen.has(key)) continue; seen.add(key);
    links.push({ href, text: label, nav: inNav(a) });
    if (links.length >= 400) break;
  }
  const frames = [...document.querySelectorAll('frame[src]')].map((f) => abs(attr(f, 'src'))).filter(Boolean);

  // ── images ──
  const images = [], imgSeen = new Set();
  const LAZY = ['data-src', 'data-lazy-src', 'data-original', 'data-lazy', 'data-image', 'data-img-src'];
  const source = (i) => {
    let src = i.currentSrc || i.src || '';
    if (!src || /^data:/.test(src)) for (const n of LAZY) if (attr(i, n)) { src = abs(attr(i, n)); break; }
    const sets = [attr(i, 'srcset'), attr(i, 'data-srcset'), attr(i, 'data-lazy-srcset')];
    if (i.parentElement && i.parentElement.tagName === 'PICTURE') i.parentElement.querySelectorAll('source').forEach((s) => { if (!attr(s, 'media')) sets.push(attr(s, 'srcset') || attr(s, 'data-srcset')); });
    return { src, srcset: sets.filter(Boolean).slice(0, 5) };
  };
  for (const i of document.images) {
    const s = source(i); if (!s.src || imgSeen.has(s.src)) continue; imgSeen.add(s.src);
    const r = i.getBoundingClientRect();
    images.push({ ...s, alt: clean(i.alt).slice(0, 300), width: i.naturalWidth || Math.round(r.width), height: i.naturalHeight || Math.round(r.height), background: false });
    if (images.length >= 200) break;
  }
  document.querySelectorAll('video[poster]').forEach((v) => { const src = abs(attr(v, 'poster')); if (src && !imgSeen.has(src)) { imgSeen.add(src); images.push({ src, srcset: [], alt: '', width: 0, height: 0, background: false }); } });

  // ── paint a coarse grid: later elements cover earlier ones, so weights follow visible area ──
  const CELL = 20, W = Math.max(1, Math.ceil(innerWidth / CELL)), H = Math.max(1, Math.ceil(Math.min(5000, body.scrollHeight || innerHeight) / CELL));
  const grid = new Array(W * H).fill('#ffffff');
  const colors = Object.create(null), fonts = Object.create(null);
  const cv = document.createElement('canvas'); cv.width = cv.height = 1;
  const cx = cv.getContext('2d', { willReadFrequently: true });
  const hexCache = Object.create(null);
  const hex = (c) => {
    if (c in hexCache) return hexCache[c];
    let v = null;
    if (c && c !== 'transparent' && cx) {
      cx.clearRect(0, 0, 1, 1); cx.fillStyle = '#000'; cx.fillStyle = c; cx.fillRect(0, 0, 1, 1);
      const d = cx.getImageData(0, 0, 1, 1).data;
      if (d[3] >= 128) v = '#' + [d[0], d[1], d[2]].map((n) => n.toString(16).padStart(2, '0')).join('');
    }
    return (hexCache[c] = v);
  };
  const bump = (o, k, n) => { if (k) o[k] = (o[k] || 0) + n; };
  const els = [document.documentElement, ...document.querySelectorAll('body, body *')].slice(0, 6000);
  const oy = scrollY;
  for (const el of els) {
    const s = css(el); if (s.display === 'none' || s.visibility === 'hidden' || +s.opacity < 0.1) continue;
    const root = el === body || el === document.documentElement;
    const r = root ? { left: 0, top: 0, right: innerWidth, bottom: H * CELL, width: innerWidth, height: H * CELL } : el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) continue;
    let fill;
    if (/^(IMG|VIDEO|IFRAME|CANVAS)$/.test(el.tagName) || el.tagName.toLowerCase() === 'svg') fill = '';
    else {
      const c = hex(s.backgroundColor); if (c) fill = c;
      const bi = s.backgroundImage;
      if (bi && bi !== 'none') {
        const u = /url\(["']?(.*?)["']?\)/.exec(bi), g = /(?:rgba?|color|oklch|oklab|lab|lch)\([^)]*\)/.exec(bi);
        if (u && !/^data:/.test(u[1])) {
          if (r.width * r.height > 40000 && s.backgroundRepeat.indexOf('no-repeat') >= 0 || s.backgroundSize === 'cover') fill = '';
          const src = abs(u[1]); if (src && !imgSeen.has(src) && images.length < 260) { imgSeen.add(src); images.push({ src, srcset: [], alt: '', width: 0, height: 0, background: true }); }
        } else if (g) fill = hex(g[0]) || fill;
      }
      if (fill && /^(A|BUTTON|INPUT)$/.test(el.tagName) && r.height < 120 && r.width < 500) bump(colors, fill, 25);
    }
    if (fill !== undefined) {
      const x0 = Math.max(0, Math.round(r.left / CELL)), x1 = Math.min(W, Math.round(r.right / CELL)), y0 = Math.max(0, Math.round((r.top + oy) / CELL)), y1 = Math.min(H, Math.round((r.bottom + oy) / CELL));
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) grid[y * W + x] = fill;
    }
    if (SKIP.test(el.tagName)) continue;
    let len = 0; for (const n of el.childNodes) if (n.nodeType === 3) len += n.nodeValue.trim().length;
    if (len) {
      const px = parseFloat(s.fontSize) || 16, heading = /^H[1-3]$/.test(el.tagName);
      const tc = hex(s.color); if (tc) bump(colors, tc, Math.min(len, 400) * px * px * 0.18 / (CELL * CELL));
      bump(fonts, (s.fontFamily.split(',')[0] || '').replace(/["']/g, '').trim(), Math.min(len, 1000) * (heading ? 6 : 1));
    }
  }
  for (const c of grid) if (c) bump(colors, c, 1);

  // ── logo ──
  let logo = null, best = 0;
  const isHome = (h) => { try { const u = new URL(h, document.baseURI); return u.host === location.host && /^\/(?:index\.\w+|home\/?|default\.\w+)?$/i.test(u.pathname); } catch (e) { return false; } };
  for (const el of document.querySelectorAll('img,svg,a,div,h1,span')) {
    const isImg = el.tagName === 'IMG', isSvg = el.tagName.toLowerCase() === 'svg';
    let bg = '';
    if (!isImg && !isSvg) { const m = /url\(["']?(.*?)["']?\)/.exec(css(el).backgroundImage || ''); if (!m || !/logo|brand/i.test(cls(el) + m[1])) continue; bg = abs(m[1]); }
    const r = el.getBoundingClientRect(), top = r.top + oy;
    if (r.width < 24 || r.height < 12 || top > 500 || r.height > 400 || r.width > 900) continue;
    let near = cls(el) + ' ' + (isImg ? el.alt + ' ' + (el.currentSrc || el.src).slice(0, 500) : ''), p = el.parentElement;
    for (let i = 0; p && i < 4; i++, p = p.parentElement) near += ' ' + cls(p);
    const a = el.closest('a[href]');
    let score = (/logo/i.test(near) ? 6 : 0) + (/brand/i.test(near) ? 2 : 0) + (a && isHome(attr(a, 'href')) ? 4 : 0) + (el.closest('header,nav') ? 2 : 0) + (top < 200 ? 2 : 0) + (r.left < innerWidth / 2 ? 1 : 0);
    if (isSvg && r.width < 40) score -= 5;
    if (/partner|client|sponsor|payment|badge|award/i.test(near)) score -= 6;
    if (score >= 6 && score > best) {
      best = score;
      const s = isImg ? source(el) : { src: bg, srcset: [] };
      let svg = '';
      if (isSvg) {
        const copy = el.cloneNode(true); copy.querySelectorAll('use').forEach((u) => { const id = attr(u, 'href') || attr(u, 'xlink:href'); const t = id[0] === '#' && document.getElementById(id.slice(1)); if (t && !copy.contains(t)) { const d = t.cloneNode(true); copy.appendChild(d); } });
        if (!attr(copy, 'width')) { copy.setAttribute('width', Math.round(r.width)); copy.setAttribute('height', Math.round(r.height)); }
        copy.setAttribute('color', css(el).color); if (css(el).fill && css(el).fill !== 'rgb(0, 0, 0)') copy.setAttribute('fill', css(el).fill);
        svg = new XMLSerializer().serializeToString(copy).slice(0, 300000);
      }
      logo = { ...s, svg, alt: isImg ? clean(el.alt) : '' };
    }
  }
  const icons = [...document.querySelectorAll('link[rel~=icon i],link[rel=apple-touch-icon i],link[rel="shortcut icon" i],link[rel=apple-touch-icon-precomposed i]')].map((l) => ({ href: abs(attr(l, 'href')), size: parseInt(attr(l, 'sizes'), 10) || (/apple/i.test(l.rel) ? 180 : 32) })).filter((i) => i.href).slice(0, 12);

  // ── forms ──
  const labelOf = (f) => {
    if (f.labels && f.labels[0]) return clean(f.labels[0].innerText || f.labels[0].textContent);
    const by = attr(f, 'aria-labelledby').split(' ').map((i) => i && document.getElementById(i)).filter(Boolean).map((e) => e.textContent).join(' ');
    const td = f.closest('td'), prev = td && td.previousElementSibling;
    return clean(attr(f, 'aria-label') || by || attr(f, 'placeholder') || (prev ? prev.textContent : '') || (f.previousSibling && f.previousSibling.nodeType === 3 ? f.previousSibling.nodeValue : '') || attr(f, 'title'));
  };
  const forms = [...document.forms].slice(0, 10).map((f) => ({
    action: abs(attr(f, 'action') || location.href), method: (attr(f, 'method') || 'get').toLowerCase(),
    fields: [...f.elements].filter((e) => /^(INPUT|SELECT|TEXTAREA)$/.test(e.tagName) && !/^(hidden|submit|button|image|reset)$/i.test(e.type || '')).slice(0, 40).map((e) => {
      const label = labelOf(e).slice(0, 200);
      return { name: attr(e, 'name') || attr(e, 'id'), type: e.tagName === 'INPUT' ? String(e.type) : e.tagName.toLowerCase(), label: label.replace(/[\s:*]+$/, ''), required: !!e.required || attr(e, 'aria-required') === 'true' || /\*\s*:?$/.test(label) };
    })
  })).filter((f) => f.fields.length);

  const embeds = [...new Set([...document.querySelectorAll('iframe,embed[src],video[src],video source[src]')].filter((f) => { const r = f.getBoundingClientRect(); return f.tagName === 'SOURCE' || (r.width > 20 && r.height > 20); })
    .map((f) => abs(attr(f, 'src') || attr(f, 'data-src') || attr(f, 'data-lazy-src'))).filter((u) => /^https?:/.test(u)))].slice(0, 30);
  const jsonLd = [...document.querySelectorAll('script[type="application/ld+json" i]')].map((s) => s.textContent || '').filter((t) => t.length < 100000).slice(0, 20);
  const addresses = [...document.querySelectorAll('address,[itemprop=address],[class*=address i]')].filter(shown).map((a) => String(a.innerText || a.textContent).split(/\n+/).map(clean).filter(Boolean).join(', ')).filter((t) => t.length > 8 && t.length < 250).slice(0, 10);
  const signals = [meta('generator'), cls(body), attr(document.documentElement, 'class'), location.host,
    ...[...document.querySelectorAll('script[src],link[href],img[src]')].slice(0, 300).map((e) => (e.src || e.href || '').slice(0, 300)),
    ...[...document.head ? document.head.childNodes : []].filter((n) => n.nodeType === 8).map((n) => n.nodeValue.slice(0, 200)),
    ...[...document.scripts].filter((s) => !s.src).slice(0, 40).map((s) => s.textContent.slice(0, 400))].join('\n').slice(0, 60000);
  const top = (o, k) => Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, k);
  return {
    title: clean(document.title), description: meta('description') || meta('og:description'), lang: attr(document.documentElement, 'lang'),
    headings, text: text.slice(0, 30000), links, images, forms, embeds, frames, jsonLd,
    colors: top(colors, 40).map(([hex, weight]) => ({ hex, weight })), fonts: top(fonts, 12).map(([name, weight]) => ({ name, weight })),
    logo, icons, ogImage: abs(meta('og:image')) && meta('og:image') ? abs(meta('og:image')) : '', addresses, signals
  };
})()`
