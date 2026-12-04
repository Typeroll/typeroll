// Browser part of verify_migration.py: image sizes on every page, and sample pages at two widths.
const qa = require('./browser.cjs');
const fs = require('node:fs/promises');
const path = require('node:path');
function images() {
  // Only images that take part in the layout: hidden ones have no boxes by design.
  return [...document.images].flatMap(img => {
    const box = img.getBoundingClientRect(), style = getComputedStyle(img);
    const hidden = !img.checkVisibility?.({ checkOpacity: false, checkVisibilityCSS: true }) || style.display === 'none' || Boolean(img.closest('[hidden], [aria-hidden="true"], details:not([open]), dialog:not([open])'));
    if (hidden) return [];
    const name = new URL(img.currentSrc || img.src, location.href).pathname.split('/').pop();
    if (!img.complete || !img.naturalWidth) return [`an image does not load: ${name}`];
    if (box.width < 2 || box.height < 2) return [`an image has no size: ${name}`];
    const shape = box.width / box.height, real = img.naturalWidth / img.naturalHeight;
    if (style.objectFit === 'fill' && Math.abs(shape / real - 1) > 0.05) return [`an image is stretched: ${name}`];
    return [];
  });
}
async function main() {
  const plan = JSON.parse(await fs.readFile(process.argv[2], 'utf8'));
  const found = Object.fromEntries(plan.paths.map(item => [item, []]));
  const browser = await qa.chromium.launch();
  try {
    for (const width of plan.widths) {
      // The wide view covers every page; the narrow one the samples.
      const wide = width === Math.max(...plan.widths);
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      for (const item of wide ? plan.paths : plan.sample) {
        const note = text => { (found[item] ??= []).includes(text) || found[item].push(text); };
        try {
          await qa.open(page, plan.origin + item); await qa.settle(page);
        } catch { note(`does not open in a browser at ${width} px`); continue; }
        for (const text of await page.evaluate(images)) note(text);
        const result = await qa.inspect(page);
        if (result.overflow) note(`wider than the window at ${width} px`);
        if (plan.sample.includes(item)) {
          const name = (item.replace(/^\/|\/$/g, '').replace(/[^a-z0-9]+/gi, '-') || 'home') + `-${width}.png`;
          await qa.screenshot(page, path.join(plan.out, name));
        }
      }
      await page.close();
    }
  } finally { await browser.close(); }
  await fs.writeFile(plan.result, JSON.stringify(found));
}
if (require.main === module) main().catch(qa.fail);
module.exports = { images };
