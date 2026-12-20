import { test, expect } from '@playwright/test';
import { authenticatePersona } from './helpers/auth';

// A connection made with an API token that lacks a permission: one button, no keys to create or paste.
// Provider responses are synthetic; nothing reaches Cloudflare.
const ACCOUNT = { account_id: 'a'.repeat(32), account_name: 'Moveria AB' };
const empty = { status: 'disconnected', revision: 'synthetic-revision', credentials_saved: false, github: null, cloudflare: null };

test('a missing permission on an API token connection is approved with one button on a phone', async ({ page }) => {
  const posts: unknown[] = [];
  await authenticatePersona(page, 'owner');
  await page.route('**/api/orgs/publishing/zones', route => route.fulfill({ json: { account_name: ACCOUNT.account_name, zones: [] } }));
  await page.route('**/api/orgs/publishing', route => route.fulfill({ json: {
    github: empty, github_setup: { available: false }, github_choices: [], encryption_available: true, cloudflare_setup: { available: true }, cloudflare_choices: [],
    cloudflare: { ...empty, status: 'connected', auth_method: 'api_token', credentials_saved: true, media_ready: true,
      cloudflare: { ...ACCOUNT, bucket: 'organization-media', public_bucket: 'organization-public-media', endpoint: '' },
      permission_issue: { missing_permissions: ['workers_scripts_write'], missing_permission_labels: ['Workers Scripts: Edit'], checked_at: '2026-12-20T15:58:18.664Z', source: 'media_transfer',
        http_status: 403, auth_method: 'api_token', action: { kind: 'approve_permissions', label: 'Approve in Cloudflare' }, message: 'Cloudflare denied media transfer setup at Workers Scripts (HTTP 403).' } },
    media_transfer: { state: 'error', code: 'media_transfer_permission_required', message: 'An older message that names Rotate API and R2 keys.' },
  } }));
  await page.route('**/api/orgs/publishing/cloudflare', route => {
    posts.push(route.request().postDataJSON());
    return route.fulfill({ json: { authorization_url: '/app/settings/publishing?cloudflare=connected#cloudflare' } });
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/app/settings/publishing#cloudflare');
  const card = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Cloudflare account', exact: true }) });
  const issue = card.locator('[data-cloudflare-permission-issue]');
  await expect(issue).toContainText('New images cannot be uploaded until you approve it in Cloudflare.');
  await expect(issue.getByRole('button')).toHaveText(['Approve in Cloudflare']);
  await expect(page.getByText('An older message that names')).toHaveCount(0);
  await issue.scrollIntoViewIfNeeded();
  await card.screenshot({ path: test.info().outputPath('card.png') });
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  }
  await issue.getByRole('button', { name: 'Approve in Cloudflare' }).click();
  await expect.poll(() => posts).toEqual([{ action: 'start', revision: 'synthetic-revision' }]);
});
