import { test, expect, type Locator, type Page } from '@playwright/test';
import { authenticatePersona } from './helpers/auth';

// The GitHub card after a person chose an account on GitHub's installation page.
// Runs in WebKit too (CROSS_ENGINE_TESTS): every visible button must work on a
// phone, so each one is tapped and must reach Typeroll or GitHub. The card says
// one sentence and offers one button; it never shows who acts, a Check again
// button or accounts the person did not choose.
test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

const githubSetup = { available: true, app_configured: true, encryption_available: true, app_slug: 'synthetic-publisher', install_url: 'https://github.com/apps/synthetic-publisher/installations/new' };
const empty = { status: 'disconnected', revision: 'synthetic-revision', credentials_saved: false, github: null, cloudflare: null };
const person = { id: '78', login: 'bootingbots' };
const chooseAnother = { kind: 'install', label: 'Choose another account', url: githubSetup.install_url };
const CLUTTER = /Who acts|Check again|Back from GitHub|installation|claim|membership|publisher/i;
function diagnosis(outcome: string, extra: Record<string, unknown> = {}) {
  return { version: 1, checked_at: '2026-12-11T10:00:00.000Z', revision: 'synthetic-revision', attempted_by: 'e2e-owner', github_user: person, outcome,
    primary_action: null, blockers: [], installations: [], app: { slug: 'synthetic-publisher', install_url: githubSetup.install_url }, ...extra };
}
// The person chose bootingbots, which another Typeroll organization already publishes with.
const unusable = () => diagnosis('action_required', { primary_action: chooseAnother,
  blockers: [{ code: 'no_installation', who: 'you', message: 'The account you chose cannot be connected.', action: chooseAnother }],
  installations: [{ installation_id: '160961505', account: { login: 'bootingbots', type: 'User', id: '78' }, usable: false,
    blockers: [{ code: 'claimed_by_other_organization', who: 'typeroll_admin', message: '@bootingbots already publishes for Autopilot Sverige AB.',
      detail: 'A GitHub account publishes for one Typeroll organization, also after a disconnect. Publish these sites from Autopilot Sverige AB, or choose another account you own.',
      action: chooseAnother }] }] });
const pulsello = { installation_id: '191829604', account: { login: 'Pulsello', type: 'Organization', id: '203' }, usable: true, blockers: [] };
const connectedPulsello = { github: { ...empty, status: 'connected', github: { owner: 'Pulsello', account_type: 'Organization', installation_id: '191829604', repository_creation_state: 'ready' } },
  github_choices: [], github_diagnosis: diagnosis('connected', { installations: [pulsello] }) };

// The person's organizations: the active one, one more where they may connect GitHub, and one where they may not.
const organizations = [{ id: 'e2e-core', name: 'Autopilot Sverige AB', role: 'owner' }, { id: 'pulsello', name: 'Pulsello AB', role: 'admin' },
  { id: 'elsewhere', name: 'Editor only', role: 'editor' }];
async function mockPublishing(page: Page, state: { current: () => Record<string, unknown>; attempt?: Record<string, unknown> }) {
  await page.route('**/api/orgs/publishing/zones', route => route.fulfill({ json: { account_name: 'Example', zones: [] } }));
  await page.route('**/api/orgs/publishing', route => route.fulfill({ json: { github: empty, cloudflare: empty, encryption_available: true,
    cloudflare_setup: { available: false }, github_setup: githubSetup, github_organization: { id: 'e2e-core', name: 'Autopilot Sverige AB' },
    ...state.current(), ...(state.attempt ? { github_attempt: state.attempt } : {}) } }));
  await page.route('**/api/orgs', route => route.fulfill({ json: { organizations, active_org_id: 'e2e-core' } }));
  await page.route('**/api/orgs/publishing/github/permissions', route => route.fulfill({ json: { state: 'up_to_date', revision: 'synthetic-revision',
    message: 'GitHub permissions are up to date.', approval_url: null, missing_permissions: [] } }));
}
const visibleButtons = (scope: Locator) => scope.getByRole('button').evaluateAll(nodes => nodes
  .filter(node => (node as HTMLElement).offsetParent !== null).map(node => node.textContent?.trim() || node.getAttribute('aria-label') || ''));
const cardOf = (page: Page) => page.getByRole('region', { name: 'GitHub account', exact: true });

test('not connected: one sentence and one Connect GitHub button', async ({ page }) => {
  await authenticatePersona(page, 'owner');
  await mockPublishing(page, { current: () => ({ github_choices: [], github_diagnosis: diagnosis('sign_in_required', { github_user: null, primary_action: { kind: 'install', label: 'Connect GitHub' } }) }) });
  let submitted: unknown;
  await page.route('**/api/orgs/publishing/github', route => { submitted = route.request().postDataJSON();
    return route.fulfill({ json: { authorization_url: '/app/settings/publishing?from=github' } }); });
  await page.goto('/app/settings/publishing');
  const card = cardOf(page);
  await expect(card.locator('[data-github-summary]')).toHaveText('GitHub stores the source of each site.');
  expect(await visibleButtons(card)).toEqual(['Connect GitHub']);
  await expect(card).not.toContainText(CLUTTER);
  // First one question: how Typeroll reaches the repositories. Nothing is opened yet.
  await card.getByRole('button', { name: 'Connect GitHub', exact: true }).tap();
  await expect(card.locator('[data-github-summary]')).toHaveText('How should Typeroll reach your repositories?');
  await expect(card.getByRole('radio', { name: /Create a placeholder repository \(recommended\)/ })).toBeChecked();
  expect(submitted).toBeUndefined();
  await card.getByRole('radio', { name: /^All repositories/ }).check();
  await card.getByRole('button', { name: 'Continue', exact: true }).tap();
  await expect(card.locator('[data-github-summary]')).toHaveText('On GitHub, choose All repositories.');
  const reloaded = page.waitForURL(/from=github/);
  await card.getByRole('button', { name: 'Continue to GitHub', exact: true }).tap();
  await reloaded;
  expect(submitted).toEqual({ action: 'install', intent: 'connect' });
});

test('chosen account unusable: one sentence, one fixing button, technical details collapsed', async ({ page }) => {
  await authenticatePersona(page, 'owner');
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await mockPublishing(page, { current: () => ({ github_choices: [], github_diagnosis: unusable() }) });
  const posts: unknown[] = [];
  await page.route('**/api/orgs/publishing/github', route => { posts.push(route.request().postDataJSON());
    return route.fulfill({ json: { authorization_url: '/app/settings/publishing?from=github' } }); });
  await page.goto('/app/settings/publishing');
  const card = cardOf(page);
  await expect(card.locator('[data-github-summary]')).toHaveText('@bootingbots already publishes for Autopilot Sverige AB.');
  expect(await visibleButtons(card)).toEqual(['Choose another account']);
  await expect(card.locator('.github-connection')).not.toContainText(/Who acts|Check again|Back from GitHub/);
  // Details are collapsed; opened, they hold the technical reason and links to the documentation only.
  const details = card.locator('details[data-github-details]');
  await expect(details).not.toHaveAttribute('open', '');
  await expect(details.getByText('claimed_by_other_organization')).toBeHidden();
  await details.locator('summary').tap();
  await expect(details.getByText('claimed_by_other_organization')).toBeVisible();
  await expect(details).toContainText('Publish these sites from Autopilot Sverige AB');
  for (const href of await card.getByRole('link').evaluateAll(nodes => nodes.map(node => node.getAttribute('href')))) expect(href).toMatch(/^https:\/\/(github\.com|typeroll\.com)\//);
  const reloaded = page.waitForURL(/from=github/);
  await card.getByRole('button', { name: 'Choose another account', exact: true }).tap();
  await reloaded;
  expect(posts).toEqual([{ action: 'install' }]);
  expect(errors).toEqual([]);
});

test('back from GitHub without Typeroll’s state: the card checks by itself, asks naming both sides, and only Connect connects', async ({ page }) => {
  await authenticatePersona(page, 'owner');
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  let phase: 'blocked' | 'choose' | 'connected' = 'blocked';
  await mockPublishing(page, { attempt: { recheck_available: true, installation_started_at: null }, current: () => phase === 'connected' ? connectedPulsello
    : { github_choices: phase === 'choose' ? [{ owner: 'Pulsello', installation_id: '191829604', account_type: 'Organization' }] : [],
      github_diagnosis: phase === 'choose' ? diagnosis('choose', { checked_at: '2026-12-11T10:01:00.000Z', installations: [pulsello] }) : unusable() } });
  const posts: Array<{ path: string; method: string; body: unknown }> = [];
  await page.route('**/api/orgs/publishing/github/diagnosis', route => { posts.push({ path: 'diagnosis', method: route.request().method(), body: route.request().postDataJSON() });
    phase = 'choose';
    return route.fulfill({ json: { diagnosis: diagnosis('choose', { checked_at: '2026-12-11T10:01:00.000Z', installations: [pulsello] }) } }); });
  await page.route('**/api/orgs/publishing/github', route => { const request = route.request();
    posts.push({ path: 'github', method: request.method(), body: request.postDataJSON() });
    if (request.method() === 'DELETE') { phase = 'blocked'; return route.fulfill({ json: { disconnected: true } }); }
    if ((request.postDataJSON() as { action?: string }).action === 'install') return route.fulfill({ json: { authorization_url: '/app/settings/publishing?from=github#github' } });
    phase = 'connected';
    return route.fulfill({ json: { connected: true } }); });
  await page.goto('/app/settings/publishing?github=installation_returned&installation_id=191829604#github');
  const card = cardOf(page);
  // Incident 2026-12-12: nothing tied this installation to the active organization, so the card asks first.
  await expect(card.locator('[data-github-summary]')).toHaveText('Connect Pulsello to Autopilot Sverige AB?');
  await expect(page).toHaveURL(/\/app\/settings\/publishing#github$/);
  await expect(card.getByRole('button', { name: 'Choose another organization', exact: true })).toBeVisible();
  expect(await visibleButtons(card)).toEqual(['Connect', 'Choose another organization']);
  expect(posts.map(post => post.path)).toEqual(['diagnosis']);
  await card.getByRole('button', { name: 'Connect', exact: true }).tap();
  await expect(card.locator('.publishing-card__status')).toHaveText('Connected to Pulsello ✓');
  await expect(card.locator('.publishing-card__body')).not.toContainText('Connected');
  expect(await visibleButtons(card)).toEqual(['Change', 'More GitHub options']);
  await expect(card).not.toContainText(/Disconnect/);
  // Disconnect sits behind the menu and asks first, saying what stops working. Cancel keeps the connection.
  await card.getByRole('button', { name: 'More GitHub options' }).tap();
  await card.getByRole('menuitem', { name: 'Disconnect GitHub…' }).tap();
  const confirm = card.getByRole('alertdialog');
  await expect(confirm).toContainText('Sites can no longer publish or get new repositories until GitHub is connected again.');
  expect(await visibleButtons(confirm)).toEqual(['Disconnect', 'Cancel']);
  await confirm.getByRole('button', { name: 'Cancel' }).tap();
  await expect(confirm).toHaveCount(0);
  await card.getByRole('button', { name: 'More GitHub options' }).tap();
  await card.getByRole('menuitem', { name: 'Disconnect GitHub…' }).tap();
  await card.getByRole('alertdialog').getByRole('button', { name: 'Disconnect', exact: true }).tap();
  await expect.poll(() => posts.some(post => post.method === 'DELETE')).toBe(true);
  // Change opens GitHub's page for choosing an account.
  phase = 'connected';
  await page.reload();
  const reloaded = page.waitForURL(/from=github/);
  await cardOf(page).getByRole('button', { name: 'Change', exact: true }).tap();
  await cardOf(page).getByRole('radio', { name: /^Choose existing repositories/ }).check();
  await cardOf(page).getByRole('button', { name: 'Continue', exact: true }).tap();
  await cardOf(page).getByRole('button', { name: 'Continue to GitHub', exact: true }).tap();
  await reloaded;
  expect(posts.map(post => [post.path, post.method, post.body])).toEqual([
    ['diagnosis', 'POST', { action: 'recheck', installation_id: '191829604' }],
    ['github', 'POST', { installation_id: '191829604' }],
    ['github', 'DELETE', { revision: 'synthetic-revision' }],
    ['github', 'POST', { action: 'install', intent: 'change' }],
  ]);
  expect(errors).toEqual([]);
});

test('back from GitHub without a recent sign-in: Continue on GitHub signs in bound to the installation the person chose', async ({ page }) => {
  await authenticatePersona(page, 'owner');
  await mockPublishing(page, { attempt: { recheck_available: false, installation_started_at: null },
    current: () => ({ github_choices: [], github_diagnosis: diagnosis('sign_in_required', { github_user: null, primary_action: { kind: 'install', label: 'Connect GitHub' } }) }) });
  let checks = 0;
  await page.route('**/api/orgs/publishing/github/diagnosis', route => { checks++; return route.fulfill({ json: {} }); });
  let submitted: unknown;
  await page.route('**/api/orgs/publishing/github', route => { submitted = route.request().postDataJSON();
    return route.fulfill({ json: { authorization_url: '/app/settings/publishing?from=github' } }); });
  await page.goto('/app/settings/publishing?github=installation_returned&installation_id=191829604');
  const card = cardOf(page);
  await expect(card.locator('[data-github-summary]')).toHaveText('Confirm the account you chose on GitHub. Nothing is connected to Autopilot Sverige AB until you select Connect.');
  await expect(card.getByRole('button', { name: 'Choose another organization', exact: true })).toBeVisible();
  expect(await visibleButtons(card)).toEqual(['Continue on GitHub', 'Choose another organization']);
  await card.getByRole('button', { name: 'Continue on GitHub', exact: true }).tap();
  await expect.poll(() => submitted).toEqual({ chosen_installation_id: '191829604' });
  expect(checks).toBe(0);
});

test('back from GitHub to an account the page already showed: Continue names it', async ({ page }) => {
  await authenticatePersona(page, 'owner');
  // A crafted or stale setup return: the installation id alone names nothing, but this person's last check showed Pulsello.
  await mockPublishing(page, { attempt: { recheck_available: false, installation_started_at: null },
    current: () => ({ github_choices: [], github_diagnosis: diagnosis('sign_in_required', { github_user: null, installations: [pulsello], primary_action: { kind: 'install', label: 'Connect GitHub' } }) }) });
  await page.route('**/api/orgs/publishing/github/diagnosis', route => route.fulfill({ json: {} }));
  let submitted: unknown;
  await page.route('**/api/orgs/publishing/github', route => { submitted = route.request().postDataJSON();
    return route.fulfill({ json: { authorization_url: '/app/settings/publishing?from=github' } }); });
  await page.goto('/app/settings/publishing?github=installation_returned&installation_id=191829604');
  const card = cardOf(page);
  await expect(card.locator('[data-github-summary]')).toHaveText('Confirm the account you chose on GitHub. Nothing is connected to Autopilot Sverige AB until you select Connect.');
  await expect(card.getByRole('button', { name: 'Choose another organization', exact: true })).toBeVisible();
  expect(await visibleButtons(card)).toEqual(['Continue with Pulsello on GitHub', 'Choose another organization']);
  await card.getByRole('button', { name: 'Continue with Pulsello on GitHub', exact: true }).tap();
  await expect.poll(() => submitted).toEqual({ chosen_installation_id: '191829604' });
});

test('back from GitHub in the wrong organization: Choose another organization switches and asks there, connecting nothing', async ({ page }) => {
  await authenticatePersona(page, 'owner');
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await mockPublishing(page, { attempt: { recheck_available: false, installation_started_at: null },
    current: () => ({ github_choices: [{ owner: 'Pulsello', installation_id: '191829604', account_type: 'Organization' }],
      github_diagnosis: diagnosis('choose', { installations: [pulsello] }) }) });
  const posts: Array<{ path: string; body: unknown }> = [];
  await page.route('**/api/orgs/publishing/github', route => { posts.push({ path: 'github', body: route.request().postDataJSON() });
    return route.fulfill({ json: { connected: true } }); });
  await page.route('**/api/orgs/switch', route => { posts.push({ path: 'switch', body: route.request().postDataJSON() });
    return route.fulfill({ json: { ok: true, orgId: 'pulsello' } }); });
  await page.goto('/app/settings/publishing?github=installation_returned&installation_id=191829604#github');
  const card = cardOf(page);
  await expect(card.locator('[data-github-summary]')).toHaveText('Connect Pulsello to Autopilot Sverige AB?');
  await card.getByRole('button', { name: 'Choose another organization', exact: true }).tap();
  // Only the other organizations where the person may connect GitHub.
  const list = card.getByRole('list', { name: 'Organizations where you can connect GitHub' });
  expect(await list.getByRole('button').allTextContents()).toEqual(['Pulsello AB']);
  const switched = page.waitForURL(/github=installation_returned&installation_id=191829604#github$/);
  await list.getByRole('button', { name: 'Pulsello AB', exact: true }).tap();
  await switched;
  expect(posts).toEqual([{ path: 'switch', body: { orgId: 'pulsello' } }]);
  expect(errors).toEqual([]);
});

test('account change outside Connect GitHub or Change: asked by name with Use and Keep', async ({ page }) => {
  await authenticatePersona(page, 'owner');
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const useAction = { kind: 'confirm_account_change', label: 'Use moveria-ab', installation_id: '555' };
  const question = () => diagnosis('connected', { primary_action: useAction, installations: [pulsello,
    { installation_id: '555', account: { login: 'moveria-ab', type: 'Organization', id: '777' }, usable: false,
      blockers: [{ code: 'locked_to_account', who: 'you', message: 'Use moveria-ab instead of Pulsello?', action: useAction,
        previous_account: { login: 'Pulsello', id: '203', type: 'Organization' }, dependent_sites: 0 }] }] });
  let asked = true;
  await mockPublishing(page, { current: () => ({ ...connectedPulsello, github_diagnosis: asked ? question() : connectedPulsello.github_diagnosis,
    github_choices: asked ? [{ owner: 'moveria-ab', installation_id: '555', account_type: 'Organization', account_change: { from_account_id: '203', from_owner: 'Pulsello', dependent_sites: 0 } }] : [] }) });
  const posts: unknown[] = [];
  await page.route('**/api/orgs/publishing/github', route => { posts.push(route.request().postDataJSON()); asked = false;
    return route.fulfill({ json: { connected: true } }); });
  await page.goto('/app/settings/publishing#github');
  const card = cardOf(page);
  await expect(card.locator('[data-github-summary]')).toHaveText('Use moveria-ab instead of Pulsello?');
  expect(await visibleButtons(card)).toEqual(['More GitHub options', 'Use moveria-ab', 'Keep Pulsello']);
  await card.getByRole('button', { name: 'Use moveria-ab', exact: true }).tap();
  await expect.poll(() => posts).toEqual([{ installation_id: '555', confirm_account_change: '203' }]);
  expect(errors).toEqual([]);
});

test('account change with dependent sites: one question with Switch and Keep', async ({ page }) => {
  await authenticatePersona(page, 'owner');
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const switchAction = { kind: 'confirm_account_change', label: 'Switch', installation_id: '555' };
  const question = () => diagnosis('connected', { primary_action: switchAction, installations: [pulsello,
    { installation_id: '555', account: { login: 'moveria-ab', type: 'Organization', id: '777' }, usable: false,
      blockers: [{ code: 'locked_to_account', who: 'you', message: 'Switch to moveria-ab? 3 sites keep their repositories in Pulsello.', action: switchAction,
        previous_account: { login: 'Pulsello', id: '203', type: 'Organization' }, dependent_sites: 3 }] }] });
  let asked = true;
  await mockPublishing(page, { current: () => ({ ...connectedPulsello, github_diagnosis: asked ? question() : connectedPulsello.github_diagnosis,
    github_choices: asked ? [{ owner: 'moveria-ab', installation_id: '555', account_type: 'Organization', account_change: { from_account_id: '203', from_owner: 'Pulsello', dependent_sites: 3 } }] : [] }) });
  const posts: unknown[] = [];
  await page.route('**/api/orgs/publishing/github', route => { posts.push(route.request().postDataJSON()); asked = false;
    return route.fulfill({ json: { diagnosis: connectedPulsello.github_diagnosis } }); });
  await page.goto('/app/settings/publishing#github');
  const card = cardOf(page);
  await expect(card.locator('[data-github-summary]')).toHaveText('Switch to moveria-ab? 3 sites keep their repositories in Pulsello.');
  expect(await visibleButtons(card)).toEqual(['More GitHub options', 'Switch', 'Keep Pulsello']);
  await expect(card).not.toContainText(CLUTTER);
  await card.getByRole('button', { name: 'Keep Pulsello', exact: true }).tap();
  await expect(card.locator('.publishing-card__status')).toHaveText('Connected to Pulsello ✓');
  // Asked again (for example after choosing moveria-ab once more), Switch confirms the account it replaces.
  asked = true;
  await page.reload();
  await cardOf(page).getByRole('button', { name: 'Switch', exact: true }).tap();
  await expect.poll(() => posts).toEqual([{ action: 'dismiss_choice' }, { installation_id: '555', confirm_account_change: '203' }]);
  expect(errors).toEqual([]);
});

// Staging 2026-12-13: the App was already installed on the account, so GitHub's installation page showed the
// installation's settings, where Save stays disabled until something changes. GitHub never returned, and Connect
// GitHub opened the same page again. The card now signs in instead, which finds the installation the person owns.
test('back from an installation GitHub never returned from: Continue with GitHub signs in instead of looping', async ({ page }, testInfo) => {
  await authenticatePersona(page, 'owner');
  let phase: 'pending' | 'connected' = 'pending';
  await mockPublishing(page, { attempt: { recheck_available: false, installation_started_at: '2026-12-13T09:58:00.000Z' }, current: () => phase === 'connected' ? connectedPulsello
    : { github_choices: [], github_diagnosis: diagnosis('sign_in_required', { github_user: null, primary_action: { kind: 'install', label: 'Connect GitHub' } }) } });
  const posts: unknown[] = [];
  await page.route('**/api/orgs/publishing/github', route => { posts.push(route.request().postDataJSON());
    // The sign-in returns through the callback, which connects the one installation the person owns.
    phase = 'connected';
    return route.fulfill({ json: { authorization_url: '/app/settings/publishing?github=connected#github' } }); });
  await page.goto('/app/settings/publishing#github');
  const card = cardOf(page);
  await expect(card.locator('[data-github-summary]')).toHaveText('Already installed on GitHub? Continue with GitHub to connect it.');
  expect(await visibleButtons(card)).toEqual(['Continue with GitHub', 'Install on another account']);
  await page.screenshot({ path: testInfo.outputPath('github-installed-continue-mobile.png') });
  // Installing elsewhere asks the access question again, which offers the same way out.
  await card.getByRole('button', { name: 'Install on another account', exact: true }).tap();
  await expect(card.locator('[data-github-summary]')).toHaveText('How should Typeroll reach your repositories?');
  await expect(card.locator('[data-github-installed]')).toHaveText('Typeroll is already installed on the account? Continue with GitHub');
  expect(posts).toEqual([]);
  await card.locator('[data-github-installed]').getByRole('button', { name: 'Continue with GitHub', exact: true }).tap();
  await expect(card.locator('.publishing-card__status')).toContainText('Connected to Pulsello');
  // The PKCE sign-in (no `action: install`): GitHub's installation page is not opened again.
  expect(posts).toEqual([{}]);
});
