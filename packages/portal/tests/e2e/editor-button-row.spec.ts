import { test, expect, type Page } from '@playwright/test';
import { gotoReady } from './helpers/ready';
import { DEFAULT_MAIN, e2eStore, PORTAL_ORIGIN } from './helpers/store';

// A button added after another one stands under it; the editor offers to put them side by side.
const id = 'editor-button-row';
const pageFile = `${DEFAULT_MAIN}/pages/${id}`;

test.beforeEach(async () => {
  await e2eStore.set(pageFile, { id, title: 'Buttons', slug: id, path: `/${id}/`, status: 'draft', content_mode: 'blocks', blocks: [
    { id: 'intro', type: 'core/prose', data: { html: '<p>Contact the board</p>' } },
    { id: 'first', type: 'core/button', data: { label: 'First button', href: '/a/' } },
  ] });
});
test.afterEach(async ({ page }) => {
  await page.request.delete(`/api/sites/default/working-copy/page/${id}`, { headers: { Origin: PORTAL_ORIGIN } });
  await e2eStore.deleteTree(pageFile);
});

const blocksOf = async (page: Page) => ((await (await page.request.get(`/api/sites/default/working-copy/page/${id}`)).json()).working_copy?.fields?.blocks ?? []) as Array<{ id: string; type: string; data: Record<string, unknown>; children?: Array<{ id: string }> }>;
const types = async (page: Page) => (await blocksOf(page)).map(block => block.type);
const row = { data: { direction: 'row', wrap: 'wrap', gap: 'md' }, children: [{ id: 'first' }, {}] };

test('a second button is offered a row, and Undo takes it back', async ({ page }) => {
  await gotoReady(page, `/app/sites/default/pages/${id}`);
  const preview = page.frameLocator('iframe[title="Preview"]'), notice = page.locator('.block-editor__clip-notice');
  await preview.getByText('First button').click();
  await preview.locator('body').press('ControlOrMeta+d');
  await expect(notice).toContainText('The two buttons stand under each other.');
  await notice.getByRole('button', { name: 'Put them side by side' }).click();
  await expect.poll(() => types(page)).toEqual(['core/prose', 'core/container']);
  expect((await blocksOf(page))[1]).toMatchObject(row);
  await expect(notice).toHaveCount(0);
  await expect.poll(async () => {
    const [a, b] = await Promise.all([0, 1].map(index => preview.getByRole('link', { name: 'First button' }).nth(index).boundingBox()));
    return !!a && !!b && Math.abs(a.y - b.y) < 2 && b.x >= a.x + a.width;
  }).toBe(true);
  await page.getByRole('button', { name: /^Undo/ }).first().click();
  await expect.poll(() => types(page)).toEqual(['core/prose', 'core/button', 'core/button']);
});

test.describe('on a phone', () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });
  test('the offer after adding from the library is within the screen', async ({ page }, info) => {
    await gotoReady(page, `/app/sites/default/pages/${id}`);
    const panels = page.getByRole('navigation', { name: 'Editor panels' });
    await panels.getByRole('button', { name: 'Content', exact: true }).tap();
    await page.getByRole('button', { name: 'Add', exact: true }).tap();
    await page.getByRole('button', { name: 'Button', exact: true }).tap();
    const offer = page.locator('.block-editor__clip-notice').getByRole('button', { name: 'Put them side by side' });
    await expect(offer).toBeVisible();
    const box = (await offer.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(390);
    await page.screenshot({ path: info.outputPath('offer-390.png') });
    await offer.tap();
    await expect.poll(() => types(page)).toEqual(['core/prose', 'core/container']);
    expect((await blocksOf(page))[1]).toMatchObject(row);
  });
});
