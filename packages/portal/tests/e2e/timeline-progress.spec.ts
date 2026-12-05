import { test, expect } from '@playwright/test';
import { buildCoreBlockRegistry, collectBlockAssets, renderBlocks, type Block } from '@typeroll/shared';

// Render version 26: a timeline with progress "scroll" fills in as the visitor
// scrolls; without scroll-driven animations or with reduced motion it is filled.
const registry = buildCoreBlockRegistry();
const blocks: Block[] = [{ id: 't', type: 'core/timeline', data: { progress: 'scroll', markers: 'number', progress_color: '#00b9ef',
  items: ['Brief', 'Draft', 'Review', 'Publish'].map(title => ({ title, text: `<p>${title} in a few sentences that take some room on a phone.</p>` })) } }];
const FILLED = 'rgb(0, 185, 239)';

async function open(page: import('@playwright/test').Page, reducedMotion: 'reduce' | 'no-preference') {
  await page.emulateMedia({ reducedMotion });
  await page.setViewportSize({ width: 390, height: 700 });
  const css = collectBlockAssets(blocks, registry, { renderVersion: 26 }).css;
  await page.setContent(`<style>body{font:16px/1.5 sans-serif;margin:0;padding:0 1rem}.space{height:900px}${css}</style><div class="space"></div>${renderBlocks(blocks, { registry, renderVersion: 26 })}<div class="space"></div>`);
}
const marker = (page: import('@playwright/test').Page, index: number) => page.locator('.block-timeline-marker').nth(index);
const lineScale = (page: import('@playwright/test').Page, index: number) => page.locator('.block-timeline-item').nth(index).evaluate(el => getComputedStyle(el, '::after').scale);

test('the line and markers fill in as the timeline scrolls past the middle', async ({ page, browserName }) => {
  // Playwright's WebKit build keeps view timelines of the page scroller at 50%
  // whatever the scroll position, so the scroll behaviour is checked elsewhere.
  test.skip(browserName === 'webkit', 'view timelines do not follow the page scroll in Playwright WebKit');
  await open(page, 'no-preference');
  await expect(marker(page, 0)).toHaveText('');
  expect(await marker(page, 0).evaluate(el => getComputedStyle(el, '::before').content)).toBe('counter(timeline-step)');
  const animated = await page.evaluate(() => CSS.supports('animation-timeline: view()'));
  if (!animated) {
    // Without scroll-driven animations the finished state shows.
    await expect(marker(page, 1)).toHaveCSS('background-color', FILLED);
    expect(await lineScale(page, 0)).toMatch(/^(none|1( 1)?)$/);
    return;
  }
  // Below the fold nothing is filled yet.
  await expect(marker(page, 1)).not.toHaveCSS('background-color', FILLED);
  expect(await lineScale(page, 0)).toBe('1 0');
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await expect(marker(page, 3)).toHaveCSS('background-color', FILLED);
  await expect.poll(() => lineScale(page, 2)).toMatch(/^(none|1( 1)?)$/);
});

test('visitors who prefer reduced motion see the timeline filled', async ({ page }) => {
  await open(page, 'reduce');
  for (const index of [0, 3]) await expect(marker(page, index)).toHaveCSS('background-color', FILLED);
  expect(await lineScale(page, 0)).toMatch(/^(none|1( 1)?)$/);
});
