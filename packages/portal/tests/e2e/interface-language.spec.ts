import { test, expect } from '@playwright/test';
import { gotoReady } from './helpers/ready';

const pages = '/app/sites/default/pages';

test('the portal follows the browser language until the person chooses one, and keeps the choice', async ({ page, browser }, info) => {
  // A browser that asks for German, before any choice is stored.
  const german = await browser.newContext({ locale: 'de-DE' });
  const germanPage = await german.newPage();
  await gotoReady(germanPage, pages);
  await expect(germanPage.locator('html')).toHaveAttribute('lang', 'de');
  await expect(germanPage.getByRole('navigation', { name: 'Hauptnavigation' }).getByRole('link', { name: 'Seiten', exact: true })).toBeVisible();
  await german.close();

  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoReady(page, pages);
  // The other specs read English: a failure below must not leave the person on Swedish.
  try {
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  const choice = page.getByRole('combobox', { name: 'Language' });
  await expect(choice).toHaveValue('en');
  await expect(choice.getByRole('option')).toHaveText(['English', 'Svenska', 'Español', 'Deutsch', 'Français', 'Nederlands']);

  await Promise.all([page.waitForEvent('load'), choice.selectOption('sv')]);
  await expect(page.locator('html')).toHaveAttribute('lang', 'sv');
  const nav = page.getByRole('navigation', { name: 'Huvudnavigering' });
  await expect(nav.getByRole('group', { name: 'Innehåll', exact: true }).getByRole('link', { name: 'Sidor', exact: true })).toHaveAttribute('aria-current', 'page');
  await expect(nav.getByRole('group', { name: 'Administration', exact: true }).getByRole('link', { name: 'Sajtinställningar', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Logga ut' })).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Språk' })).toHaveValue('sv');
  await page.screenshot({ path: info.outputPath('sidebar-sv.png') });

  // The choice belongs to the person: a browser without the cookie, asking for German, still reads Swedish.
  const other = await browser.newContext({ locale: 'de-DE' });
  const otherPage = await other.newPage();
  await gotoReady(otherPage, pages);
  await expect(otherPage.locator('html')).toHaveAttribute('lang', 'sv');
  await other.close();

  // Back to English, which the other specs read.
  await Promise.all([page.waitForEvent('load'), page.getByRole('combobox', { name: 'Språk' }).selectOption('en')]);
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(page.getByRole('navigation', { name: 'Main navigation' })).toBeVisible();
  } finally {
    // Without an Origin the portal refuses the write (CSRF), and the persona would stay in Swedish.
    const restored = await page.request.post('/api/account/language', { data: { language: 'en' }, headers: { Origin: new URL(page.url()).origin } });
    expect(restored.ok(), `restore language: ${restored.status()}`).toBe(true);
  }
});
