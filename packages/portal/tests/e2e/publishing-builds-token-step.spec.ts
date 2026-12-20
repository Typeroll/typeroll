import { test, expect } from '@playwright/test';
import { authenticatePersona } from './helpers/auth';

// The Builds card while Cloudflare waits for a build token: one link, the steps, no buttons to press.
// Provider responses are synthetic; nothing reaches Cloudflare.
const engine = { provider: 'cloudflare', state: 'build_token_required', revision: 'engine-1', enabled: false, account_id: 'a'.repeat(32), account_name: 'Pulsello',
  worker_name: 'typeroll-builder-123', runner_repo: 'typeroll-builder-123', runner_owner: 'Pulsello', worker_found: true, update_available: false,
  issue: { code: 'build_token_required', message: 'Build permissions are approved. Cloudflare has not reported a build token for this account yet.' } };
const settings = (over: Record<string, unknown> = {}) => {
  const cloudflare = { ...engine, ...over };
  return { ...cloudflare, engines: { cloudflare, github: { provider: 'github', state: 'not_configured', revision: 'initial', enabled: false, worker_name: '', runner_repo: 'typeroll-github-builder-123' } },
    selection: { provider: 'cloudflare', revision: 'selection-1', auto_update: true }, local_builds: { enabled: false, sites: 'all', fallback_ms: 60000 },
    cloudflare_permission_issue: null, github_connected: true, active_jobs: [], awaiting_approval: [] };
};

test('the build token step asks for one visit to Cloudflare and checks by itself', async ({ page }) => {
  const posts: Array<Record<string, unknown>> = [];
  await authenticatePersona(page, 'owner');
  await page.route('**/api/orgs/publishing/builds', route => {
    if (route.request().method() === 'POST') posts.push(route.request().postDataJSON());
    return route.fulfill({ json: settings() });
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/app/settings/publishing#publishing-builds');
  const card = page.getByRole('region', { name: 'Builds', exact: true });
  await expect(card.getByRole('heading', { name: 'One step in Cloudflare' })).toBeVisible();
  await expect(card.getByRole('link', { name: /Open Pulsello in Cloudflare/ })).toBeVisible();
  await expect(card).toContainText('Choose GitHub Actions as build provider above to skip this step entirely.');
  await expect(card).toContainText('As Git account, choose Pulsello.');
  await expect(card.getByRole('button', { name: 'Refresh status' })).toHaveCount(0);
  await expect(card.getByRole('button', { name: 'Prepare build project' })).toHaveCount(0);
  await expect(card.getByText('Keep the build engine updated automatically')).toHaveCount(0);
  await expect(card.getByText('Cloudflare has not reported a build token')).toHaveCount(0);
  await card.scrollIntoViewIfNeeded();
  await card.screenshot({ path: test.info().outputPath('token-step-phone.png') });
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  }
  await card.screenshot({ path: test.info().outputPath('token-step-desktop.png') });
  expect(posts.filter(body => body.action === 'setup')).toEqual([]);
});

test('a ready engine shows the automatic update choice as a checkbox beside its label', async ({ page }) => {
  await authenticatePersona(page, 'owner');
  await page.route('**/api/orgs/publishing/builds', route => route.fulfill({ json: settings({ state: 'ready', enabled: true, issue: null }) }));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/app/settings/publishing#publishing-builds');
  const card = page.getByRole('region', { name: 'Builds', exact: true });
  const box = card.getByRole('checkbox', { name: 'Keep the build engine updated automatically' });
  await expect(box).toBeChecked();
  const [check, label] = await Promise.all([box.boundingBox(), card.getByText('Keep the build engine updated automatically').boundingBox()]);
  expect(check!.width).toBeLessThan(30);
  expect(Math.abs((check!.y + check!.height / 2) - (label!.y + 12))).toBeLessThan(14);
  await card.screenshot({ path: test.info().outputPath('ready-phone.png') });
});
