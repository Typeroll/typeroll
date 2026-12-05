import { test, expect } from '@playwright/test';
import { buildCoreBlockRegistry, collectBlockAssets, renderBlocks, type Block } from '@typeroll/shared';

// Render version 26: the before/after divider follows a tap or drag anywhere on
// the images, also where a range only moves by its own (invisible) thumb.
const registry = buildCoreBlockRegistry();
const svg = (fill: string) => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600"><rect width="800" height="600" fill="${fill}"/></svg>`)}`;
const blocks: Block[] = [{ id: 'ba', type: 'core/before_after', data: { before_image: svg('#9cc3e6'), after_image: svg('#f4b183'), aspect_ratio: '4:3' } }];

test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

test('a tap, a drag and the arrow keys move the divider', async ({ page }) => {
  const assets = collectBlockAssets(blocks, registry, { renderVersion: 26 });
  await page.setContent(`<style>body{margin:0;padding:16px}${assets.css}</style>${renderBlocks(blocks, { registry, renderVersion: 26 })}
<script>(function(){var registry={};window.TyperollBlocks={register:function(id,init){registry[id]=init;},init:function(){Object.keys(registry).forEach(function(id){document.querySelectorAll('[data-block-type="'+id+'"]').forEach(function(el){registry[id](el,{});});});}};})();${assets.js}
window.TyperollBlocks.init();</script>`);
  const figure = page.locator('[data-block="before_after"]');
  await expect(figure).toHaveAttribute('data-enhanced', '');
  const position = () => figure.evaluate(el => (el as HTMLElement).style.getPropertyValue('--ba-position'));
  const stage = (await page.locator('.block-ba-stage').boundingBox())!;

  await page.touchscreen.tap(stage.x + stage.width * 0.25, stage.y + stage.height * 0.7);
  await expect.poll(position).toBe('25%');

  await page.mouse.move(stage.x + stage.width * 0.5, stage.y + 20);
  await page.mouse.down();
  await page.mouse.move(stage.x + stage.width * 0.8, stage.y + 30, { steps: 4 });
  await page.mouse.up();
  await expect.poll(position).toBe('80%');

  await page.locator('.block-ba-range').focus();
  await page.keyboard.press('ArrowLeft');
  await expect.poll(position).toBe('79%');

  const knob = await page.locator('.block-ba-handle').evaluate(el => getComputedStyle(el, '::after').width);
  expect(parseFloat(knob)).toBeGreaterThanOrEqual(44);
});
