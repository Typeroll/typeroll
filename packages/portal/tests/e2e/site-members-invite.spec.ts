import { test, expect, type Page } from '@playwright/test';
import { authenticatePersona } from './helpers/auth';
import { gotoReady } from './helpers/ready';
import { PORTAL_ORIGIN as origin } from './helpers/store';

// An owner of the site's organization invites a person to one site, sees the
// seeded site members, withdraws the invitation and reads the access history.
const site = 'e2e-core-site';
const people = `/app/sites/${site}/settings/people`;
const invitee = (info: { project: { name: string } }) => `invitee-${info.project.name}@e2e.typeroll.local`;

async function withdrawOpenInvites(page: Page, email: string) {
  const listing = await page.request.get(`/api/sites/${site}/members`);
  const { invites } = await listing.json() as { invites: Array<{ id: string; email: string; state: string }> };
  for (const invite of invites.filter(item => item.email === email && item.state === 'active')) {
    await page.request.delete(`/api/sites/${site}/members/invites/${invite.id}`, { headers: { Origin: origin } });
  }
}

test('an owner invites a person to one site from Site settings, then withdraws the invitation', async ({ page }, info) => {
  await authenticatePersona(page, 'owner');
  const email = invitee(info);
  await withdrawOpenInvites(page, email);

  await gotoReady(page, `/app/sites/${site}/settings?section=access`);
  await page.locator('[data-site-people-card]').getByRole('link', { name: 'Manage people →' }).click();
  await expect(page).toHaveURL(`${origin}${people}`);
  await expect(page.getByRole('heading', { name: 'People', level: 1 })).toBeVisible();

  // The Site's menu leads here too, and marks only this link.
  const website = page.getByRole('navigation', { name: 'Main navigation' }).getByRole('group', { name: 'Website', exact: true });
  await expect(website.getByRole('link', { name: 'People', exact: true })).toHaveAttribute('href', people);
  await expect(website.locator('[aria-current="page"]')).toHaveText(['People']);

  // The seeded site members are listed with their role.
  await expect(page.locator('[data-site-member="site_editor@e2e.typeroll.local"]')).toBeVisible();
  await expect(page.getByLabel('Role for site_editor@e2e.typeroll.local')).toHaveValue('editor');

  await page.getByLabel('Email address').fill(email);
  await page.getByLabel('Role', { exact: true }).selectOption('viewer');
  await page.locator('#site-invite-publish').check();
  await page.getByLabel('Email the invitation').uncheck();
  await page.getByRole('button', { name: 'Invite', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: `Invitation for ${email} is ready.` })).toBeVisible();
  await expect(page.locator('[data-site-invite-url]')).toHaveValue(/\/join\/site\?invite=/);
  const row = page.locator(`[data-site-invite="${email}"]`);
  await expect(row).toContainText('Viewer · Publish');

  // The same address cannot be invited twice while the invitation is open.
  await page.getByLabel('Email address').fill(email);
  await page.getByRole('button', { name: 'Invite', exact: true }).click();
  await expect(page.getByRole('alert')).toBeVisible();

  await row.getByRole('button', { name: 'Withdraw' }).click();
  await expect(row).toContainText('Withdrawn');

  await page.reload();
  const history = page.getByRole('region', { name: 'Access history' });
  await expect(history.getByText('Invite withdrawn').first()).toBeVisible();

  // The organization overview lists the people with site access.
  await gotoReady(page, '/app/settings/people');
  await expect(page.locator('[data-org-site-person="site_editor@e2e.typeroll.local"]')).toContainText('Typeroll E2E Core Site');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('an organization editor cannot see or manage a site\'s people @server', async ({ page }) => {
  await authenticatePersona(page, 'editor');
  expect((await page.request.get(`/api/sites/${site}/members`)).status()).toBe(403);
  const invite = await page.request.post(`/api/sites/${site}/members/invites`, { headers: { Origin: origin }, data: { email: 'nobody@e2e.typeroll.local' } });
  expect(invite.status()).toBe(403);
  expect((await invite.json()).code).toBe('site_member_permission');
});
