// Read pages the way a visitor sees them. No knowledge of any CMS or page builder.
// Usage: node read_pages.cjs PLAN.json   ({pages:[{url,key}], out}); paced, public pages only.
const qa = require('./browser.cjs');
const fs = require('node:fs/promises');
const path = require('node:path');

// Runs in the page. Marks what is hidden, what is site furniture and what stands
// side by side, so the saved copy can be read later without a browser's layout.
function look() {
  const words = text => (text || '').replace(/\s+/g, ' ').trim();
  const visible = el => {
    const style = getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') return false;
    if (style.display === 'contents') return true;
    const box = el.getBoundingClientRect();
    return box.width > 1 && box.height > 1 || [...el.children].some(visible);
  };
  // A closed panel a visitor can open is content.
  const opens = el => el.closest('details') || (el.id && document.querySelector(`[aria-controls~="${CSS.escape(el.id)}"]`));
  const walkHidden = el => {
    for (const child of el.children) {
      if (/^(SCRIPT|STYLE|LINK|META|TEMPLATE|NOSCRIPT|SOURCE|BR|WBR)$/.test(child.tagName)) continue;
      if (!visible(child) && !opens(child)) child.setAttribute('data-tr-hidden', '');
      else walkHidden(child);
    }
  };
  walkHidden(document.body);
  for (const el of document.querySelectorAll('header, footer, nav, [role=banner], [role=contentinfo], [role=navigation], [role=search], dialog, [aria-modal=true], [id*=cookie i], [class*=cookie i], [id*=consent i], [class*=consent i]')) {
    if (el.closest('article header, article footer') && !/^(NAV|DIALOG)$/.test(el.tagName)) continue;
    if (el === document.body || el.contains(document.querySelector('h1')) && !/^(FOOTER|NAV|DIALOG)$/.test(el.tagName)) continue;
    el.setAttribute('data-tr-chrome', '');
  }
  const skip = el => el.closest('[data-tr-hidden], [data-tr-chrome], script, style, noscript, template');
  for (const img of document.images) if (img.currentSrc || img.src) img.setAttribute('src', img.currentSrc || img.src);
  for (const el of document.querySelectorAll('a[href]')) el.setAttribute('href', el.href);
  for (const el of document.querySelectorAll('iframe')) if (el.src || el.dataset.src) el.setAttribute('src', el.src || new URL(el.dataset.src, location.href).href);
  for (const el of document.body.querySelectorAll('*')) {
    if (skip(el)) continue;
    const style = getComputedStyle(el);
    const picture = style.backgroundImage.match(/url\("?([^")]+)"?\)/);
    if (picture && !picture[1].startsWith('data:')) el.setAttribute('data-tr-bg', picture[1]);
    const boxes = [...el.children].filter(child => !skip(child) && (words(child.textContent) || child.querySelector('img, iframe, video') || child.matches('img, iframe, video'))
      && !/^(inline|contents)$/.test(getComputedStyle(child).display)).map(child => child.getBoundingClientRect());
    const beside = boxes.some((a, i) => boxes.slice(i + 1).some(b => Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 8 && (a.right <= b.left + 2 || b.right <= a.left + 2)));
    if (beside && !/^(TABLE|THEAD|TBODY|TR|UL|OL|LI)$/.test(el.tagName)) el.setAttribute('data-tr-columns', String(boxes.length));
    if (el.matches('a[href]') && words(el.textContent) && !el.querySelector('img') && parseFloat(style.paddingLeft) >= 8 && parseFloat(style.paddingTop) >= 3
      && (style.backgroundColor !== 'rgba(0, 0, 0, 0)' || parseFloat(style.borderTopWidth) > 0)) el.setAttribute('data-tr-button', '');
  }
  // A short address for an element, stable on this saved page.
  const address = el => {
    const parts = [];
    for (let node = el; node && node !== document.body; node = node.parentElement) {
      if (node.id && document.querySelectorAll('#' + CSS.escape(node.id)).length === 1) { parts.unshift('#' + CSS.escape(node.id)); break; }
      const same = [...node.parentElement.children].filter(item => item.tagName === node.tagName);
      parts.unshift(node.tagName.toLowerCase() + (same.length > 1 ? `:nth-of-type(${same.indexOf(node) + 1})` : ''));
    }
    return parts.join(' > ');
  };
  const date = /\b(?:\d{4}-\d{2}-\d{2}|\d{1,2}[./]\d{1,2}[./]\d{2,4}|\d{1,2}\.?\s+(?:jan|feb|mar|apr|maj|may|mai|jun|jul|aug|sep|okt|oct|nov|dec|dez)[a-zäéûô]*\.?(?:\s+\d{4})?)\b/i;
  const parts = el => ({ heading: !!el.querySelector('h1,h2,h3,h4,h5,h6,strong,b'), image: !!el.querySelector('img,[data-tr-bg]') || el.hasAttribute('data-tr-bg'),
    link: !!el.querySelector('a[href]') || el.matches('a[href]'), date: !!el.querySelector('time') || date.test(el.textContent), email: !!el.querySelector('a[href^="mailto:"]') || /[^\s@]+@[^\s@]+\.[a-z]{2,}/i.test(el.textContent),
    phone: !!el.querySelector('a[href^="tel:"]') });
  // Things repeated with the same build: cards, people, events, rows.
  const build = (el, depth = 3) => el.tagName + (depth && el.children.length ? '(' + [...new Set([...el.children].map(child => build(child, depth - 1)))].join(',') + ')' : '');
  const repeats = [], inside = new Set();
  for (const el of document.body.querySelectorAll('*')) {
    if (skip(el) || inside.has(el.parentElement) && inside.add(el) || el.closest('form, table')) continue;
    const kids = [...el.children].filter(child => !skip(child) && words(child.textContent));
    if (kids.length < 3) continue;
    const groups = new Map();
    for (const kid of kids) { const key = kid.tagName + (kid.classList[0] || '') + '|' + build(kid, 1); groups.set(key, [...(groups.get(key) || []), kid]); }
    const best = [...groups.values()].sort((a, b) => b.length - a.length)[0];
    if (best.length < 3 || best.length < kids.length * .6) continue;
    const found = best.map(parts), many = key => found.filter(item => item[key]).length >= best.length * .6;
    const has = Object.fromEntries(['heading', 'image', 'link', 'date', 'email', 'phone'].map(key => [key, many(key)]));
    // Plain paragraphs and bullet points are text, not records.
    if (best[0].children.length < 1 || Object.values(has).filter(Boolean).length < 2) continue;
    for (const kid of best) inside.add(kid);
    const tag = best[0].tagName.toLowerCase();
    repeats.push({ selector: `${address(el)} > ${tag}`, count: best.length, parts: Object.keys(has).filter(key => has[key]),
      links: [...new Set(best.map(item => (item.matches('a[href]') ? item : item.querySelector('a[href]'))?.href).filter(Boolean))],
      samples: best.slice(0, 3).map(item => words(item.innerText).slice(0, 160)) });
  }
  const outline = [], shape = [];
  const add = (kind, item) => { outline.push({ kind, ...item }); if (shape.at(-1) !== kind) shape.push(kind); };
  const listed = new Set(repeats.flatMap(item => [...document.querySelectorAll(item.selector)].map(el => el.parentElement)));
  const visit = el => {
    for (const child of el.children) {
      if (skip(child) || /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|SVG)$/i.test(child.tagName)) continue;
      const style = getComputedStyle(child), box = child.getBoundingClientRect();
      const base = { at: address(child), x: Math.round(box.x), y: Math.round(box.y + scrollY), width: Math.round(box.width) };
      if (listed.has(child)) add('repeat', { ...base, text: words(child.innerText).slice(0, 200) });
      else if (/^H[1-6]$/.test(child.tagName)) add(child.tagName.toLowerCase(), { ...base, text: words(child.innerText), color: style.color, size: parseFloat(style.fontSize) });
      else if (child.matches('img')) add('image', { ...base, src: child.src, alt: child.alt });
      else if (child.matches('iframe, video')) add('video', { ...base, src: child.src });
      else if (child.matches('form')) add('form', { ...base, fields: [...child.elements].map(item => item.name).filter(Boolean) });
      else if (child.matches('table')) add('table', { ...base, text: words(child.innerText).slice(0, 2000) });
      else if (child.hasAttribute('data-tr-button')) add('button', { ...base, text: words(child.innerText), href: child.href });
      else if (child.matches('ul, ol') && !child.querySelector('img')) add('list', { ...base, text: words(child.innerText) });
      else if (child.matches('p, blockquote, pre, dl') && !child.querySelector('img, iframe, form')) { if (words(child.innerText)) add('text', { ...base, text: words(child.innerText) }); }
      else {
        if (child.hasAttribute('data-tr-bg')) add('picture', { ...base, src: child.getAttribute('data-tr-bg') });
        const own = words([...child.childNodes].filter(node => node.nodeType === 3).map(node => node.data).join(' '));
        if (own) add('text', { ...base, text: words(child.innerText) });
        else visit(child);
      }
    }
  };
  visit(document.body);
  const data = [];
  const collect = value => { if (Array.isArray(value)) value.forEach(collect); else if (value && typeof value === 'object') { if (value['@type']) data.push(value); collect(value['@graph']); } };
  for (const el of document.querySelectorAll('script[type="application/ld+json"]')) { try { collect(JSON.parse(el.textContent)); } catch { /* broken markup says nothing */ } }
  const meta = name => document.querySelector(`meta[property="${name}"], meta[name="${name}"]`)?.content || '';
  const links = [...new Set([...document.querySelectorAll('a[href]')].map(el => el.href))];
  const copy = document.body.cloneNode(true);
  copy.querySelectorAll('script, style, noscript, template, link').forEach(el => el.remove());
  copy.querySelectorAll('*').forEach(el => [...el.attributes].forEach(item => { if (/^on/i.test(item.name) || item.name === 'style' || item.name === 'srcset') el.removeAttribute(item.name); }));
  return { url: location.href, title: document.title, lang: document.documentElement.lang, description: meta('description'), share_image: meta('og:image'),
    published: meta('article:published_time') || document.querySelector('time[datetime]')?.dateTime || '', kind: meta('og:type'), noindex: /noindex/i.test(meta('robots')),
    h1: [...document.querySelectorAll('h1')].filter(el => !el.closest('[data-tr-hidden]')).length, forms: [...document.forms].filter(el => !skip(el)).length,
    videos: [...document.querySelectorAll('iframe, video')].filter(el => !skip(el)).map(el => el.src).filter(Boolean), data, links, outline, shape, repeats, html: copy.innerHTML };
}

async function main() {
  const plan = JSON.parse(await fs.readFile(process.argv[2], 'utf8'));
  await fs.mkdir(plan.out, { recursive: true });
  const browser = await qa.chromium.launch();
  try {
    for (const item of plan.pages) {
      const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
      try {
        await qa.open(page, item.url);
        await qa.settle(page);
        const file = path.join(plan.out, `${item.key}.json`);
        await fs.writeFile(file + '.part', JSON.stringify(await page.evaluate(look)));
        await fs.rename(file + '.part', file);
      } catch { console.error('A page could not be read; it is listed in the inventory.'); }
      await page.close();
    }
  } finally { await browser.close(); }
}
if (require.main === module) main().catch(qa.fail);
module.exports = { look };
