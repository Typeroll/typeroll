import { test, expect } from '@playwright/test';
import { authenticatePersona } from './helpers/auth';
import { gotoReady } from './helpers/ready';

// An owner reads what transferring a site would do: an unknown receiving
// Organization is a blocker and nothing can be proposed. The Site transfers
// page lists the organization's transfers. Nothing is changed.
const site = 'e2e-core-site';

test('an owner reviews a site transfer from Site settings and sees the blockers', async ({ page }) => {
  await authenticatePersona(page, 'owner');
  await gotoReady(page, `/app/sites/${site}/settings?section=advanced`);
  const card = page.locator('[data-site-transfer]');
  await expect(card.getByRole('heading', { name: 'Transfer this site' })).toBeVisible();
  await card.getByLabel('Receiving Organization id').fill('no-such-organization-e2e');
  await card.getByRole('button', { name: 'Transfer this site…' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: 'Resolve first' })).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Propose transfer' })).toBeDisabled();
  await dialog.getByRole('button', { name: 'Close' }).click();

  await gotoReady(page, '/app/settings/transfers');
  await expect(page.getByRole('heading', { name: 'Site transfers', level: 1 })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
