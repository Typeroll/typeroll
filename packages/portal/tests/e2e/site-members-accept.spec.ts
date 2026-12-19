import { test, expect } from '@playwright/test';
import { authenticatePersona } from './helpers/auth';
import { gotoReady } from './helpers/ready';
import { PORTAL_ORIGIN as origin } from './helpers/store';
import { answerConfirmation } from './helpers/confirm';

// A person without an organization accepts an invitation to one site, works
// there without seeing the organization, and leaves again.
const site = 'e2e-core-site';
const email = 'pending@e2e.typeroll.local';

test('a person without an organization accepts a site invitation, sees only that site and leaves', async ({ page, browser }) => {
  const owner = await browser.newPage();
  await authenticatePersona(owner, 'owner');
  const created = await owner.request.post(`/api/sites/${site}/members/invites`, { headers: { Origin: origin }, data: { email, role: 'editor', send_email: false } });
  expect(created.status()).toBe(201);
  const { invite_url: inviteUrl, invite } = await created.json();

  // Someone else signed in is told the invitation is not theirs.
  const stranger = await browser.newPage();
  await authenticatePersona(stranger, 'outsider');
  await stranger.goto(new URL(inviteUrl).pathname + new URL(inviteUrl).search);
  await expect(stranger.getByRole('alert')).toContainText(`This invitation is for ${email}`);

  await authenticatePersona(page, 'pending');
  await page.goto(new URL(inviteUrl).pathname + new URL(inviteUrl).search);
  await expect(page.getByRole('heading', { name: 'You are invited to Typeroll E2E Core Site' })).toBeVisible();
  await expect(page.getByText('You get access to this site only')).toBeVisible();
  await page.getByRole('button', { name: 'Open Typeroll E2E Core Site' }).click();
  await expect(page).toHaveURL(`${origin}/app/sites/${site}`);

  // The site, without the organization around it.
  const nav = page.getByRole('navigation', { name: 'Main navigation' });
  await expect(page.getByText('Invited · editor')).toBeVisible();
  await expect(nav.getByRole('link', { name: 'Members', exact: true })).toHaveCount(0);
  await expect(nav.getByRole('link', { name: 'Workflows', exact: true })).toHaveCount(0);
  await expect(nav.getByRole('link', { name: 'API keys', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Organization\b/ })).toHaveCount(0);
  expect((await page.request.get(`/api/sites/${site}/pages`)).status()).toBe(200);

  await gotoReady(page, '/app');
  await expect(page.locator(`[data-invited-site="${site}"]`)).toBeVisible();
  await expect(page.locator('[data-invited-site="e2e-core-other-site"]')).toHaveCount(0);

  // The invitation is used once.
  await page.goto(new URL(inviteUrl).pathname + new URL(inviteUrl).search);
  await expect(page.getByRole('heading', { name: 'This invitation has been used' })).toBeVisible();

  // The owner sees the new member and the accepted invitation in the history.
  const listing = await (await owner.request.get(`/api/sites/${site}/members`)).json();
  expect(listing.members.map((member: { email: string }) => member.email)).toContain(email);
  expect(listing.invites.find((item: { id: string }) => item.id === invite.id).state).toBe('used');

  await gotoReady(page, `/app/sites/${site}/settings/people`);
  await expect(page.locator('[data-own-site-access]')).toContainText('Editor');
  await page.getByRole('button', { name: 'Leave this site' }).click();
  await answerConfirmation(page, /Leave/);
  await expect(page).toHaveURL(/\/onboarding/);
  expect((await page.request.get(`/api/sites/${site}/pages`)).status()).toBe(403);
  await owner.close();
  await stranger.close();
});
