// Take the fields of each record out of the saved pages, by the model's reading rules.
// Usage: node extract.cjs PLAN.json   ({types:[...], folder, result}). No network.
const qa = require('./browser.cjs');
const fs = require('node:fs/promises');
const path = require('node:path');

function take({ rules, body, items, ignore, data, meta }) {
  const words = text => (text || '').replace(/\s+/g, ' ').trim();
  const skip = node => (node.nodeType === 1 ? node : node.parentElement)?.closest('[data-tr-hidden], [data-tr-chrome], script, style');
  // Without the site's CSS, hidden parts would be read as text.
  for (const el of document.querySelectorAll('[data-tr-hidden], [data-tr-chrome]')) el.hidden = true;
  const read = scope => {
    const used = [], fields = {}, problems = [];
    const find = selector => {
      const hit = [...(scope.matches?.(selector) ? [scope] : []), ...scope.querySelectorAll(selector)].filter(el => !skip(el));
      used.push(...hit);
      return hit;
    };
    for (const [name, rule] of Object.entries(rules || {})) {
      let hits = [];
      if (rule.selector) hits = find(rule.selector);
      else if (rule.after) {
        // The value that stands next to a label, such as "Phone".
        const label = [...scope.querySelectorAll('*')].find(el => !skip(el) && !el.children.length && words(el.textContent).replace(/:$/, '').toLowerCase() === rule.after.toLowerCase());
        const next = label && (label.nextElementSibling || label.parentElement.nextElementSibling);
        if (next) { hits = [next]; used.push(label, next); }
      } else if (rule.data) {
        const [type, ...keys] = rule.data.split('.');
        let value = data.find(item => [].concat(item['@type']).includes(type));
        for (const key of keys) value = Array.isArray(value) ? value[0]?.[key] : value?.[key];
        if (value != null && typeof value !== 'object') fields[name] = String(value);
        continue;
      } else if (rule.meta) { if (meta[rule.meta]) fields[name] = meta[rule.meta]; continue; }
      else continue;
      if (!hits.length) continue;
      const how = rule.take || 'text', el = hits[0];
      if (how === 'all') fields[name] = hits.map(item => words(item.innerText)).filter(Boolean);
      else if (how === 'text') fields[name] = words(el.innerText);
      else if (how === 'html') fields[name] = el.innerHTML;
      else if (how === 'image') fields[name] = (el.matches('img') ? el : el.querySelector('img'))?.getAttribute('src') || el.getAttribute('data-tr-bg') || el.querySelector('[data-tr-bg]')?.getAttribute('data-tr-bg') || '';
      else if (how === 'link') fields[name] = (el.matches('a') ? el : el.querySelector('a'))?.getAttribute('href') || '';
      else if (how === 'date') fields[name] = (el.matches('time') ? el : el.querySelector('time'))?.getAttribute('datetime') || words(el.innerText);
      else problems.push(`unknown way to read ${name}: ${how}`);
      if (hits.length > 1 && how !== 'all') problems.push(`${name} has ${hits.length} places on the page`);
    }
    let content = '';
    if (body) {
      const hit = find(body);
      if (hit.length !== 1) problems.push(`the body is in ${hit.length} places on the page`);
      content = hit.map(el => el.innerHTML).join('');
      // A part of the body that became a field is not written twice.
      if (hit.length === 1) {
        const copy = hit[0].cloneNode(true), inner = [...hit[0].querySelectorAll('*')], twin = [...copy.querySelectorAll('*')];
        for (const el of used) { const at = inner.indexOf(el); if (at >= 0) twin[at].remove(); }
        content = copy.innerHTML;
      }
    }
    for (const selector of ignore || []) find(selector);
    const left = [], walk = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT);
    const all = new Set(used);
    while (walk.nextNode()) {
      const node = walk.currentNode, text = words(node.data);
      if (!text || !/[\p{L}\p{N}]/u.test(text) || skip(node)) continue;
      let el = node.parentElement, taken = false;
      for (; el; el = el.parentElement) { if (all.has(el)) { taken = true; break; } if (el === scope) break; }
      if (!taken) left.push(text);
    }
    const images = [...scope.querySelectorAll('img')].filter(el => !skip(el) && ![...all].some(item => item.contains(el))).map(el => el.getAttribute('src'));
    return { fields, body: content, problems, left, images };
  };
  return items ? [...document.querySelectorAll(items)].filter(el => !skip(el)).map(read) : [read(document.body)];
}

async function main() {
  const plan = JSON.parse(await fs.readFile(process.argv[2], 'utf8'));
  const browser = await qa.chromium.launch();
  const result = {};
  try {
    const context = await browser.newContext({ serviceWorkers: 'block', javaScriptEnabled: false });
    await context.route('**/*', route => route.abort());
    const page = await context.newPage();
    for (const type of plan.types) {
      result[type.name] = [];
      for (const item of type.pages) {
        const saved = JSON.parse(await fs.readFile(path.join(plan.folder, `${item.key}.json`), 'utf8'));
        await page.setContent(`<!doctype html><body>${saved.html}</body>`, { waitUntil: 'domcontentloaded' });
        const found = await page.evaluate(take, { ...type.read, data: saved.data, meta: { title: saved.title, description: saved.description, image: saved.share_image, published: saved.published } });
        result[type.name].push({ path: item.path, found });
      }
    }
  } finally { await browser.close(); }
  await fs.writeFile(plan.result, JSON.stringify(result));
}
if (require.main === module) main().catch(qa.fail);
module.exports = { take };
