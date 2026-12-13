import { test, expect, type Page } from '@playwright/test';
import { authenticatePersona } from './helpers/auth';

// Back from GitHub with the account connected: the card says everything on its status line, and its empty body
// (the focus target for the return) draws nothing, not even its focus ring.
test.use({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 });

const githubSetup = { available: true, app_configured: true, encryption_available: true, app_slug: 'synthetic-publisher', install_url: 'https://github.com/apps/synthetic-publisher/installations/new' };
const empty = { status: 'disconnected', revision: 'synthetic-revision', credentials_saved: false, github: null, cloudflare: null };
const pulsello = { installation_id: '191829604', account: { login: 'Pulsello', type: 'Organization', id: '203' }, usable: true, blockers: [] };
const diagnosis = { version: 1, checked_at: '2026-12-13T10:00:00.000Z', revision: 'synthetic-revision', attempted_by: 'e2e-owner', github_user: { id: '78', login: 'bootingbots' },
  outcome: 'connected', primary_action: null, blockers: [], installations: [pulsello], app: { slug: 'synthetic-publisher', install_url: githubSetup.install_url } };

async function mockConnected(page: Page) {
  await page.route('**/api/orgs/publishing/zones', route => route.fulfill({ json: { account_name: 'Example', zones: [] } }));
  await page.route('**/api/orgs/publishing', route => route.fulfill({ json: { github: { ...empty, status: 'connected',
    github: { owner: 'Pulsello', account_type: 'Organization', installation_id: '191829604', repository_creation_state: 'ready' } },
  cloudflare: empty, encryption_available: true, cloudflare_setup: { available: false }, github_setup: githubSetup,
  github_organization: { id: 'e2e-core', name: 'Autopilot Sverige AB' }, github_choices: [], github_diagnosis: diagnosis,
  github_attempt: { recheck_available: true, installation_started_at: null } } }));
  await page.route('**/api/orgs/publishing/github/permissions', route => route.fulfill({ json: { state: 'up_to_date', revision: 'synthetic-revision',
    message: 'GitHub permissions are up to date.', approval_url: null, missing_permissions: [] } }));
}

test('connected after the return from GitHub: no stray focus ring in the card body', async ({ page }, testInfo) => {
  await authenticatePersona(page, 'owner');
  await mockConnected(page);
  await page.goto('/app/settings/publishing?github=connected#github');
  const card = page.getByRole('region', { name: 'GitHub account', exact: true });
  await expect(card.locator('.publishing-card__status')).toContainText('Connected to Pulsello');
  const body = card.locator('.github-connection');
  // Focus moved to the result, which is announced to screen readers.
  await expect(body).toBeFocused();
  await expect(page.locator('[data-github-announcement]')).toContainText('Connected to Pulsello');
  await card.screenshot({ path: testInfo.outputPath('github-connected-return.png') });
  expect(await body.evaluate(node => getComputedStyle(node).outlineStyle)).toBe('none');
});
