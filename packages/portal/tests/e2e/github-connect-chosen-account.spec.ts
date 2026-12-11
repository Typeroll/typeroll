import { test, expect, type Page } from '@playwright/test';
import { authenticatePersona } from './helpers/auth';

// The GitHub card after a person chose an account on GitHub's installation page.
// Runs in WebKit too (CROSS_ENGINE_TESTS): every visible button must work on a
// phone, so each one is tapped and must reach Typeroll or GitHub.
test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

const githubSetup = { available: true, app_configured: true, encryption_available: true, app_slug: 'synthetic-publisher', install_url: 'https://github.com/apps/synthetic-publisher/installations/new' };
const empty = { status: 'disconnected', revision: 'synthetic-revision', credentials_saved: false, github: null, cloudflare: null };
const person = { id: '78', login: 'bootingbots' };
const chooseAnother = { kind: 'install', label: 'Choose another account', url: githubSetup.install_url };
function diagnosis(outcome: string, extra: Record<string, unknown> = {}) {
  return { version: 1, checked_at: '2026-12-11T10:00:00.000Z', revision: 'synthetic-revision', attempted_by: 'e2e-owner', github_user: person, outcome,
    primary_action: null, blockers: [], installations: [], app: { slug: 'synthetic-publisher', install_url: githubSetup.install_url }, ...extra };
}
const claimed = (login: string, type: 'User' | 'Organization', id: string, message: string) => ({ installation_id: id, account: { login, type, id }, usable: false,
  blockers: [{ code: 'claimed_by_other_organization', who: 'typeroll_admin', message,
    action: { kind: 'link', label: 'How account transfers work', url: 'https://typeroll.com/docs/guides/github-troubleshooting/#claimed_by_other_organization' } }] });
// Nothing usable: two owned accounts are used by other Typeroll organizations.
const blocked = () => diagnosis('action_required', { primary_action: chooseAnother,
  blockers: [{ code: 'no_installation', who: 'you', message: 'None of your accounts with the synthetic-publisher GitHub App can be connected yet. Fix the reason shown for the account, or choose another account you own.', action: chooseAnother }],
  installations: [
    claimed('bootingbots', 'User', '160961505', 'bootingbots is already used by your Typeroll organization Autopilot Sverige AB. A GitHub account publishes for one Typeroll organization, also after a disconnect, so it cannot be connected here too.'),
    claimed('Typeroll', 'Organization', '190351803', 'Typeroll is already used by another Typeroll organization. A GitHub account publishes for one Typeroll organization, also after a disconnect.'),
  ] });
const pulsello = { installation_id: '191829604', account: { login: 'Pulsello', type: 'Organization', id: '203' }, usable: true, blockers: [] };

async function mockPublishing(page: Page, state: { current: () => Record<string, unknown>; attempt?: Record<string, unknown> }) {
  await page.route('**/api/orgs/publishing/zones', route => route.fulfill({ json: { account_name: 'Example', zones: [] } }));
  await page.route('**/api/orgs/publishing', route => route.fulfill({ json: { github: empty, cloudflare: empty, encryption_available: true,
    cloudflare_setup: { available: false }, github_setup: githubSetup, ...state.current(), ...(state.attempt ? { github_attempt: state.attempt } : {}) } }));
  await page.route('**/api/orgs/publishing/github/permissions', route => route.fulfill({ json: { state: 'up_to_date', revision: 'synthetic-revision',
    message: 'GitHub permissions are up to date.', approval_url: null, missing_permissions: [] } }));
}

test('nothing usable: the next step is the person’s own and names the Typeroll organization that uses the account', async ({ page }) => {
  await authenticatePersona(page, 'owner');
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await mockPublishing(page, { current: () => ({ github_choices: [], github_diagnosis: blocked() }) });
  const posts: Array<{ path: string; body: unknown }> = [];
  await page.route('**/api/orgs/publishing/github/diagnosis', route => { posts.push({ path: 'diagnosis', body: route.request().postDataJSON() });
    return route.fulfill({ json: { diagnosis: { ...blocked(), checked_at: '2026-12-11T10:01:00.000Z' } } }); });
  // The installation page is GitHub's; stay on Typeroll by answering with a local address that loads the page again.
  await page.route('**/api/orgs/publishing/github', route => { posts.push({ path: 'github', body: route.request().postDataJSON() });
    return route.fulfill({ json: { authorization_url: '/app/settings/publishing?from=github' } }); });
  await page.goto('/app/settings/publishing');
  const card = page.getByRole('region', { name: 'GitHub account', exact: true });
  const next = card.locator('.github-connection__next');
  await expect(next.locator('[data-github-summary]')).toHaveText('GitHub is not connected yet. Next: Choose another account.');
  await expect(next).not.toContainText('A GitHub organization owner must act first');
  await expect(card).not.toContainText('See who owns');
  await expect(card.locator('[data-installation="160961505"]')).toContainText('your Typeroll organization Autopilot Sverige AB');
  // Removed: a button that cannot change the GitHub account, and the organization name form.
  await expect(card.getByRole('button', { name: 'Use a different GitHub account' })).toHaveCount(0);
  await expect(card.getByText('Installed the App on another organization?')).toHaveCount(0);
  // Every visible button reaches Typeroll when tapped.
  const buttons = card.getByRole('button');
  const labels = (await buttons.evaluateAll(nodes => nodes.filter(node => (node as HTMLElement).offsetParent !== null).map(node => node.textContent?.trim() ?? '')))
    .filter(label => label && label !== 'Disconnect GitHub');
  expect(labels).toEqual(['Choose another account', 'Check again']);
  for (const [index, label] of labels.entries()) {
    const reloaded = label === 'Choose another account' ? page.waitForURL(/from=github/) : null;
    await card.getByRole('button', { name: label, exact: true }).tap();
    await expect.poll(() => posts.length, label).toBe(index + 1);
    await reloaded;
  }
  expect(posts).toEqual([{ path: 'github', body: { action: 'install' } }, { path: 'diagnosis', body: { action: 'recheck' } }]);
  // Links open GitHub or the documentation.
  for (const href of await card.getByRole('link').evaluateAll(nodes => nodes.map(node => node.getAttribute('href')))) expect(href).toMatch(/^https:\/\/(github\.com|typeroll\.com)\//);
  expect(errors).toEqual([]);
});

test('back from GitHub without Typeroll’s state: Check again looks at the installation the person chose and connects it', async ({ page }) => {
  await authenticatePersona(page, 'owner');
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  let phase: 'blocked' | 'choose' | 'connected' = 'blocked';
  await mockPublishing(page, { attempt: { recheck_available: true, installation_started_at: null }, current: () => phase === 'connected'
    ? { github: { ...empty, status: 'connected', github: { owner: 'Pulsello', account_type: 'Organization', repository_creation_state: 'ready' } }, github_choices: [],
      github_diagnosis: diagnosis('connected', { installations: [pulsello] }) }
    : { github_choices: phase === 'choose' ? [{ owner: 'Pulsello', installation_id: '191829604', account_type: 'Organization' }] : [],
      github_diagnosis: phase === 'choose' ? diagnosis('choose', { checked_at: '2026-12-11T10:01:00.000Z', installations: [pulsello] }) : blocked() } });
  const posts: Array<{ path: string; body: unknown }> = [];
  await page.route('**/api/orgs/publishing/github/diagnosis', route => { posts.push({ path: 'diagnosis', body: route.request().postDataJSON() });
    phase = 'choose';
    return route.fulfill({ json: { diagnosis: diagnosis('choose', { checked_at: '2026-12-11T10:01:00.000Z', installations: [pulsello] }) } }); });
  await page.route('**/api/orgs/publishing/github', route => { posts.push({ path: 'github', body: route.request().postDataJSON() });
    phase = 'connected';
    return route.fulfill({ json: { connected: true } }); });
  await page.goto('/app/settings/publishing?github=installation_returned&installation_id=191829604#github');
  const card = page.getByRole('region', { name: 'GitHub account', exact: true });
  await expect(card.getByRole('combobox', { name: 'Choose a GitHub account' })).toHaveValue('191829604');
  await expect(card.locator('[data-installation]')).toHaveCount(1);
  await expect(page).toHaveURL(/\/app\/settings\/publishing#github$/);
  await card.getByRole('button', { name: 'Connect selected account' }).tap();
  await expect(card.getByText('Connected · Pulsello', { exact: true }).first()).toBeVisible();
  expect(posts).toEqual([{ path: 'diagnosis', body: { action: 'recheck', installation_id: '191829604' } }, { path: 'github', body: { installation_id: '191829604' } }]);
  expect(errors).toEqual([]);
});

test('back from GitHub without a recent sign-in: signing in is bound to the installation the person chose', async ({ page }) => {
  await authenticatePersona(page, 'owner');
  const signIn = { kind: 'sign_in', label: 'Sign in to GitHub to check again' };
  await mockPublishing(page, { attempt: { recheck_available: false, installation_started_at: null },
    current: () => ({ github_choices: [], github_diagnosis: diagnosis('sign_in_required', { github_user: null, primary_action: { kind: 'install', label: 'Connect GitHub' } }) }) });
  await page.route('**/api/orgs/publishing/github/diagnosis', route => route.fulfill({ json: { diagnosis: diagnosis('sign_in_required', { github_user: null, primary_action: signIn }) } }));
  let submitted: unknown;
  await page.route('**/api/orgs/publishing/github', route => { submitted = route.request().postDataJSON();
    return route.fulfill({ json: { authorization_url: '/app/settings/publishing#github' } }); });
  await page.goto('/app/settings/publishing?github=installation_returned&installation_id=191829604');
  const card = page.getByRole('region', { name: 'GitHub account', exact: true });
  await card.getByRole('button', { name: 'Check again', exact: true }).tap();
  await card.locator('.github-connection__next').getByRole('button', { name: 'Sign in to GitHub to check again', exact: true }).tap();
  await expect.poll(() => submitted).toEqual({ chosen_installation_id: '191829604' });
});
