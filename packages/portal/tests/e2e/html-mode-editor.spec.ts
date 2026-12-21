/**
 * The page editor in HTML mode (UX audit F031, P008, I010):
 *   - labelled Slug and Page order fields, every tab label whole
 *   - the block editor's dark panels
 *   - switching to blocks asks in the page, says what happens, and Cancel
 *     changes nothing; confirming is one way (no page goes back to HTML mode)
 *     and keeps the HTML with the page and in its History
 */
import { test, expect } from '@playwright/test';
import { gotoReady, openDetailsGroup } from './helpers/ready';
import { DEFAULT_MAIN, e2eStore } from './helpers/store';

const id = 'html-mode-editor-ux';
const doc = `${DEFAULT_MAIN}/pages/${id}`;
const body = '<h1>Kept HTML</h1>';

test('HTML mode labels its fields, fits its tabs, matches the block editor and asks before switching', async ({ page }, testInfo) => {
  await e2eStore.set(doc, { id, title: 'HTML mode UX', slug: id, path: `/${id}/`, status: 'draft', content_mode: 'html', html_content: body });
  const nativeDialogs: string[] = [];
  page.on('dialog', (dialog) => { nativeDialogs.push(dialog.message()); void dialog.dismiss(); });
  try {
    await page.setViewportSize({ width: 1280, height: 900 });
    await gotoReady(page, `/app/sites/default/pages/${id}`);

    // Every tab label is whole inside the panel.
    const tabs = page.locator('.editor__tabs button');
    const nav = (await page.locator('.editor__tabs').boundingBox())!;
    for (let i = 0; i < await tabs.count(); i++) {
      const tab = tabs.nth(i);
      expect(await tab.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      const box = (await tab.boundingBox())!;
      expect(box.x + box.width).toBeLessThanOrEqual(nav.x + nav.width + 1);
    }

    // The block editor's dark panel.
    const sidebar = page.locator('.editor__sidebar');
    expect(await sidebar.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe('rgb(15, 15, 18)');

    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await expect(page.getByLabel('Slug', { exact: true })).toHaveValue(id);
    const order = page.getByLabel('Page order', { exact: true });
    await expect(order).toHaveAttribute('type', 'number');
    // Page order sits in its own field, under its label rather than glued beside it.
    const label = (await page.locator('label[for="html-page-order"]').boundingBox())!;
    const input = (await order.boundingBox())!;
    expect(input.y).toBeGreaterThanOrEqual(label.y + label.height - 1);
    await page.screenshot({ path: testInfo.outputPath('html-settings.png') });

    // Switching asks in the page and says what happens; Cancel changes nothing.
    let switched = false;
    page.on('request', (request) => { if (request.url().endsWith(`/pages/${id}/mode`)) switched = true; });
    await page.getByRole('button', { name: 'Switch to blocks…' }).click();
    const question = page.getByRole('dialog', { name: 'Stop showing this page’s HTML and switch to blocks?' });
    await expect(question).toBeVisible();
    await expect(question).toContainText('Typeroll does not turn HTML into blocks');
    await expect(question).toContainText('it stays in the page’s History');
    await expect(question).toContainText('Pages cannot be switched back to HTML mode.');
    await expect(question).toContainText('The live website keeps showing the HTML until the next publication.');
    await expect(question.getByRole('button', { name: 'Cancel' })).toBeFocused();
    await page.screenshot({ path: testInfo.outputPath('html-mode-question.png') });
    await question.getByRole('button', { name: 'Cancel' }).click();
    await expect(question).toHaveCount(0);
    expect(switched).toBe(false);
    expect((await e2eStore.read(doc)).content_mode).toBe('html');

    await page.getByRole('button', { name: 'Switch to blocks…' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Switch to blocks' }).click();
    await expect.poll(async () => (await e2eStore.read(doc)).content_mode).toBe('blocks');
    // The page reloads itself in block mode; wait for it so the reload cannot cut into what follows.
    await expect(page.locator('summary', { hasText: 'Address, date and template' })).toBeVisible({ timeout: 15_000 });
    await openDetailsGroup(page, 'Address, date and template');
    // The switch is one way: the block editor offers no way back to HTML mode.
    await expect(page.getByRole('button', { name: /Switch to HTML/ })).toHaveCount(0);
    // The HTML stays with the page, unused.
    expect((await e2eStore.read(doc)).html_content).toBe(body);
    expect(nativeDialogs).toEqual([]);
  } finally {
    await page.goto('about:blank');
    await e2eStore.deleteTree(doc);
  }
});
