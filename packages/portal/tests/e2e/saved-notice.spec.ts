/** After a save: when visitors see it, and the choice to publish now or go on editing. */
import { test, expect } from '@playwright/test';
import { waitForHydration } from './helpers/ready';

const READY = { ready: true, mode: 'hosted', required: [] };

test('a saved page offers Publish now and Make more changes', async ({ page }, info) => {
  // The fixture site has no publishing setup; the publication itself is not under test.
  await page.route('**/api/sites/default/publishing*', route => route.fulfill({ json: READY }));
  const deploys: unknown[] = [];
  await page.route('**/api/sites/default/deploy', async route => {
    if (route.request().method() !== 'POST') return route.continue();
    deploys.push(route.request().postDataJSON());
    await route.fulfill({ json: { jobId: 'e2e' } });
  });
  let status = 'running';
  await page.route('**/api/sites/default/deploys/e2e', route => route.fulfill({ json: { id: 'e2e', status } }));
  // Publishing asks in the page, never with a browser dialog.
  page.on('dialog', dialog => { throw new Error(`unexpected browser dialog: ${dialog.message()}`); });

  await page.goto('/app/sites/default/pages/home');
  await expect(page.getByLabel('Page title', { exact: true })).toBeVisible();
  await waitForHydration(page);
  const save = async (title: string) => {
    await page.getByLabel('Page title', { exact: true }).fill(title);
    await expect(page.locator('text=/Unsaved changes/i').first()).toBeVisible({ timeout: 10_000 });
    await page.locator('.pmenu__trigger').click();
    await page.locator('.pmenu__panel').getByRole('button', { name: /^Save/ }).click();
    await expect(page.getByText('All changes saved', { exact: true })).toBeVisible();
    // The notice waits while the Publish menu is open, so it never covers the menu's rows.
    await expect(page.getByRole('region', { name: 'Saved changes' })).toBeHidden();
    await page.keyboard.press('Escape');
  };
  const notice = page.getByRole('region', { name: 'Saved changes' });

  await save(`Notice ${Date.now()}`);
  await expect(notice).toContainText('Waits until the site is published');
  await page.screenshot({ path: info.outputPath('saved.png') });
  await notice.getByRole('button', { name: 'Make more changes' }).click();
  await expect(notice).toHaveCount(0);
  expect(deploys).toEqual([]);

  await save(`Notice again ${Date.now()}`);
  await notice.getByRole('button', { name: 'Publish now' }).click();
  const question = page.getByRole('dialog', { name: 'Publish the site?' });
  await expect(question).toBeVisible();
  await expect(question).toContainText('You can keep working meanwhile');
  await page.screenshot({ path: info.outputPath('confirm.png') });
  expect(deploys).toEqual([]);
  await question.getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(question).toHaveCount(0);
  await expect(notice).toContainText('You can keep working.');
  await expect(notice.getByRole('link', { name: 'Follow it on Overview' })).toHaveAttribute('href', '/app/sites/default');
  expect(deploys).toHaveLength(1);
  status = 'succeeded';
  await expect(notice).toContainText('Published.', { timeout: 10_000 });
  await page.screenshot({ path: info.outputPath('published.png') });
});

test('a status change saves the unsaved edits with it', async ({ page }) => {
  await page.route('**/api/sites/default/publishing*', route => route.fulfill({ json: READY }));
  await page.goto('/app/sites/default/pages/home');
  await expect(page.getByLabel('Page title', { exact: true })).toBeVisible();
  await waitForHydration(page);
  const title = `Status save ${Date.now()}`;
  await page.getByLabel('Page title', { exact: true }).fill(title);
  await expect(page.locator('text=/Unsaved changes/i').first()).toBeVisible({ timeout: 10_000 });
  await page.locator('.pmenu__trigger').click();
  const status = page.getByRole('combobox', { name: 'Visibility' });
  await status.selectOption('unlisted');
  // The notice is there, waiting until the Publish menu closes.
  await expect(page.locator('section.saved-notice')).toBeAttached();
  await expect(page.locator('section.saved-notice')).toBeHidden();
  await expect(page.locator('text=/Unsaved changes/i')).toHaveCount(0);
  const saved = await page.request.get('/api/sites/default/pages/home');
  expect(await saved.json()).toMatchObject({ title, status: 'unlisted' });
  // Leave the fixture as it was for the other specs.
  await status.selectOption('published');
  await expect(status.locator('option:checked')).toHaveText('Visible');
});

test('the notice fits a phone', async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await page.route('**/api/sites/default/publishing*', route => route.fulfill({ json: READY }));
  await page.goto('/app/sites/default/redirects?saved=1');
  const notice = page.getByRole('region', { name: 'Saved changes' });
  await expect(notice.getByRole('button', { name: 'Publish now' })).toBeEnabled();
  const box = (await notice.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  for (const name of ['Publish now', 'Make more changes']) expect((await notice.getByRole('button', { name }).boundingBox())!.height).toBeGreaterThanOrEqual(44);
  // A compact bar (UX audit P007): far less than a third of the screen, buttons side by side.
  expect(box.height).toBeLessThanOrEqual(160);
  const [publish, more] = await Promise.all(['Publish now', 'Make more changes'].map(name => notice.getByRole('button', { name }).boundingBox()));
  expect(Math.abs(publish!.y - more!.y)).toBeLessThan(2);
  await expect(notice.getByRole('status')).toBeAttached();
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  const last = (await page.locator('.card').last().boundingBox())!;
  expect(last.y + last.height, 'the last card scrolls clear of the notice').toBeLessThanOrEqual(box.y);
  await page.screenshot({ path: info.outputPath('phone.png') });
});
