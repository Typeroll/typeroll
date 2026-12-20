import { expect, test } from '@playwright/test';

// The shared navigation comes from a provider the test portal does not have. It gets the same element in the page.
const BAR = '<div class="app-shared-nav"><div style="height:48px">Shared bar</div></div>';

test('the shared bar and the menu bar stay in place when a page scrolls on a phone', async ({ page }) => {
  await page.route('**/app/sites/default/pages', async route => {
    if (route.request().resourceType() !== 'document') return route.continue();
    const response = await route.fetch();
    await route.fulfill({ response, body: (await response.text()).replace(/<body[^>]*>/, body => body + BAR) });
  });
  await page.setViewportSize({ width: 390, height: 600 });
  await page.goto('/app/sites/default/pages');
  const bar = page.locator('.app-shared-nav'), menu = page.locator('[data-shell-toggle]').first();
  await expect(bar).toBeVisible();
  await page.addStyleTag({ content: '.app-main { min-height: 2400px }' });
  const top = async (locator: typeof bar) => Math.round((await locator.boundingBox())!.y);
  // 1500 is past one screen height, where a bar held only inside a screen-high body lets go.
  for (const scroll of [0, 20, 400, 1500]) {
    await page.evaluate(y => window.scrollTo(0, y), scroll);
    await expect.poll(() => page.evaluate(() => Math.round(scrollY))).toBe(scroll);
    expect([await top(bar), await top(menu)]).toEqual([0, 48]);
  }
  // The open menu covers the bar.
  await menu.click();
  await expect.poll(() => page.evaluate(() => document.elementFromPoint(40, 20)?.closest('.app-sidebar') !== null)).toBe(true);
  // A wide screen has no status bar to pass through, so the bar scrolls along there.
  await page.setViewportSize({ width: 1280, height: 600 });
  await expect(bar).toHaveCSS('position', 'static');
});
