import { test, expect } from '@playwright/test';
import { authenticatePersona } from './helpers/auth';
import { gotoReady } from './helpers/ready';

for (const width of [390, 1440]) {
  test(`an empty inventory exposes public URL discovery at ${width}px`, async ({ page }, info) => {
    await authenticatePersona(page, 'owner');
    await page.setViewportSize({ width, height: 900 });
    await page.route('**/api/sites/e2e-core-site/migration-urls/discover', async route => {
      expect(route.request().postDataJSON()).toEqual({ source_origin: 'https://source.example' });
      await route.fulfill({ json: {
        added: 1,
        discovery: { coverage: 'Public URLs only.', truncated: false, warnings: [] },
        coverage: {
          urls: [{ id: 'old-guide', path: '/old-guide', status: 'unhandled', sources: ['wp_rest'] }],
          summary: { total: 1, migrated: 0, redirected: 0, excluded: 0, unhandled: 1, matched_draft: 0 },
        },
      } });
    });
    await gotoReady(page, '/app/sites/e2e-core-site/migration');
    await expect(page.getByText('No URLs inventoried yet.')).toBeVisible();
    await page.getByText('Discover public WordPress URLs', { exact: true }).click();
    const button = page.getByRole('button', { name: 'Discover URLs', exact: true });
    await expect(button).toBeDisabled();
    await page.getByLabel('Source website').fill('https://source.example');
    await button.click();
    await expect(page.getByRole('status')).toContainText('Added 1 URLs.');
    await expect(page.getByRole('cell', { name: '/old-guide', exact: true })).toBeVisible();
    await expect(page.getByText('No URLs inventoried yet.')).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
    const recompute = await page.getByRole('button', { name: 'Recompute' }).boundingBox();
    expect(recompute!.x + recompute!.width).toBeLessThanOrEqual(width);
    await expect(page.getByRole('region', { name: 'Migration URL inventory' })).toHaveCSS('overflow-x', 'auto');
    await page.screenshot({ path: info.outputPath(`migration-discovery-${width}.png`), fullPage: true });
  });
}

test('a redirect is added in the row, with the refusal shown there', async ({ page }, info) => {
  await authenticatePersona(page, 'owner');
  await page.setViewportSize({ width: 390, height: 844 });
  const url = (status: string) => ({ id: 'old-guide', path: '/old-guide', status, sources: ['wp_rest'], ...(status === 'redirected' ? { target: '/guide' } : {}) });
  const coverage = (status: string) => ({ urls: [url(status)], summary: { total: 1, migrated: 0, redirected: status === 'redirected' ? 1 : 0, excluded: 0, unhandled: status === 'unhandled' ? 1 : 0, matched_draft: 0 } });
  let status = 'unhandled';
  const posts: string[] = [];
  await page.route('**/api/sites/e2e-core-site/migration-urls', route => route.fulfill({ json: coverage(status) }));
  await page.route('**/api/sites/e2e-core-site/redirects', async route => {
    posts.push(route.request().postData() ?? '');
    if (posts.length === 1) return route.fulfill({ status: 400, contentType: 'text/plain', body: 'This redirect would loop.' });
    status = 'redirected';
    return route.fulfill({ status: 200, body: '' });
  });
  await page.goto('/app/sites/e2e-core-site/migration');
  await page.locator('astro-island:not([ssr]) .migration-table').waitFor();
  await page.getByRole('button', { name: 'Recompute' }).click();
  const open = page.getByRole('button', { name: 'Add redirect' });
  await open.click();
  const input = page.getByLabel('Redirect /old-guide to');
  await expect(input).toBeFocused();
  // The table scrolls sideways; the form does not.
  const box = (await page.locator('.redirect-form').boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(input).toHaveCount(0);
  await expect(open).toBeFocused();
  await open.click();
  await input.fill('guide');
  await page.getByRole('button', { name: 'Save redirect' }).click();
  await expect(page.getByRole('alert')).toContainText('Enter a path that starts with /');
  expect(posts).toHaveLength(0);
  await input.fill('/guide');
  await input.press('Enter');
  await expect(page.getByRole('alert')).toHaveText('This redirect would loop.');
  await page.setViewportSize({ width: 390, height: 430 });
  await page.screenshot({ path: info.outputPath('redirect-row-keyboard.png') });
  await input.press('Enter');
  await expect(page.getByRole('status').filter({ hasText: '/old-guide now redirects to /guide.' })).toBeVisible();
  await expect(page.locator('.redirect-form')).toHaveCount(0);
});
