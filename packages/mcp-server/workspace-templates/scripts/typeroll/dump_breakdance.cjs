// Read the element tree of pages built with Breakdance, for convert_breakdance.py.
// Usage: node dump_breakdance.cjs OUT-FOLDER URL...   (paced; public pages only)
const qa = require('./browser.cjs');
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const [out, ...urls] = process.argv.slice(2);
function collect() {
  const leaf = new Set(['heading', 'text', 'rich-text', 'text-link', 'button', 'image2', 'image', 'icon', 'code-block', 'shortcode', 'video', 'form-builder']);
  const info = el => {
    const hit = [...el.classList].map(name => name.match(/^bde-([a-z0-9-]+?)-\d+-\d+(?:-|$)/)).find(Boolean);
    return hit ? hit[1] : null;
  };
  const style = el => {
    const s = getComputedStyle(el), r = el.getBoundingClientRect();
    return { width: Math.round(r.width), background: s.backgroundColor, image: s.backgroundImage.slice(0, 400), color: s.color, align: s.textAlign,
      size: parseFloat(s.fontSize), top: parseFloat(s.paddingTop), direction: s.flexDirection, hidden: s.display === 'none' || s.visibility === 'hidden' };
  };
  const walk = node => [...node.children].flatMap(el => {
    if (el.matches('header, footer, script, style, noscript')) return [];
    const type = info(el);
    if (!type) return walk(el);
    const item = { type, tag: el.tagName.toLowerCase(), style: style(el) };
    const anchor = el.tagName === 'A' ? el : type === 'button' || type === 'text-link' ? el.querySelector('a') : null;
    if (anchor) Object.assign(item, { href: anchor.getAttribute('href'), target: anchor.getAttribute('target') });
    if (!leaf.has(type)) return [{ ...item, children: walk(el) }];
    const image = el.tagName === 'IMG' ? el : el.querySelector('img');
    const frame = el.querySelector('iframe');
    return [{ ...item, html: el.innerHTML.trim().slice(0, 100000), text: el.innerText.trim(),
      ...(image ? { src: image.currentSrc || image.src, alt: image.alt } : {}), ...(frame ? { frame: frame.src || frame.dataset.src } : {}) }];
  });
  return { title: document.title, tree: walk(document.body) };
}
(async () => {
  if (!out || !urls.length) throw Error('Usage');
  await fs.mkdir(out, { recursive: true });
  const browser = await qa.chromium.launch();
  try {
    for (const url of urls) {
      const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
      await qa.open(page, url); await qa.settle(page);
      const key = crypto.createHash('sha256').update(url).digest('hex').slice(0, 24);
      await fs.writeFile(path.join(out, `${key}.json`), JSON.stringify({ url, ...await page.evaluate(collect) }));
      await page.close();
    }
  } finally { await browser.close(); }
})().catch(qa.fail);
