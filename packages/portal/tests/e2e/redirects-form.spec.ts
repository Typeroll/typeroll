/** The Redirects page keeps the person on the page: refusals next to the form, Undo after Delete. */
import { test, expect } from '@playwright/test';
import { gotoReady } from './helpers/ready';

test('a redirect loop is refused next to the form and a deleted rule can be restored', async ({ page }, info) => {
  const suffix = Date.now().toString(36);
  const [lunch, meny] = [`/e2e-lunch-${suffix}`, `/e2e-meny-${suffix}`];
  await gotoReady(page, '/app/sites/default/redirects');
  const form = page.locator('[data-redirect-form]');
  const add = async (from: string, to: string) => {
    await form.getByLabel('From').fill(from);
    await form.getByLabel('To').fill(to);
    await form.getByRole('button', { name: 'Add' }).click();
    await page.waitForLoadState('domcontentloaded');
  };

  await add(lunch, meny);
  await expect(page).toHaveURL(/\/app\/sites\/default\/redirects\?/);
  await expect(page.locator('[data-redirects-outcome]')).toContainText(`Redirect added: ${lunch} → ${meny}`);

  await add(meny, lunch);
  // Still on the Redirects page, not the API's plain-text answer.
  await expect(page).toHaveURL(/\/app\/sites\/default\/redirects\?/);
  await expect(page.getByRole('heading', { name: 'Redirects', level: 1 })).toBeVisible();
  const alert = form.getByRole('alert');
  await expect(alert).toHaveText('This redirect was not added: this rule creates a redirect loop.');
  await expect(form.getByLabel('From')).toHaveValue(meny);
  await expect(form.getByLabel('To')).toHaveValue(lunch);
  await expect(form.getByLabel('From')).toHaveAttribute('aria-invalid', 'true');
  await page.screenshot({ path: info.outputPath('loop-refused.png') });

  const row = page.locator('tr', { hasText: lunch });
  await row.getByRole('button', { name: `Delete redirect from ${lunch}` }).click();
  const outcome = page.locator('[data-redirects-outcome]');
  await expect(outcome).toContainText(`Redirect deleted: ${lunch} → ${meny}`);
  await expect(page.locator('tr', { hasText: lunch })).toHaveCount(0);
  await outcome.getByRole('button', { name: 'Undo' }).click();
  await expect(page.locator('[data-redirects-outcome]')).toContainText(`Redirect added: ${lunch} → ${meny}`);
  await expect(page.locator('tr', { hasText: lunch })).toHaveCount(1);

  // Clean up.
  await page.locator('tr', { hasText: lunch }).getByRole('button', { name: `Delete redirect from ${lunch}` }).click();
  await expect(page.locator('tr', { hasText: lunch })).toHaveCount(0);
});

test('a client that is not a page navigation still gets the plain 400 answer', async ({ page }) => {
  await gotoReady(page, '/app/sites/default/redirects');
  const origin = new URL(page.url()).origin;
  const response = await page.request.post('/api/sites/default/redirects', { form: { from_path: '/same', to_path: '/same' },
    headers: { accept: 'application/json', origin, 'sec-fetch-mode': 'cors' }, maxRedirects: 0 });
  expect(response.status()).toBe(400);
});
