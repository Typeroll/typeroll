import { test, expect } from '@playwright/test';
import { authenticatePersona } from './helpers/auth';
import { gotoReady } from './helpers/ready';
import { PORTAL_ORIGIN as origin, e2eStore } from './helpers/store';
import type { Page } from '@playwright/test';

// The switcher is a menu: nothing changes until an organization is picked in it.
const switcher = (page: Page) => page.getByRole('button', { name: /^Organization\b/ });
async function switchOrganization(page: Page, name: string) {
  await switcher(page).click();
  await page.getByRole('listbox', { name: 'Organizations', exact: true }).getByRole('option', { name, exact: true }).click();
  await expect(page).toHaveURL(`${origin}/app`);
  await expect(switcher(page)).toContainText(name);
}

test('creates another organization, switches back on desktop and mobile, and rejects cross-organization access', async ({ page }, testInfo) => {
  await authenticatePersona(page, 'owner');
  await page.goto('/app');
  expect((await page.request.get('/api/sites/e2e-core-site/pages')).status()).toBe(200);
  await switcher(page).click();
  await page.getByRole('link', { name: 'Create or join organization' }).click();
  // Onboarding offers create or paste-a-code only; no list of the person's own organizations.
  await expect(page.getByRole('link', { name: 'Back to dashboard', exact: true })).toBeVisible();
  await expect(switcher(page)).toHaveCount(0);
  await page.getByLabel('Organization name', { exact: true }).fill('Browser Customer');
  await page.getByRole('button', { name: 'Create organization', exact: true }).last().click();
  await expect(page).toHaveURL(`${origin}/app`);
  await expect(switcher(page)).toContainText('Browser Customer');
  const listing = await page.request.get('/api/orgs');
  expect(listing.headers()['cache-control']).toBe('no-store');
  expect((await listing.json()).organizations.map((org: { id: string }) => org.id)).toEqual(['browser-customer', 'e2e-core']);
  expect((await page.request.get('/api/sites/e2e-core-site/pages')).status()).toBe(404);
  expect((await page.request.post('/api/orgs/switch', { headers: { Origin: origin }, data: { orgId: 'e2e-outsider' } })).status()).toBe(404);
  expect((await page.request.post('/api/orgs/switch', { headers: { Origin: 'https://attacker.invalid' }, data: { orgId: 'e2e-core' } })).status()).toBe(403);
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.reload();
    if (width < 768) await page.getByRole('button', { name: 'Open navigation', exact: true }).click();
    await switchOrganization(page, 'Typeroll E2E Core');
    await expect(page.getByRole('status').filter({ hasText: 'Switched to Typeroll E2E Core.' })).toBeVisible();
    expect((await page.request.get('/api/orgs/publishing')).status()).toBe(200);
    if (width < 768) await page.getByRole('button', { name: 'Open navigation', exact: true }).click();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`organization-switcher-${width}.png`), animations: 'disabled' });
    await switchOrganization(page, 'Browser Customer');
  }
});

test('an existing owner joins as editor, keeps their first membership, and loses revoked access', async ({ page, browser }) => {
  const customer = await browser.newPage();
  await authenticatePersona(customer, 'outsider');
  const invite = await customer.request.post('/api/orgs/invite/generate', { headers: { Origin: origin }, data: {} });
  expect(invite.status()).toBe(200);
  const { inviteUrl } = await invite.json();
  const invitePath = new URL(inviteUrl).pathname + new URL(inviteUrl).search;
  expect(new URL(inviteUrl).pathname).toBe('/join/organization');
  await authenticatePersona(page, 'owner');
  // An invite bound to another address names it and offers no Join button.
  const bound = await customer.request.post('/api/orgs/invite/generate', { headers: { Origin: origin }, data: { email: 'someone-else@e2e.typeroll.local', role: 'builder' } });
  expect(bound.status()).toBe(200);
  const boundUrl = new URL((await bound.json()).inviteUrl);
  const boundResponse = await page.goto(boundUrl.pathname + boundUrl.search);
  expect(boundResponse!.headers()['cache-control']).toBe('no-store');
  // The page's own sign-out form needs its origin; no other site gets the address.
  expect(boundResponse!.headers()['referrer-policy']).toBe('same-origin');
  await expect(page.getByText('Builder', { exact: true })).toBeVisible();
  await expect(page.getByRole('alert')).toContainText('This invitation is for someone-else@e2e.typeroll.local');
  await expect(page.getByRole('button', { name: 'Join organization', exact: true })).toHaveCount(0);
  // Links from before the invitation page still open it.
  await page.goto(invitePath.replace('/join/organization', '/onboarding'));
  await expect(page).toHaveURL(`${origin}${invitePath}`);
  await expect(page.getByRole('heading', { name: 'You are invited to join Typeroll E2E Outsider' })).toBeVisible();
  await expect(page.getByText('Editor', { exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Not now, back to Typeroll', exact: true })).toHaveAttribute('href', '/app');
  await expect(switcher(page)).toHaveCount(0);
  expect(await e2eStore.get('organizations/e2e-outsider/members/typeroll-e2e-owner')).toBeNull();
  await page.getByRole('button', { name: 'Join organization', exact: true }).click();
  await expect(page).toHaveURL(`${origin}/app`);
  expect((await page.request.get('/api/orgs/publishing')).status()).toBe(403);
  expect((await page.request.get('/api/orgs')).status()).toBe(200);
  const membership = 'organizations/e2e-outsider/members/typeroll-e2e-owner';
  expect(await e2eStore.get(membership)).not.toBeNull();
  await e2eStore.delete(membership);
  expect((await page.request.get('/api/orgs/publishing')).status()).toBe(403);
  await page.goto('/app');
  await expect(page).toHaveURL(`${origin}/onboarding`);
  // Without the removed organization, onboarding offers the ones the person still belongs to.
  await page.getByRole('button', { name: 'Open Typeroll E2E Core', exact: true }).click();
  await expect(page).toHaveURL(`${origin}/app`);
  await expect(switcher(page)).toContainText('Typeroll E2E Core');
  await customer.close();
});

test('a new account recovers its organization after logout and a fresh login without organization claims', async ({ page }) => {
  try {
    await authenticatePersona(page, 'pending');
    await page.goto('/app');
    await expect(page).toHaveURL(`${origin}/onboarding`);
    await page.getByLabel('Organization name', { exact: true }).fill('First Organization');
    await page.getByRole('button', { name: 'Create organization', exact: true }).last().click();
    await expect(page).toHaveURL(`${origin}/app`);
    await expect(switcher(page)).toContainText('First Organization');
    await page.request.post('/api/auth/logout', { headers: { Origin: origin } });
    expect((await page.context().cookies()).some(cookie => cookie.name === 'typeroll_organization')).toBe(false);
    await authenticatePersona(page, 'pending');
    await page.goto('/app');
    await expect(page).toHaveURL(`${origin}/app`);
    await expect(switcher(page)).toContainText('First Organization');
    expect((await page.request.get('/api/orgs/publishing')).status()).toBe(200);
  } finally {
    await e2eStore.deleteTree('organizations/first-organization', 'user_organizations/typeroll-e2e-pending');
  }
});

test('sign out stays visible in the minimum mobile navigation viewport', async ({ page }, testInfo) => {
  await authenticatePersona(page, 'owner');
  await page.setViewportSize({ width: 320, height: 568 });
  await gotoReady(page, '/app');
  await page.getByRole('button', { name: 'Open navigation', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Sign out', exact: true })).toBeInViewport();
  await page.screenshot({ path: testInfo.outputPath('organization-navigation-320.png'), animations: 'disabled' });
  const [logout] = await Promise.all([
    page.waitForResponse(response => response.url().endsWith('/api/auth/logout')),
    page.getByRole('button', { name: 'Sign out', exact: true }).click(),
  ]);
  expect(logout.status()).toBe(303);
  // The local server falls back to its dev user after logout; the E2E session
  // must still be removed. Hosted tests verify the signed-out login screen.
  expect((await page.context().cookies()).some(cookie => cookie.name === 'typeroll_session')).toBe(false);
});

test('organization onboarding waits for hydration before accepting input or submission', async ({ page }) => {
  await authenticatePersona(page, 'owner');
  let release!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/OnboardingForm.*.js', async route => { await blocked; await route.continue(); });
  try {
    await page.goto('/onboarding?add=1', { waitUntil: 'commit' });
    const input = page.getByLabel('Organization name', { exact: true });
    await expect(input).toBeVisible();
    await expect(input).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Create organization', exact: true }).last()).toBeDisabled();
    release();
    await expect(input).toBeEnabled();
    await expect(page.getByRole('button', { name: 'Create organization', exact: true }).last()).toBeEnabled();
  } finally { release(); }
});
