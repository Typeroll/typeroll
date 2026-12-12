import { test, expect, type Page } from '@playwright/test';
import { authenticatePersona } from './helpers/auth';
import { gotoReady } from './helpers/ready';

// Changing the Hosting Group of a published site opens the guided hosting
// migration. Its card follows the publishing cards: one sentence, one button,
// the technical text collapsed. Synthetic responses only; nothing moves.
const site = 'e2e-core-site';
const groups = { selected: { id: 'default', name: 'Default' }, groups: [{ id: 'default', name: 'Default' }, { id: 'group-b', name: 'Customer B' }] };
const ready = { migration: null, next_action: 'start', next_step: 'Start the migration (start with hosting_group_id and mode dns_switch).',
  check: { ready: true, mode: 'dns_switch', suggested_mode: 'dns_switch', blockers: [], warnings: [], steps: ['Copy the live output', 'Approve the switch', 'Remove the old project'] } };
const live = { next_action: 'cleanup', next_step: 'Remove the old project (cleanup with confirm_live_domains: true).', rollback_available: true, finish_available: true, cancel_available: false,
  migration: { id: 'm1', state: 'live', mode: 'dns_switch', error: null, source: { website_host: 'www.example.com' }, target: { hosting_group_id: 'group-b', project: 'newproj' },
    copy: { unique: 4, cursor: 4 }, zone: null, warnings: [], leftovers: [], after_activation: [],
    proof: { checked_at: '2026-12-12T10:00:00Z', ok: true, items: [{ id: 'dns', ok: true, required: true, message: 'DNS points at newproj.pages.dev.' }] } } };

async function stub(page: Page, migration: () => unknown) {
  await page.route(`**/api/sites/${site}/publishing/hosting-group`, route => route.request().method() === 'PUT'
    ? route.fulfill({ status: 409, json: { error: 'This site is published, so it moves through a hosting migration.', code: 'hosting_migration_required' } })
    : route.fulfill({ json: groups }));
  await page.route(`**/api/sites/${site}/publishing/hosting-migration**`, route => route.fulfill({ json: migration() }));
}
const card = (page: Page) => page.getByLabel('Hosting migration');
/** Buttons outside the collapsed Other options and Details. */
const visibleButtons = (page: Page) => card(page).locator('button:not(details button)');

test('a published site moves through the migration card: one sentence, one button, details collapsed', async ({ page }) => {
  let view: unknown = { migration: null, next_action: 'check', next_step: 'Choose the target Hosting Group.' };
  await stub(page, () => view);
  await authenticatePersona(page, 'owner');
  await gotoReady(page, `/app/sites/${site}/settings?section=publishing`);
  await page.getByLabel('Hosting Group').selectOption('group-b');
  view = ready;
  await page.getByRole('button', { name: 'Change Hosting Group' }).click();

  await expect(card(page).getByRole('heading', { name: 'Move this site to another hosting account' })).toBeVisible();
  await expect(card(page).locator('[data-hosting-migration-summary]')).toHaveText('Typeroll copies the live site to the new account first; nothing changes for visitors until you approve the move.');
  await expect(visibleButtons(page)).toHaveText(['Start copying']);
  await expect(card(page).getByText('start with hosting_group_id')).toBeHidden();
  await card(page).getByText('Details', { exact: true }).click();
  await expect(card(page).getByText('Copy the live output')).toBeVisible();

  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
});

test('a live migration offers cleanup after approval and keeps rollback and finish under Other options', async ({ page }) => {
  await stub(page, () => live);
  await authenticatePersona(page, 'owner');
  await gotoReady(page, `/app/sites/${site}/settings?section=publishing`);
  await expect(card(page).locator('[data-hosting-migration-summary]')).toHaveText('The new account serves the site; remove the old project when you are satisfied.');
  await expect(visibleButtons(page)).toHaveText(['Remove the old project']);
  await expect(card(page).getByRole('button', { name: 'Remove the old project' })).toBeDisabled();
  await card(page).getByLabel('I approve this change to the published site.').check();
  await expect(card(page).getByRole('button', { name: 'Remove the old project' })).toBeEnabled();
  await expect(card(page).getByRole('button', { name: 'Roll back' })).toBeHidden();
  await card(page).getByText('Other options', { exact: true }).click();
  await expect(card(page).getByRole('button', { name: 'Roll back' })).toBeVisible();
  await expect(card(page).getByRole('button', { name: 'Finish' })).toBeVisible();
  await expect(card(page).getByText('DNS points at newproj.pages.dev.')).toBeHidden();
});
