// Save what a visitor sees: pictures, texts in order, links and media. It says nothing about what a page is.
// Usage: node read_pages.cjs PLAN.json   ({pages:[{url,key,name}], out, screens}); paced, public pages only.
const qa = require('./browser.cjs');
const fs = require('node:fs/promises');
const path = require('node:path');

// Runs in the page. Marks what is hidden, and header, footer and menus where the page
// says so itself, so the saved copy can be read later without the site's CSS.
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
  // A player can be a frame, a file, or an element that builds its frame later.
  const player = /(?:youtube(?:-nocookie)?\.com\/(?:embed\/|watch\?|shorts\/)|youtu\.be\/|vimeo\.com\/(?:video\/)?\d)/i;
  const videoOf = el => {
    if (el.matches('video')) return el.currentSrc || el.src || el.querySelector('source[src]')?.src || '';
    if (el.matches('iframe')) return el.src || '';
    if (/youtube|vimeo/i.test(el.tagName)) {
      const id = el.getAttribute('videoid') || el.getAttribute('video-id');
      if (id && /^[\w-]{6,20}$/.test(id)) return /vimeo/i.test(el.tagName) ? `https://vimeo.com/${id}` : `https://www.youtube.com/watch?v=${id}`;
    }
    if (/^(A|LINK|META|SCRIPT|IMG)$/.test(el.tagName)) return '';
    return [...el.attributes].filter(item => /^(data-|src$)/.test(item.name)).map(item => item.value.match(/https?:\/\/[^\s"'\\&]+/)?.[0] || '').find(value => player.test(value)) || '';
  };
  for (const el of document.body.querySelectorAll('*')) {
    if (skip(el) || el.closest('[data-tr-video]')) continue;
    const found = videoOf(el);
    if (found && (el.matches('video') || player.test(found))) el.setAttribute('data-tr-video', found);
  }
  for (const el of document.body.querySelectorAll('*')) {
    if (skip(el)) continue;
    const style = getComputedStyle(el);
    const picture = style.backgroundImage.match(/url\("?([^")]+)"?\)/);
    if (picture && !picture[1].startsWith('data:')) el.setAttribute('data-tr-bg', picture[1]);
  }
  // A short address for an element, stable on this saved page.
  const address = el => {
    const parts = [];
    for (let node = el; node && node !== document.body; node = node.parentElement) {
      if (node.id && document.querySelectorAll('#' + CSS.escape(node.id)).length === 1) { parts.unshift('#' + CSS.escape(node.id)); break; }
      const same = [...node.parentElement.children].filter(item => item.tagName === node.tagName);
      parts.unshift(node.tagName.toLowerCase() + (same.length > 1 ? `:nth-of-type(${same.indexOf(node) + 1})` : ''));
    }
    // From body, unless an id starts it, so a selector cannot also fit a nested element.
    return (parts[0]?.startsWith('#') ? '' : 'body > ') + parts.join(' > ');
  };
  const outline = [];
  const add = (kind, item) => outline.push({ kind, ...item });
  const visit = el => {
    for (const child of el.children) {
      if (skip(child) || /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|SVG)$/i.test(child.tagName)) continue;
      const base = { at: address(child) };
      if (/^H[1-6]$/.test(child.tagName)) add(child.tagName.toLowerCase(), { ...base, text: words(child.innerText) });
      else if (child.matches('img')) {
        // Lazy pictures keep the real file in a data attribute until they scroll into view.
        const real = [child.currentSrc, child.src, child.dataset.src, child.dataset.lazySrc].find(value => value && !value.startsWith('data:')) || '';
        const link = child.closest('a[href]');
        if (real) add('image', { ...base, src: real, alt: child.alt, ...(link ? { href: link.href } : {}) });
      }
      else if (child.matches('iframe, video') || child.hasAttribute('data-tr-video')) add('video', { ...base, src: child.getAttribute('data-tr-video') || child.src });
      else if (child.matches('form')) add('form', { ...base, fields: [...child.elements].filter(item => item.name && item.type !== 'hidden').map(item => ({
        name: item.name, type: item.type || item.tagName.toLowerCase(), label: words(item.labels?.[0]?.innerText || item.getAttribute('aria-label') || item.placeholder || ''),
        ...(item.required ? { required: true } : {}), ...(item.matches('select') ? { choices: [...item.options].map(option => words(option.text)) } : {}) })) });
      else if (child.matches('select')) add('menu', { ...base, text: words(child.labels?.[0]?.innerText || child.getAttribute('aria-label') || ''), choices: [...child.options].map(option => words(option.text)) });
      else if (child.matches('table')) add('table', { ...base, text: words(child.innerText) });
      else if (child.matches('a[href]') && !child.querySelector('img, h1, h2, h3, h4, h5, h6, p'))
        // Icon links (share buttons, social profiles) have no text; their name is in a label.
        add('link', { ...base, text: words(child.innerText) || words(child.getAttribute('aria-label') || child.title || '') || '(icon without a name)', href: child.href });
      else if (child.matches('ul, ol') && !child.querySelector('img')) {
        const links = [...child.querySelectorAll('a[href]')].map(link => `${words(link.innerText) || link.getAttribute('aria-label') || ''} -> ${link.href}`);
        add('list', { ...base, text: words(child.innerText), ...(links.length ? { links } : {}) });
      }
      else if (child.matches('p, blockquote, pre, dl') && !child.querySelector('img, iframe, form')) { if (words(child.innerText)) add('text', { ...base, text: words(child.innerText) }); }
      else {
        if (child.hasAttribute('data-tr-bg') && child.getAttribute('data-tr-bg') !== child.parentElement.closest('[data-tr-bg]')?.getAttribute('data-tr-bg')) add('picture', { ...base, src: child.getAttribute('data-tr-bg') });
        const own = words([...child.childNodes].filter(node => node.nodeType === 3).map(node => node.data).join(' '));
        if (own) add('text', { ...base, text: words(child.innerText) });
        else visit(child);
      }
    }
  };
  visit(document.body);
  // Parts from other sites (a badge, a widget) and pictures with clickable regions, header and footer included:
  // no Core block may fit them, so they are listed for a person to decide. Films are listed under videos.
  const ownHost = host => host.replace(/^www\./, '') === location.hostname.replace(/^www\./, '');
  const films = new Set([...document.querySelectorAll('[data-tr-video]')].map(el => el.getAttribute('data-tr-video')));
  const outside = [];
  for (const el of document.querySelectorAll('img, iframe, object, embed')) {
    if (el.closest('[data-tr-hidden], script, noscript, template')) continue;
    const src = el.getAttribute('src') || el.getAttribute('data') || '';
    let host = '';
    try { host = new URL(src, location.href).hostname; } catch { /* not an address */ }
    if (el.matches('img[usemap]')) outside.push({ kind: 'image_map', src, areas: document.querySelectorAll(`map[name="${CSS.escape(el.useMap.replace(/^#/, ''))}"] area`).length });
    else if (host && !ownHost(host) && !films.has(src) && !src.startsWith('data:')) outside.push({ kind: el.tagName.toLowerCase(), src, host });
  }
  const meta = name => document.querySelector(`meta[property="${name}"], meta[name="${name}"]`)?.content || '';
  const links = [...new Set([...document.querySelectorAll('a[href]')].map(el => el.href))];
  const copy = document.body.cloneNode(true);
  copy.querySelectorAll('script, style, noscript, template, link').forEach(el => el.remove());
  copy.querySelectorAll('*').forEach(el => [...el.attributes].forEach(item => { if (/^on/i.test(item.name) || item.name === 'style' || item.name === 'srcset') el.removeAttribute(item.name); }));
  return { url: location.href, title: document.title, lang: document.documentElement.lang, description: meta('description'), share_image: meta('og:image'),
    published: meta('article:published_time') || document.querySelector('time[datetime]')?.dateTime || '', kind: meta('og:type'), noindex: /noindex/i.test(meta('robots')),
    h1: [...document.querySelectorAll('h1')].filter(el => !el.closest('[data-tr-hidden]')).length, forms: [...document.forms].filter(el => !skip(el)).length,
    videos: [...new Set([...document.querySelectorAll('[data-tr-video]')].filter(el => !skip(el)).map(el => el.getAttribute('data-tr-video')))], outside, links, outline, html: copy.innerHTML };
}

// One page: its texts always, and pictures at two widths as far as they can be made.
async function readPage(page, item, plan) {
  await qa.open(page, item.url);
  await qa.settle(page);
  // What a person has to look at before deciding what the page is.
  const screens = [], problems = [];
  const shoot = async width => {
    const result = await qa.pictures(page, path.join(plan.screens, `${item.name}-${width}.jpg`), { type: 'jpeg', quality: 60 });
    screens.push(...result.files.map(file => path.basename(file)));
    problems.push(...result.problems.map(text => `${width} px: ${text}`));
  };
  await shoot(1280);
  const found = await page.evaluate(look);
  await page.setViewportSize({ width: 390, height: 844 });
  await qa.settle(page);
  await shoot(390);
  const file = path.join(plan.out, `${item.key}.json`);
  await fs.writeFile(file + '.part', JSON.stringify({ ...found, screens, ...(problems.length ? { screen_problems: problems } : {}) }));
  await fs.rename(file + '.part', file);
  return { screens, problems };
}

async function main() {
  const plan = JSON.parse(await fs.readFile(process.argv[2], 'utf8'));
  await fs.mkdir(plan.out, { recursive: true });
  await fs.mkdir(plan.screens, { recursive: true });
  const browser = await qa.launch();
  let done = 0, failed = 0;
  try {
    for (const item of plan.pages) {
      const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
      try {
        const { problems } = await readPage(page, item, plan);
        // Public pages of the old site, so the address may be shown.
        if (problems.length) console.error(`Pictures cut or missing: ${new URL(item.url).pathname} (${problems[0]})`);
        done++;
      } catch (error) {
        failed++;
        console.error(`Not read: ${new URL(item.url).pathname} (${String(error.message || error).split('\n')[0].slice(0, 160)})`);
      }
      await page.close();
      if ((done + failed) % 10 === 0) console.error(`${done + failed} of ${plan.pages.length} pages opened`);
    }
  } finally { await browser.close(); }
}
if (require.main === module) main().catch(error => {
  console.error(/Cannot find module|No browser found/.test(String(error.message))
    ? 'Playwright or a browser is missing: see scripts/README.md for the install commands.' : String(error.message || error).split('\n')[0]);
  process.exitCode = 2;
});
module.exports = { look, readPage };
