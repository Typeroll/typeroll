// Hand out exact parts of saved pages. Somebody else chose the parts; no network.
// Usage: node page_part.cjs PLAN.json   ({folder, result, pages:[{key, parts:[selector]}]})
const qa = require('./browser.cjs');
const fs = require('node:fs/promises');
const path = require('node:path');

function part(selector) {
  for (const el of document.querySelectorAll('[data-tr-hidden]')) el.hidden = true;
  let hits;
  try { hits = [...document.querySelectorAll(selector)]; } catch { return { error: 'is not a selector' }; }
  if (hits.length !== 1) return { error: `fits ${hits.length} places; it must fit one` };
  const el = hits[0], image = el.matches('img') ? el : el.querySelector('img'), link = el.matches('a[href]') ? el : el.querySelector('a[href]');
  return { html: el.innerHTML, text: el.innerText.replace(/[ \t]+/g, ' ').replace(/ *\n */g, '\n').trim(),
    image: image?.getAttribute('src') || el.getAttribute('data-tr-bg') || '', alt: image?.getAttribute('alt') || '', link: link?.getAttribute('href') || '' };
}

async function main() {
  const plan = JSON.parse(await fs.readFile(process.argv[2], 'utf8'));
  const browser = await qa.chromium.launch(), result = {};
  try {
    const context = await browser.newContext({ serviceWorkers: 'block', javaScriptEnabled: false });
    await context.route('**/*', route => route.abort());
    const page = await context.newPage();
    for (const item of plan.pages) {
      const saved = JSON.parse(await fs.readFile(path.join(plan.folder, `${item.key}.json`), 'utf8'));
      await page.setContent(`<!doctype html><body>${saved.html}</body>`, { waitUntil: 'domcontentloaded' });
      result[item.key] = {};
      for (const selector of item.parts) result[item.key][selector] = await page.evaluate(part, selector);
    }
  } finally { await browser.close(); }
  await fs.writeFile(plan.result, JSON.stringify(result));
}
if (require.main === module) main().catch(qa.fail);
module.exports = { part };
