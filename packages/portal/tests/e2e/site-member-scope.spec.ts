import { test, expect } from '@playwright/test';
import { authenticatePersona } from './helpers/auth';
import { gotoReady } from './helpers/ready';
import { PORTAL_ORIGIN as origin } from './helpers/store';

// What a site member reaches: the one site, by role and capability, and none
// of the organization around it. site_editor has no organization (Editor +
// DNS); site_guest owns e2e-guest and is a Viewer with Form submissions.
const site = 'e2e-core-site';
const other = 'e2e-core-other-site';

test('a site member without an organization works on the invited site only', async ({ page }) => {
  await authenticatePersona(page, 'site_editor');
  await gotoReady(page, '/app');
  await expect(page.locator(`[data-invited-site="${site}"]`)).toContainText('Editor');
  await expect(page.locator(`[data-invited-site="${other}"]`)).toHaveCount(0);
  await expect(page.getByRole('link', { name: '+ New site' })).toHaveCount(0);

  await gotoReady(page, `/app/sites/${site}`);
  const nav = page.getByRole('navigation', { name: 'Main navigation' });
  for (const name of ['Members', 'Workflows', 'AI Chat', 'Migration', 'Packages', 'Extensions', 'API keys', 'Developer']) {
    await expect(nav.getByRole('link', { name, exact: true }), name).toHaveCount(0);
  }
  await expect(nav.getByRole('link', { name: 'Pages', exact: true })).toBeVisible();

  // Closed pages and organization pages send the person back.
  await page.goto(`/app/sites/${site}/workflows`);
  await expect(page).toHaveURL(`${origin}/app/sites/${site}`);
  await page.goto(`/app/sites/${site}/settings/sharing`);
  await expect(page).toHaveURL(`${origin}/app/sites/${site}`);
  await page.goto(`/app/sites/${other}`);
  await expect(page).toHaveURL(`${origin}/app`);
  await page.goto('/app/settings/members');
  await expect(page).toHaveURL(/\/onboarding/);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('site members are refused everything outside their grant @server', async ({ page }) => {
  await authenticatePersona(page, 'site_editor');
  expect((await page.request.get(`/api/sites/${site}/pages`)).status()).toBe(200);
  expect((await page.request.get(`/api/sites/${other}/pages`)).ok()).toBe(false);
  for (const path of ['/api/orgs/e2e-core/members', '/api/orgs/e2e-core/site-members', '/api/orgs/publishing']) {
    expect((await page.request.get(path)).ok(), path).toBe(false);
  }
  for (const path of ['shares', 'members', 'members/audit', 'api-keys', 'integrations', 'export']) {
    expect((await page.request.get(`/api/sites/${site}/${path}`)).status(), path).toBe(403);
  }
  // The built-in AI assistant and workflows spend the organization's AI key.
  for (const path of ['chat/conversations', 'workflows/start']) {
    expect((await page.request.post(`/api/sites/${site}/${path}`, { headers: { Origin: origin }, data: {} })).status(), path).toBe(403);
  }
  const submissions = await page.request.get(`/api/sites/${site}/forms/contact/submissions`);
  expect(submissions.status()).toBe(403);
  expect((await submissions.json()).code).toBe('capability_required');
  const deploy = await page.request.post(`/api/sites/${site}/deploy`, { headers: { Origin: origin }, data: {} });
  expect(deploy.status()).toBe(403);
  expect((await deploy.json()).code).toBe('capability_required');

  // A guest with an organization of their own: read only, with form submissions.
  await authenticatePersona(page, 'site_guest');
  expect((await page.request.get(`/api/sites/${site}/pages`)).status()).toBe(200);
  expect((await page.request.get(`/api/sites/${site}/forms/contact/submissions`)).status()).not.toBe(403);
  expect((await page.request.get('/api/orgs/e2e-core/members')).ok()).toBe(false);
  expect((await page.request.get(`/api/sites/${other}/pages`)).status()).toBe(404);
});

test('a site member with an organization of their own sees the invited site beside it', async ({ page }) => {
  await authenticatePersona(page, 'site_guest');
  await gotoReady(page, '/app');
  await expect(page.getByRole('button', { name: /^Organization\b/ })).toContainText('Typeroll E2E Guest');
  await expect(page.locator(`[data-invited-site="${site}"]`)).toContainText('Viewer');
  await gotoReady(page, `/app/sites/${site}`);
  await expect(page.getByText('Invited · viewer')).toBeVisible();
  await gotoReady(page, `/app/sites/${site}/settings/people`);
  await expect(page.locator('[data-own-site-access]')).toContainText('Form submissions');
});
