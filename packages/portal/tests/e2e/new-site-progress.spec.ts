/**
 * Creating a site (UX audit F004): while the server creates it, the form
 * stays on screen with a disabled "Creating your site…" button and a status
 * line, instead of a blank app. Playwright waits for a pending navigation
 * before it reads the page, so the test stops this submission after the
 * page's own handler has run and reads the state then; no site is created.
 */
import { test, expect } from '@playwright/test';
import { gotoReady } from './helpers/ready';

test('Create site shows progress and refuses a second submission while the site is created', async ({ page }, testInfo) => {
  let posts = 0;
  await page.route('**/api/sites/create', async (route) => { posts++; await route.abort(); });

  await gotoReady(page, '/app/sites/new');
  const form = page.locator('form[action="/api/sites/create"]:not(#demo)');
  await form.getByLabel('Site name').fill('Progress check');
  // Registered after the page's handler, so it sees the busy state, then keeps the page here.
  await form.evaluate((element: HTMLFormElement) => {
    const stop = (event: Event) => event.preventDefault();
    (window as unknown as { stopSubmit: typeof stop }).stopSubmit = stop;
    element.addEventListener('submit', stop);
  });
  await form.getByRole('button', { name: 'Create site' }).click();

  const button = form.getByRole('button', { name: 'Creating your site…' });
  await expect(button).toBeDisabled();
  await expect(form).toHaveAttribute('aria-busy', 'true');
  await expect(form.getByRole('status')).toContainText('Creating your site. This takes a few seconds');
  await expect(form.getByLabel('Site name')).toHaveValue('Progress check');
  await page.screenshot({ path: testInfo.outputPath('creating.png'), fullPage: true });
  // A second submission (Enter in a field) is refused by the page while the first runs.
  expect(await form.evaluate((element: HTMLFormElement) => {
    element.removeEventListener('submit', (window as unknown as { stopSubmit: (event: Event) => void }).stopSubmit);
    let refused = false;
    element.addEventListener('submit', (event) => { refused = event.defaultPrevented; }, { once: true });
    element.requestSubmit();
    return refused;
  })).toBe(true);
  expect(posts).toBe(0);
});

test('the new site page keeps touch targets at 44px', async ({ page }) => {
  await gotoReady(page, '/app/sites/new');
  for (const control of await page.locator('.ns-grid .field select, .ns-grid .field input:not([type="file"]), .ns-grid .btn').all()) {
    if (!(await control.isVisible())) continue;
    expect((await control.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  }
});
