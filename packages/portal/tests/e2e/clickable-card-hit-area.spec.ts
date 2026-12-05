import { test, expect } from '@playwright/test';
import { buildCoreBlockRegistry, collectBlockAssets, renderBlocks, type Block } from '@typeroll/shared';

// Render version 26: a card in a grid whose links all go to one address opens
// it from anywhere on the card, while its button keeps working.
const registry = buildCoreBlockRegistry();
const IMAGE = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="400" height="240"><rect width="400" height="240" fill="#9cc3e6"/></svg>')}`;
const card = (id: string, html: string, extra: Block[] = []): Block => ({
  id, type: 'core/container', data: { padding_x_px: 16, padding_y_px: 16, background: '#EEF5FD' }, children: [
    { id: `${id}-image`, type: 'core/image', data: { src: IMAGE, alt: '', width: 'full', fit: 'cover' } },
    { id: `${id}-heading`, type: 'core/heading', data: { text: `Card ${id}`, level: 'h3' } },
    { id: `${id}-text`, type: 'core/prose', data: { html } },
    ...extra,
  ],
});
const blocks: Block[] = [{ id: 'grid', type: 'core/grid', data: { cols: 2 }, children: [
  card('one', '<p>Short description.</p><p><a href="#directory">About Directory</a></p>', [{ id: 'one-button', type: 'core/html', data: { html: '<button type="button" id="copy">Copy</button>' } }]),
  card('two', '<p><a href="#directory">Directory</a> or <a href="#forms">Forms</a></p>'),
] }];

async function centre(page: import('@playwright/test').Page, selector: string): Promise<{ x: number; y: number }> {
  const box = (await page.locator(selector).first().boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

for (const width of [390, 1280]) {
  test(`a card with one link opens it from its image and heading at ${width}px`, async ({ page, browserName }, info) => {
    await page.setViewportSize({ width, height: 1400 });
    const css = collectBlockAssets(blocks, registry, { renderVersion: 26 }).css;
    await page.setContent(`<style>body{font:16px/1.5 sans-serif;margin:0}main{max-width:900px;margin:auto}${css}</style><main>${renderBlocks(blocks, { registry, renderVersion: 26 })}</main><div id="directory">Directory</div><div id="forms">Forms</div>`);
    await page.evaluate(() => { document.getElementById('copy')!.addEventListener('click', () => { document.body.dataset.copied = 'yes'; }); });
    const one = '[data-clickable-card]';
    await expect(page.locator(one)).toHaveCount(1);

    for (const target of [`${one} img`, `${one} h3`, `${one} [data-block="prose"] p:first-child`]) {
      const point = await centre(page, target);
      expect(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('a')?.getAttribute('href'), point)).toBe('#directory');
      await page.mouse.click(point.x, point.y);
      expect(await page.evaluate(() => location.hash)).toBe('#directory');
      await page.evaluate(() => { location.hash = 'reset'; });
    }

    // The button stays above the stretched link and does not navigate.
    const button = await centre(page, '#copy');
    expect(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.id, button)).toBe('copy');
    await page.mouse.click(button.x, button.y);
    expect(await page.evaluate(() => [location.hash, document.body.dataset.copied])).toEqual(['#reset', 'yes']);

    // One tab stop for the link, one for the button; focus outlines the card.
    const focusable = await page.locator(`${one} a, ${one} button`).count();
    expect(focusable).toBe(2);
    // Keyboard focus on the link outlines the card. WebKit moves Tab focus to
    // form controls only by default, so there the link is not reached this way.
    if (browserName !== 'webkit') {
      await page.locator('#copy').focus();
      await page.keyboard.press('Shift+Tab');
      await expect(page.locator(`${one} a[data-card-link]`)).toBeFocused();
      await expect(page.locator(one)).toHaveCSS('outline-style', 'solid');
    }

    // A card with two destinations keeps its heading unlinked.
    const plain = await centre(page, '[data-block="container"]:not([data-clickable-card]) h3');
    expect(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('a'), plain)).toBeNull();
    await page.screenshot({ path: info.outputPath(`clickable-cards-${width}.png`), fullPage: true });
  });
}
