// Every way the GitHub connection can stop must leave a persisted diagnosis
// that names who must act and offers one action for the fix.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { generateKeyPairSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { APIRoute } from 'astro';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { getStore } from '../../lib/datastore';
import { advanceGithubClaimsBackfill, claimAccount, disconnect, getConnection, GITHUB_CLAIMS_BACKFILL_PATH, githubAccountHolder, githubClaimConflictPath, openCredentials, saveConnection } from '../../lib/publishing/connections';
import {
  dismissGithubChoice, finishGithubConnection, githubChoices, githubSetup, resumeGithubInstallation, selectGithubOrganization,
  startGithubConnection, startGithubInstallation,
} from '../../lib/publishing/github-connection';
import { currentGithubDiagnosis, GITHUB_BLOCKER_CODES, githubBlocker, storedGithubDiagnosis, type GithubConnectionDiagnosis } from '../../lib/publishing/github-diagnosis';
import { githubSsoUrl, ProviderError } from '../../lib/publishing/providers.mjs';
import { GET as STATUS } from '../../pages/api/orgs/publishing/index';
import { GET as CALLBACK } from '../../pages/api/orgs/publishing/github/callback';
import { safeReturnPath } from '../../lib/return-path';
import { changedSince, recheckGithubDiagnosis } from '../../lib/publishing/github-recheck';
import { GET as DIAGNOSIS, POST as RECHECK } from '../../pages/api/orgs/publishing/github/diagnosis';
import { POST as PROVIDER } from '../../pages/api/orgs/publishing/[provider]';

const session = { userId: 'dev-user', email: 'dev@typeroll.local', orgId: 'default' };
const diagnosisPath = 'organizations/default/publishing_authorizations/github_diagnosis';
const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
const permissions = { contents: 'write', administration: 'write', members: 'read' };
const owned = { id: 34, app_id: 12, account: { id: 56, login: 'owned-org', type: 'Organization' }, repository_selection: 'all', suspended_at: null, permissions };
const memberOnly = { id: 35, app_id: 12, account: { id: 57, login: 'member-org', type: 'Organization' }, repository_selection: 'all', suspended_at: null, permissions };
const personal = { id: 36, app_id: 12, account: { id: 78, login: 'synthetic-owner', type: 'User' }, repository_selection: 'all', suspended_at: null, permissions: { contents: 'write', administration: 'write' } };
const expiring = { access_token: 'synthetic-user-token', refresh_token: 'synthetic-refresh-token', expires_in: 28800, refresh_token_expires_in: 15897600 };
const admin = (org: number) => ({ state: 'active', role: 'admin', user: { id: 78 }, organization: { id: org } });

beforeEach(async () => {
  makeTmpFixtures(); await resetDatastore();
  for (const [name, value] of Object.entries({ INTEGRATIONS_SECRET_KEY: 'synthetic-encryption-key-for-tests-only-32chars', PORTAL_PUBLIC_URL: 'http://localhost',
    TYPEROLL_PUBLISH_GITHUB_APP_ID: '12', TYPEROLL_PUBLISH_GITHUB_CLIENT_ID: 'synthetic-client', TYPEROLL_PUBLISH_GITHUB_CLIENT_SECRET: 'synthetic-client-secret',
    TYPEROLL_PUBLISH_GITHUB_PRIVATE_KEY: privateKey, TYPEROLL_PUBLISH_GITHUB_APP_SLUG: 'synthetic-publisher' })) vi.stubEnv(name, value);
  await getStore().setDoc('organizations/default/members/dev-user', { role: 'owner' });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

function providerFetch(overrides: Record<string, unknown> = {}) {
  return vi.fn<typeof fetch>(async (url, init) => {
    const target = new URL(String(url));
    const results: Record<string, unknown> = {
      '/login/oauth/access_token': expiring,
      '/user': { id: 78, login: 'synthetic-owner' },
      '/user/installations?per_page=100&page=1': { installations: [owned] },
      '/orgs/owned-org/memberships/synthetic-owner': admin(56),
      '/orgs/member-org/memberships/synthetic-owner': { state: 'active', role: 'member', user: { id: 78 }, organization: { id: 57 } },
      '/app': { id: 12, permissions },
      '/app/installations/34': owned, '/app/installations/34/access_tokens': { token: 'synthetic-installation-token' },
      '/app/installations/35': memberOnly, '/app/installations/35/access_tokens': { token: 'synthetic-installation-token' },
      '/app/installations/36': personal, '/app/installations/36/access_tokens': { token: 'synthetic-installation-token' },
      '/orgs/owned-org': { id: 56 }, '/orgs/member-org': { id: 57 }, '/users/synthetic-owner': { id: 78, type: 'User' },
      ...overrides,
    };
    expect(init?.redirect).toBe('manual');
    const key = target.pathname + target.search;
    if (!(key in results)) throw new Error(`Unexpected provider request ${key}`);
    const result = results[key];
    return result instanceof Response ? result : Response.json(result);
  });
}
const installations = (...items: unknown[]) => ({ '/user/installations?per_page=100&page=1': { installations: items } });

async function attempt(overrides: Record<string, unknown> = {}, options: { intent?: 'connect' | 'change' } = {}) {
  const started = await startGithubConnection(session, '', options);
  const input = { browser: started.browser, state: new URL(started.url).searchParams.get('state')!, code: 'synthetic-code' };
  try { return { result: await finishGithubConnection(session, input, providerFetch(overrides)), error: null }; }
  catch (error) { return { result: null, error: error as Error & { code?: string; diagnosis?: GithubConnectionDiagnosis } }; }
}
async function stored() { return (await currentGithubDiagnosis('default', session)); }
const blockers = (diagnosis: GithubConnectionDiagnosis, installationId: string) => diagnosis.installations.find(item => item.installation_id === installationId)!.blockers.map(item => item.code);

function routeContext(search = '', cookie?: string) {
  const url = new URL(`http://localhost/api/orgs/publishing/github/callback${search}`);
  return { url, params: { provider: 'github' }, cookies: { get: vi.fn((name: string) => name === 'typeroll_publishing_github' && cookie ? { value: cookie } : undefined), set: vi.fn(), delete: vi.fn() },
    request: new Request(url) };
}
const call = async (route: APIRoute, context: ReturnType<typeof routeContext>) => await route(context as unknown as Parameters<APIRoute>[0]) as Response;

describe('GitHub connection diagnosis', () => {
  it('explains the incident: owner of an organization without the App, member of one with it', async () => {
    const { error } = await attempt(installations(memberOnly));
    expect(error).toBeTruthy();
    const diagnosis = await stored();
    expect(diagnosis).toMatchObject({ outcome: 'action_required', github_user: { id: '78', login: 'synthetic-owner' }, attempted_by: 'dev-user',
      primary_action: { kind: 'install', url: 'https://github.com/apps/synthetic-publisher/installations/new' } });
    expect(diagnosis.blockers.map(item => item.code)).toEqual(['no_installation']);
    const row = diagnosis.installations[0];
    expect(row).toMatchObject({ installation_id: '35', account: { login: 'member-org', type: 'Organization', id: '57' }, usable: false });
    expect(row.blockers).toEqual([expect.objectContaining({ code: 'not_org_owner', who: 'github_owner',
      action: { kind: 'install', label: 'Choose another account', url: 'https://github.com/apps/synthetic-publisher/installations/new' } })]);
    // One plain sentence for the person; the technical explanation stays for support.
    expect(row.blockers[0].message).toBe('Only an owner of member-org can connect it.');
    expect(row.blockers[0].detail).toContain('@synthetic-owner is not an owner of member-org');
    // The card reads it from the status endpoint; nothing secret is stored or returned.
    const status = await (await call(STATUS, routeContext())).json();
    expect(status.github_diagnosis).toEqual(diagnosis);
    const raw = JSON.stringify(await getStore().getDoc(diagnosisPath));
    for (const secret of ['synthetic-user-token', 'synthetic-refresh-token', 'synthetic-installation-token', 'synthetic-client-secret', 'synthetic-code']) expect(raw).not.toContain(secret);
    expect((await getConnection('default', 'github')).status).toBe('disconnected');
  });

  it('keeps connecting a valid personal installation when an SSO organization refuses membership', async () => {
    const sso = new Response(JSON.stringify({ message: 'synthetic-provider-body' }), { status: 403,
      headers: { 'X-GitHub-SSO': 'required; url=https://github.com/orgs/owned-org/sso?authorization_request=synthetic' } });
    const { result } = await attempt({ ...installations(owned, personal), '/orgs/owned-org/memberships/synthetic-owner': sso });
    expect(result).toBe('connected');
    expect((await getConnection('default', 'github')).github).toMatchObject({ account_type: 'User', installation_id: '36' });
    const diagnosis = await stored();
    expect(diagnosis.outcome).toBe('connected');
    expect(diagnosis.installations.find(item => item.installation_id === '34')!.blockers).toEqual([expect.objectContaining({ code: 'sso_authorization_required', who: 'you',
      action: expect.objectContaining({ kind: 'link', url: 'https://github.com/orgs/owned-org/sso?authorization_request=synthetic' }) })]);
    expect(JSON.stringify(diagnosis)).not.toContain('synthetic-provider-body');
  });

  it('accepts only github.com HTTPS pages from X-GitHub-SSO', () => {
    expect(githubSsoUrl('required; url=https://github.com/orgs/a/sso?authorization_request=x')).toBe('https://github.com/orgs/a/sso?authorization_request=x');
    for (const value of ['required; url=https://evil.example/sso', 'required; url=http://github.com/orgs/a/sso', 'required; url=https://github.com.evil.example/',
      'required; url=https://user@github.com/', 'required; url=javascript:alert(1)', 'partial-results; organizations=1,2', null]) expect(githubSsoUrl(value)).toBeNull();
    expect(new ProviderError('GitHub', 403, [], { ssoUrl: 'required; url=https://evil.example/' }).ssoUrl).toBeNull();
  });

  it.each([
    ['rate limit', new Response('{}', { status: 429, headers: { 'Retry-After': '42' } }), 'github_rate_limited', 42],
    ['primary rate limit', new Response('{}', { status: 403, headers: { 'X-RateLimit-Remaining': '0', 'X-RateLimit-Reset': String(Math.floor(Date.now() / 1000) + 90) } }), 'github_rate_limited', 90],
    ['outage', new Response('{}', { status: 502 }), 'github_unavailable', undefined],
  ])('reports a GitHub %s as retryable without consuming more than the sign-in', async (_name, response, code, retryAfter) => {
    const { error } = await attempt({ '/user/installations?per_page=100&page=1': response });
    expect(error?.code).toBe(code);
    const diagnosis = await stored();
    expect(diagnosis.outcome).toBe('retryable_error');
    expect(diagnosis.blockers[0]).toMatchObject({ code, who: 'you', action: { kind: 'sign_in' } });
    if (retryAfter) expect(Math.abs(diagnosis.blockers[0].retry_after! - retryAfter)).toBeLessThanOrEqual(2);
  });

  it('reports one failing organization without hiding the others', async () => {
    const second = { ...memberOnly, account: { ...memberOnly.account, login: 'flaky-org' } };
    const { result } = await attempt({ ...installations(second, owned), '/orgs/flaky-org/memberships/synthetic-owner': new Response('{}', { status: 503 }) });
    expect(result).toBe('connected');
    expect(blockers(await stored(), '35')).toEqual(['github_unavailable']);
  });

  it('records cancellation, expired and foreign-browser returns from the callback', async () => {
    const cancelling = await startGithubConnection(session);
    const cancelled = await call(CALLBACK, routeContext(`?error=access_denied&error_description=synthetic-provider-text&state=${new URL(cancelling.url).searchParams.get('state')}`, cancelling.browser));
    expect(cancelled.headers.get('location')).toBe('/app/settings/publishing?github=sign_in_required#github');
    expect((await stored()).blockers).toEqual([expect.objectContaining({ code: 'oauth_cancelled', action: { kind: 'install', label: 'Try again', url: 'https://github.com/apps/synthetic-publisher/installations/new' } })]);
    expect(JSON.stringify(await stored())).not.toContain('synthetic-provider-text');
    const started = await startGithubConnection(session);
    const state = new URL(started.url).searchParams.get('state')!;
    await call(CALLBACK, routeContext(`?code=synthetic-code&state=${state}`, 'y'.repeat(43)));
    expect((await stored()).blockers[0].code).toBe('wrong_browser');
    await call(CALLBACK, routeContext(`?code=synthetic-code&state=${state}`));
    expect((await stored()).blockers[0].code).toBe('wrong_browser');
    await getStore().updateDoc('organizations/default/publishing_authorizations/github', { expires_at: Date.now() - 1 });
    await call(CALLBACK, routeContext(`?code=synthetic-code&state=${state}`, started.browser));
    expect((await stored()).blockers[0]).toMatchObject({ code: 'state_expired', who: 'you', action: { kind: 'install', label: 'Try again' } });
  });

  it('sends a callback without a Typeroll session to sign-in with a safe return address', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    const context = routeContext('?code=synthetic-code&state=x');
    const response = await call(CALLBACK, context);
    expect(response.status).toBe(303);
    const location = new URL(response.headers.get('location')!, 'http://localhost');
    expect(location.pathname).toBe('/login');
    // Back to this callback after sign-in, without the OAuth code; the browser binding is kept for the checks there.
    expect(location.searchParams.get('next')).toBe('/api/orgs/publishing/github/callback?state=x&signed_out=1');
    expect(response.headers.get('location')).not.toContain('synthetic-code');
    expect(context.cookies.delete).not.toHaveBeenCalled();
    expect(safeReturnPath(location.searchParams.get('next'))).toBe('/api/orgs/publishing/github/callback?state=x&signed_out=1');
    // Only that one API path is a return address.
    for (const unsafe of ['/api/orgs/publishing/github', '/api/orgs/publishing/github/callback/../permissions', '/api/orgs/switch']) expect(safeReturnPath(unsafe)).toBeNull();
    for (const unsafe of ['//evil.example/app/', 'https://evil.example/app/', '/app/\\evil', '/login', '/app/../api/x']) expect(safeReturnPath(unsafe)).toBeNull();
  });

  it.each([
    ['suspension', { ...owned, suspended_at: '2026-09-01' }, 'installation_suspended', 'https://github.com/organizations/owned-org/settings/installations/34', 'you'],
    ['missing Members access', { ...owned, permissions: { contents: 'write', administration: 'write' } }, 'membership_unverifiable', 'https://github.com/organizations/owned-org/settings/installations/34/permissions/update', 'github_owner'],
    ['pending permissions', { ...owned, permissions: { ...permissions, administration: 'read' } }, 'permissions_update_pending', 'https://github.com/organizations/owned-org/settings/installations/34/permissions/update', 'you'],
  ])('explains %s on an owned organization with a direct link', async (_name, installation, code, url, who) => {
    await attempt(installations(installation));
    const diagnosis = await stored();
    expect(diagnosis.outcome).toBe('action_required');
    expect(diagnosis.installations[0].blockers[0]).toMatchObject({ code, who, action: { kind: 'link', url } });
    if (who === 'you') expect(diagnosis.primary_action).toMatchObject({ url });
    // Ownership was proven: the fix for the owned account comes first, and choosing another account you own stays available.
    expect(diagnosis.blockers).toEqual([expect.objectContaining({ code: 'no_installation', who: 'you',
      action: who === 'you' ? expect.objectContaining({ kind: 'install', label: 'Choose another account' }) : expect.objectContaining({ kind: 'install' }) })]);
  });

  it('attributes permissions the App never requests to the publisher', async () => {
    await attempt({ ...installations({ ...owned, permissions: { ...permissions, administration: 'read' } }), '/app': { id: 12, permissions: { contents: 'write', members: 'read' } } });
    expect((await stored()).installations[0].blockers[0]).toMatchObject({ code: 'permissions_missing', who: 'publisher', action: { kind: 'contact_publisher' } });
  });

  it('explains another person’s personal account and an account claimed by another Typeroll organization', async () => {
    const someone = { ...personal, id: 37, account: { id: 99, login: 'someone-else', type: 'User' } };
    await claimAccount('another-org', 'github', '56');
    await attempt(installations(someone, owned));
    const diagnosis = await stored();
    // Typeroll cannot switch the GitHub account the browser is signed in to; the step is choosing an account the person owns.
    expect(diagnosis.installations.find(item => item.installation_id === '37')!.blockers[0]).toMatchObject({ code: 'other_users_personal_account',
      action: { kind: 'install', label: 'Choose another account', url: 'https://github.com/apps/synthetic-publisher/installations/new' } });
    const claimed = diagnosis.installations.find(item => item.installation_id === '34')!.blockers[0];
    expect(claimed).toMatchObject({ code: 'claimed_by_other_organization', who: 'typeroll_admin' });
    // The person is not a member of the organization that holds the account, so it is not named.
    expect(claimed.message).toContain('already used by another Typeroll organization');
    expect(claimed.message).not.toContain('another-org');
    // Nothing is usable and the only owned account already publishes elsewhere: nothing to fix, so the one next
    // step is installing on the account for this organization, never another person's account or an administrator.
    expect(diagnosis.primary_action).toMatchObject({ kind: 'install', label: 'Connect GitHub', url: 'https://github.com/apps/synthetic-publisher/installations/new' });
    const top = diagnosis.blockers.find(item => item.code === 'no_installation')!;
    expect(top.message).toBe('Choose the GitHub account that stores your sites.');
    expect(top.message).not.toMatch(/cannot be connected/);
  });

  it('asks to fix an owned account only when it has something to fix', async () => {
    const suspended = { ...owned, suspended_at: '2026-01-01T00:00:00Z' };
    await attempt(installations(suspended));
    const diagnosis = await stored();
    expect(diagnosis.blockers.find(item => item.code === 'no_installation')!.message).toBe('This account cannot be connected yet.');
    // The fix for the owned account ranks first.
    expect(diagnosis.primary_action).toMatchObject({ kind: 'link', url: 'https://github.com/organizations/owned-org/settings/installations/34' });
  });

  it('asks for an installation when none is visible and waits for an owner after an installation request', async () => {
    const { error } = await attempt(installations());
    expect(error?.code).toBe('no_installation');
    expect((await stored()).primary_action).toMatchObject({ kind: 'install' });
    const started = await startGithubInstallation(session);
    const state = new URL(started.url).searchParams.get('state')!;
    const response = await call(CALLBACK, routeContext(`?state=${state}&setup_action=request&installation_id=999`, started.browser));
    expect(response.headers.get('location')).toBe('/app/settings/publishing?github=waiting_on_owner#github');
    expect((await stored())).toMatchObject({ outcome: 'waiting_on_owner', blockers: [expect.objectContaining({ code: 'install_request_pending', who: 'github_owner' })] });
    // The request path never starts OAuth or trusts the installation id.
    await expect(resumeGithubInstallation(session, { state, browser: started.browser })).rejects.toMatchObject({ code: 'state_expired' });
  });

  it.each([
    ['install', 'installation_returned'], ['update', 'installation_returned'], ['request', 'install_requested'], [null, 'installation_returned'],
  ])('trusts nothing from a setup return without a matching state (setup_action=%s)', async (setupAction, returned) => {
    await attempt(installations());
    const started = await startGithubInstallation(session);
    const grantPath = 'organizations/default/publishing_authorizations/github';
    const grant = await getStore().getDoc(grantPath);
    const before = await getStore().getDoc(diagnosisPath);
    const query = `installation_id=999${setupAction ? `&setup_action=${setupAction}` : ''}`;
    // The installation id is passed on only as a hint for the card's Check again, which explains it only to a proven owner.
    const location = `/app/settings/publishing?github=${returned}${returned === 'installation_returned' ? '&installation_id=999' : ''}#github`;
    // Installed from GitHub directly: no state at all.
    const direct = routeContext(`?${query}`, started.browser);
    expect((await call(CALLBACK, direct)).headers.get('location')).toBe(location);
    expect(direct.cookies.delete).not.toHaveBeenCalled();
    // An installation link that matches nothing this browser started.
    if (setupAction) {
      const foreign = routeContext(`?${query}&state=install_${'x'.repeat(43)}`, started.browser);
      expect((await call(CALLBACK, foreign)).headers.get('location')).toBe(location);
    }
    // Nothing recorded or consumed: the installation started here can still return, and the card only checks again.
    expect(await getStore().getDoc(diagnosisPath)).toEqual(before);
    expect(await getStore().getDoc(grantPath)).toEqual(grant);
    // Match the injected installation id as a value, not as digits that a timestamp such as 09:52:55.999Z can contain.
    expect(JSON.stringify(await getStore().getDoc(diagnosisPath))).not.toMatch(/"(?:id|installation_id)":"?999"?[,}]/);
  });

  it('tells the page whether Check again can run and an installation started here is pending', async () => {
    const state = async () => (await (await call(STATUS, routeContext())).json()).github_attempt;
    expect(await state()).toEqual({ recheck_available: false, installation_started_at: null });
    await attempt(installations());
    expect(await state()).toEqual({ recheck_available: true, installation_started_at: null });
    const before = Date.now();
    const started = await startGithubInstallation(session);
    const pending = await state();
    expect(Date.parse(pending.installation_started_at)).toBeGreaterThanOrEqual(before - 1000);
    expect(pending).toEqual({
      recheck_available: true,
      installation_started_at: expect.any(String),
    });
    // Another admin sees neither this person's identity nor their installation.
    expect(await (await import('../../lib/publishing/github-connection')).githubReturnState({ orgId: 'default', userId: 'other-admin' }))
      .toEqual({ recheck_available: false, installation_started_at: null });
    await getStore().updateDoc(diagnosisPath, { identity_verified_at: Date.now() - 61 * 60 * 1000 });
    expect((await state()).recheck_available).toBe(false);
    // GitHub returned to the Setup URL: the installation is no longer pending.
    await call(CALLBACK, routeContext(`?state=${new URL(started.url).searchParams.get('state')}&setup_action=install&installation_id=36`, started.browser));
    expect((await state()).installation_started_at).toBeNull();
  });

  it('can open the installation page from any diagnosis, without a previous sign-in', async () => {
    const started = await startGithubInstallation(session);
    expect(new URL(started.url).origin + new URL(started.url).pathname).toBe('https://github.com/apps/synthetic-publisher/installations/new');
    // GitHub passes this state back to the Setup URL only because the link carries it.
    expect(new URL(started.url).searchParams.get('state')).toMatch(/^install_[\w-]{43}$/);
  });

  it('keeps connecting organizations when the App does not use expiring user tokens', async () => {
    const { result } = await attempt({ ...installations(personal, owned), '/login/oauth/access_token': { access_token: 'synthetic-user-token' } });
    expect(result).toBe('connected');
    expect((await getConnection('default', 'github')).github?.owner).toBe('owned-org');
    expect(blockers(await stored(), '36')).toEqual(['expiring_tokens_disabled']);
    expect((await stored()).installations.find(item => item.installation_id === '36')!.blockers[0].who).toBe('publisher');
  });

  it.each([
    ['incorrect_client_credentials', 'publisher_app_misconfigured', 'unavailable'],
    ['bad_verification_code', 'state_expired', 'sign_in_required'],
  ])('maps the token exchange error %s', async (oauthError, code, outcome) => {
    const { error } = await attempt({ '/login/oauth/access_token': { error: oauthError, error_description: 'synthetic-provider-text' } });
    expect(error?.code).toBe(code);
    expect(await stored()).toMatchObject({ outcome, blockers: [expect.objectContaining({ code })] });
    expect(JSON.stringify(await stored())).not.toContain('synthetic-provider-text');
  });

  it('separates missing encryption from a missing App and shows the configured App', async () => {
    vi.stubEnv('INTEGRATIONS_SECRET_KEY', '');
    expect(githubSetup()).toMatchObject({ available: false, app_configured: true, encryption_available: false, app_slug: 'synthetic-publisher' });
    const diagnosis = await currentGithubDiagnosis('default', session);
    expect(diagnosis).toMatchObject({ outcome: 'unavailable', blockers: [expect.objectContaining({ code: 'encryption_unavailable', who: 'publisher' })] });
    expect(diagnosis.blockers[0].message).toBe('GitHub cannot be connected right now.');
    expect(diagnosis.blockers[0].detail).toContain('synthetic-publisher');
    vi.stubEnv('INTEGRATIONS_SECRET_KEY', 'synthetic-encryption-key-for-tests-only-32chars');
    vi.stubEnv('TYPEROLL_PUBLISH_GITHUB_PRIVATE_KEY', '');
    expect(githubSetup()).toMatchObject({ available: false, app_configured: false, encryption_available: true });
    expect((await currentGithubDiagnosis('default', session)).blockers[0].code).toBe('publisher_app_misconfigured');
  });

  it('records a revision conflict when the connection changes during sign-in', async () => {
    const started = await startGithubConnection(session);
    await disconnect('default', 'github', (await getConnection('default', 'github')).revision);
    await expect(finishGithubConnection(session, { browser: started.browser, state: new URL(started.url).searchParams.get('state')!, code: 'c' }, providerFetch()))
      .rejects.toMatchObject({ code: 'revision_conflict' });
    // The diagnosis describes the revision of the attempt, which is no longer current.
    expect((await getStore().getDoc<any>(diagnosisPath)).blockers[0].code).toBe('revision_conflict');
  });

  it('binds the stored diagnosis to the person and the connection revision', async () => {
    await attempt(installations(memberOnly));
    expect((await currentGithubDiagnosis('default', { userId: 'other-admin' })).outcome).toBe('sign_in_required');
    expect((await currentGithubDiagnosis('default')).outcome).toBe('action_required');
    await disconnect('default', 'github', (await getConnection('default', 'github')).revision);
    expect((await stored()).outcome).toBe('sign_in_required');
  });

  it('records an OAuth error only for the sign-in that this person started in this browser', async () => {
    await attempt(installations(memberOnly));
    const before = await getStore().getDoc<any>(diagnosisPath);
    const started = await startGithubConnection(session);
    const state = new URL(started.url).searchParams.get('state')!;
    // A link from another site carries no matching state or browser cookie: nothing is recorded or consumed.
    for (const [search, cookie] of [['?error=access_denied', undefined], [`?error=access_denied&state=${state}`, undefined],
      [`?error=access_denied&state=${state}`, 'y'.repeat(43)], ['?error=access_denied&state=' + 'x'.repeat(43), started.browser],
      ['?code=synthetic-code&state=' + 'x'.repeat(43), started.browser], ['?code=synthetic-code&state=forged', started.browser]] as const) {
      const response = await call(CALLBACK, routeContext(search, cookie));
      expect(response.headers.get('location'), search).toBe('/app/settings/publishing?github=state_expired#github');
    }
    expect(await getStore().getDoc(diagnosisPath)).toEqual(before);
    const cancelled = await call(CALLBACK, routeContext(`?error=access_denied&state=${state}`, started.browser));
    expect(cancelled.headers.get('location')).toBe('/app/settings/publishing?github=sign_in_required#github');
    const raw = await getStore().getDoc<any>(diagnosisPath);
    expect(raw).toMatchObject({ blockers: [expect.objectContaining({ code: 'oauth_cancelled' })], verified_user: { id: '78', login: 'synthetic-owner' },
      identity_verified_at: before.identity_verified_at });
    // Single use: the same return cannot be recorded twice.
    expect((await call(CALLBACK, routeContext(`?error=access_denied&state=${state}`, started.browser))).headers.get('location')).toBe('/app/settings/publishing?github=state_expired#github');
  });

  it('keeps the proven GitHub identity when a later result of the same person proves none', async () => {
    await attempt(installations());
    const proven = (await getStore().getDoc<any>(diagnosisPath)).identity_verified_at;
    const started = await startGithubInstallation(session);
    await call(CALLBACK, routeContext(`?state=${new URL(started.url).searchParams.get('state')}&setup_action=request`, started.browser));
    expect(await getStore().getDoc<any>(diagnosisPath)).toMatchObject({ outcome: 'waiting_on_owner', github_user: null,
      verified_user: { id: '78', login: 'synthetic-owner' }, identity_verified_at: proven });
    // Waiting for an owner: the card checks again by itself; the one button chooses another account.
    const choose = { kind: 'install', label: 'Choose another account', url: 'https://github.com/apps/synthetic-publisher/installations/new' };
    expect((await stored()).primary_action).toEqual(choose);
    await getStore().updateDoc(diagnosisPath, { identity_verified_at: Date.now() - 61 * 60 * 1000 });
    expect((await stored()).primary_action).toEqual(choose);
  });

  it('replaces an expired account choice with an action that still works', async () => {
    const second = { ...owned, id: 37, account: { id: 58, login: 'second-org', type: 'Organization' } };
    expect((await attempt({ ...installations(owned, second), '/orgs/second-org/memberships/synthetic-owner': admin(58) })).result).toBe('select');
    expect((await stored()).outcome).toBe('choose');
    await getStore().updateDoc(diagnosisPath, { selection_expires_at: Date.now() - 1 });
    await getStore().updateDoc('organizations/default/publishing_authorizations/github_selection', { expires_at: Date.now() - 1 });
    const expired = await stored();
    expect(expired).toMatchObject({ outcome: 'sign_in_required', primary_action: { kind: 'retry', label: 'Try again' },
      blockers: [expect.objectContaining({ code: 'state_expired', message: expect.stringContaining('choice expired') })] });
    expect(await githubChoices(session)).toEqual([]);
    await getStore().updateDoc(diagnosisPath, { identity_verified_at: Date.now() - 61 * 60 * 1000 });
    expect((await stored()).primary_action).toEqual({ kind: 'install', label: 'Try again', url: 'https://github.com/apps/synthetic-publisher/installations/new' });
  });

  it('never marks a working connection as needing attention because of one person’s sign-in', async () => {
    expect((await attempt()).result).toBe('connected');
    const started = await startGithubConnection(session);
    await call(CALLBACK, routeContext(`?error=access_denied&state=${new URL(started.url).searchParams.get('state')}`, started.browser));
    // The person sees why their own sign-in stopped, with a way to try again.
    expect(await stored()).toMatchObject({ outcome: 'connected', primary_action: { kind: 'install', label: 'Try again' }, blockers: [expect.objectContaining({ code: 'oauth_cancelled' })] });
    for (const view of [await currentGithubDiagnosis('default', { userId: 'other-admin' }), await currentGithubDiagnosis('default')]) {
      expect(view).toMatchObject({ outcome: 'connected', blockers: [], github_user: null, attempted_by: null,
        installations: [expect.objectContaining({ installation_id: '34', usable: true })] });
    }
    // Neither does a different account that a published site keeps the connected one from replacing silently.
    await getStore().setDoc('organizations/default/sites/published', { name: 'Published', git_repository: 'typeroll-published' });
    const second = { ...owned, id: 35, account: { id: 57, login: 'second-org', type: 'Organization' } };
    await attempt({ ...installations(second), '/orgs/second-org/memberships/synthetic-owner': admin(57) });
    expect(blockers(await stored(), '35')).toEqual(['locked_to_account']);
    expect((await stored()).outcome).toBe('connected');
    expect((await currentGithubDiagnosis('default', { userId: 'other-admin' })).installations.map(item => item.installation_id)).toEqual(['34']);
  });

  it('shows API keys only the organization’s state, never the person’s attempt', async () => {
    const sso = new Response('{}', { status: 403, headers: { 'X-GitHub-SSO': 'required; url=https://github.com/orgs/owned-org/sso?authorization_request=synthetic' } });
    await attempt({ '/user/installations?per_page=100&page=1': sso });
    expect(JSON.stringify(await stored())).toContain('authorization_request');
    await attempt(installations(memberOnly));
    const view = await currentGithubDiagnosis('default');
    expect(view).toMatchObject({ outcome: 'action_required', github_user: null, attempted_by: null, installations: [],
      blockers: [expect.objectContaining({ code: 'no_installation' })], primary_action: { kind: 'install' } });
    expect(JSON.stringify(view)).not.toMatch(/synthetic-owner|member-org|dev-user/);
    await attempt({ '/user/installations?per_page=100&page=1': new Response('{}', { status: 403, headers: { 'X-GitHub-SSO': 'required; url=https://github.com/orgs/owned-org/sso?authorization_request=synthetic' } }) });
    expect(JSON.stringify(await currentGithubDiagnosis('default'))).not.toContain('authorization_request');
  });

  it('does not replace another admin’s GitHub sign-in that is still in progress', async () => {
    const grantPath = 'organizations/default/publishing_authorizations/github';
    await startGithubConnection({ ...session, userId: 'other-admin' });
    await expect(startGithubInstallation(session)).rejects.toMatchObject({ status: 409, code: 'github_sign_in_in_progress' });
    expect(await getStore().getDoc(grantPath)).toMatchObject({ user_id: 'other-admin' });
    await getStore().updateDoc(grantPath, { expires_at: Date.now() - 1 });
    await expect(startGithubInstallation(session)).resolves.toMatchObject({ url: expect.stringContaining('/installations/new') });
    // The person's own pending sign-in can be replaced.
    await expect(startGithubInstallation(session)).resolves.toMatchObject({ url: expect.stringContaining('/installations/new') });
  });

  it('saves a renewed personal authorization when the connection changed during sign-in', async () => {
    expect((await attempt(installations(personal))).result).toBe('connected');
    const started = await startGithubConnection(session);
    await saveConnection('default', 'github', (await getConnection('default', 'github')).revision, { github_authorization_required: true });
    const renewed = providerFetch({ ...installations(personal), '/login/oauth/access_token': { ...expiring, access_token: 'synthetic-renewed-token' } });
    expect(await finishGithubConnection(session, { browser: started.browser, state: new URL(started.url).searchParams.get('state')!, code: 'c' }, renewed)).toBe('connected');
    const connection = await getConnection('default', 'github');
    expect(connection.github_authorization_required).toBe(false);
    expect(openCredentials<{ access_token: string }>('default', 'github', connection.encrypted_credentials!).access_token).toBe('synthetic-renewed-token');
  });

  it('switches to another account silently after Change while nothing depends on the previous one', async () => {
    expect((await attempt()).result).toBe('connected');
    const second = { ...owned, id: 35, account: { id: 57, login: 'second-org', type: 'Organization' } };
    const secondProvider = { ...installations(second), '/orgs/second-org/memberships/synthetic-owner': admin(57), '/app/installations/35': second, '/orgs/second-org': { id: 57 } };
    // A site without a repository or a deployment does not depend on the account.
    await getStore().setDoc('organizations/default/sites/draft', { name: 'Draft' });
    await getStore().setDoc('organizations/default/sites/hosted', { name: 'Hosted', publishing_mode: 'hosted', git_repository: 'not-ours' });
    // A disabled build engine, and a transfer whose repository was already removed, do not either.
    await getStore().setDoc('organizations/default/publishing_private/github_build_engine', { status: 'disabled', installation_id: '34' });
    await getStore().setDoc('site_transfers/t-done', { source_org_id: 'default', status: 'completed', cleanup: { status: 'clean',
      plan: { git_repository: { owner: 'owned-org', name: 'old', installation_id: '34' } }, items: [{ kind: 'git_repository', status: 'removed' }] } });
    expect((await attempt(secondProvider, { intent: 'change' })).result).toBe('connected');
    expect(await getConnection('default', 'github')).toMatchObject({ status: 'connected', github: { owner: 'second-org', account_id: '57' } });
    expect(await stored()).toMatchObject({ outcome: 'connected', blockers: [] });
    // Both claims stay with this organization.
    await expect(claimAccount('another-org', 'github', '56')).rejects.toThrow('another Typeroll organization');
    await expect(claimAccount('another-org', 'github', '57')).rejects.toThrow('another Typeroll organization');
  });

  it('asks by name before switching accounts in any flow but Connect GitHub or Change', async () => {
    expect((await attempt()).result).toBe('connected');
    const connectedAt = (await getConnection('default', 'github')).first_connected_at;
    expect(connectedAt).toBeTruthy();
    // Reconnecting the same account keeps its first connection time.
    expect((await attempt()).result).toBe('connected');
    expect((await getConnection('default', 'github')).first_connected_at).toBe(connectedAt);
    const second = { ...owned, id: 35, account: { id: 57, login: 'second-org', type: 'Organization' } };
    const secondProvider = { ...installations(second), '/orgs/second-org/memberships/synthetic-owner': admin(57), '/app/installations/35': second, '/orgs/second-org': { id: 57 } };
    // Reconnect, Try again or a crafted link carry no intent: nothing depends on owned-org, but the person is asked.
    expect((await attempt(secondProvider)).result).toBe('select');
    const question = (await stored()).installations.find(item => item.installation_id === '35')!.blockers[0];
    expect(question).toMatchObject({ code: 'locked_to_account', message: 'Use second-org instead of owned-org?', dependent_sites: 0,
      action: { kind: 'confirm_account_change', label: 'Use second-org', installation_id: '35' } });
    expect((await getConnection('default', 'github')).github).toMatchObject({ owner: 'owned-org' });
    const fetcher = providerFetch(secondProvider);
    await expect(selectGithubOrganization(session, '35', fetcher)).rejects.toMatchObject({ code: 'account_change_confirmation_required' });
    await selectGithubOrganization(session, '35', fetcher, { confirmAccountChange: '56' });
    expect((await getConnection('default', 'github')).github).toMatchObject({ owner: 'second-org' });
    expect((await getConnection('default', 'github')).first_connected_at).not.toBe(connectedAt);
    // Saving enforces it too: a stored choice from a start without intent never switches unconfirmed.
    await getStore().setDoc('organizations/default/publishing_authorizations/github_selection', { user_id: 'dev-user', org_id: 'default', github_user: { id: 78, login: 'synthetic-owner' },
      revision: (await getConnection('default', 'github')).revision, identity_verified_at: Date.now(), expires_at: Date.now() + 60_000, consumed: false,
      choices: [{ owner: 'owned-org', installation_id: '34', account_id: '56', account_type: 'Organization' }], encrypted_tokens: null });
    await expect(selectGithubOrganization(session, '34', providerFetch())).rejects.toMatchObject({ code: 'locked_to_account' });
    expect((await getConnection('default', 'github')).github).toMatchObject({ owner: 'second-org' });
    // The intent of Connect GitHub survives the installation page: install grant, setup return, sign-in.
    const installed = await startGithubInstallation(session, { intent: 'connect' });
    const resumed = await resumeGithubInstallation(session, { state: new URL(installed.url).searchParams.get('state')!, browser: installed.browser, installationId: '34' });
    expect(resumed).toMatchObject({ intent: 'connect', installationId: '34' });
    const started = await startGithubConnection(session, '', { installationId: '34', intent: resumed.intent });
    expect(await finishGithubConnection(session, { state: new URL(started.url).searchParams.get('state')!, browser: started.browser, code: 'synthetic-code' }, providerFetch())).toBe('connected');
    expect((await getConnection('default', 'github')).github).toMatchObject({ owner: 'owned-org' });
  });

  it('counts a bound build engine, transfer cleanup and a deletion in progress as depending on the previous account', async () => {
    expect((await attempt()).result).toBe('connected');
    const second = { ...owned, id: 35, account: { id: 57, login: 'second-org', type: 'Organization' } };
    const secondProvider = { ...installations(second), '/orgs/second-org/memberships/synthetic-owner': admin(57), '/app/installations/35': second, '/orgs/second-org': { id: 57 } };
    const ask = async () => {
      expect((await attempt(secondProvider, { intent: 'change' })).result).toBe('select');
      return (await stored()).installations.find(item => item.installation_id === '35')!.blockers[0];
    };
    await getStore().setDoc('organizations/default/publishing_private/github_build_engine', { status: 'ready', installation_id: '34' });
    expect(await ask()).toMatchObject({ message: 'Switch to second-org? The GitHub build engine runs in owned-org.', dependent_sites: 0, build_engine: true,
      action: { label: 'Switch' } });
    await getStore().setDoc('organizations/default/publishing_private/github_build_engine', { status: 'disabled', installation_id: '34',
      previous: { status: 'ready', installation_id: '34' } });
    expect(await ask()).toMatchObject({ build_engine: true });
    await getStore().deleteDoc('organizations/default/publishing_private/github_build_engine');
    await getStore().setDoc('site_transfers/t-waiting', { source_org_id: 'default', status: 'completed', cleanup: { status: 'waiting_for_target',
      plan: { git_repository: { owner: 'owned-org', name: 'left', installation_id: '34' } }, items: [{ kind: 'git_repository', status: 'waiting' }] } });
    await getStore().setDoc('organizations/default/sites/leaving', { name: 'Leaving', lifecycle: { status: 'archived', deletion: { status: 'in_progress' } } });
    expect(await ask()).toMatchObject({ message: 'Switch to second-org? 2 sites keep their repositories in owned-org.', dependent_sites: 2 });
    expect((await getConnection('default', 'github')).github).toMatchObject({ owner: 'owned-org' });
  });

  it('asks one question before switching away from an account that sites depend on', async () => {
    expect((await attempt()).result).toBe('connected');
    await getStore().setDoc('organizations/default/sites/one', { name: 'One', git_repository: 'typeroll-one' });
    await getStore().setDoc('organizations/default/sites/two', { name: 'Two' });
    await getStore().setDoc('organizations/default/sites/two/deploys/d1', { status: 'success' });
    const second = { ...owned, id: 35, account: { id: 57, login: 'second-org', type: 'Organization' } };
    const secondProvider = { ...installations(second), '/orgs/second-org/memberships/synthetic-owner': admin(57), '/app/installations/35': second, '/orgs/second-org': { id: 57 } };
    expect((await attempt(secondProvider)).result).toBe('select');
    const question = (await stored()).installations.find(item => item.installation_id === '35')!.blockers[0];
    expect(question).toMatchObject({ code: 'locked_to_account', who: 'you', message: 'Switch to second-org? 2 sites keep their repositories in owned-org.',
      previous_account: { login: 'owned-org', id: '56', type: 'Organization' }, dependent_sites: 2,
      action: { kind: 'confirm_account_change', label: 'Switch', installation_id: '35' } });
    expect((await stored()).primary_action).toEqual({ kind: 'confirm_account_change', label: 'Switch', installation_id: '35' });
    expect(await githubChoices(session)).toEqual([expect.objectContaining({ installation_id: '35', account_change: { from_account_id: '56', from_owner: 'owned-org', dependent_sites: 2 } })]);
    const fetcher = providerFetch(secondProvider);
    await expect(selectGithubOrganization(session, '35', fetcher)).rejects.toMatchObject({ code: 'account_change_confirmation_required' });
    await expect(selectGithubOrganization(session, '35', fetcher, { confirmAccountChange: '57' })).rejects.toMatchObject({ code: 'account_change_confirmation_required' });
    expect(await githubChoices(session)).toHaveLength(1);
    // Keep owned-org: the question closes and nothing changes.
    await dismissGithubChoice(session);
    expect(await githubChoices(session)).toEqual([]);
    expect(await stored()).toMatchObject({ outcome: 'connected', blockers: [] });
    expect((await getConnection('default', 'github')).github).toMatchObject({ owner: 'owned-org' });
    // Switch: asked again, confirmed with the previous account.
    expect((await attempt(secondProvider)).result).toBe('select');
    await selectGithubOrganization(session, '35', fetcher, { confirmAccountChange: '56' });
    expect((await getConnection('default', 'github'))).toMatchObject({ status: 'connected', github: { owner: 'second-org', account_id: '57' } });
    expect((await stored()).outcome).toBe('connected');
    // Cross-tenant protection is unchanged: both claims stay with this organization.
    await expect(claimAccount('another-org', 'github', '57')).rejects.toThrow('another Typeroll organization');
  });

  it('treats saving the installation that is already connected as success, not a conflict', async () => {
    // A choice made at the revision before another tab connected the same installation.
    const revision = (await getConnection('default', 'github')).revision;
    const other = await startGithubConnection(session);
    expect(await finishGithubConnection(session, { browser: other.browser, state: new URL(other.url).searchParams.get('state')!, code: 'c' }, providerFetch())).toBe('connected');
    const before = await getConnection('default', 'github');
    expect(before.revision).not.toBe(revision);
    await getStore().setDoc('organizations/default/publishing_authorizations/github_selection', {
      user_id: session.userId, org_id: 'default', github_user: { id: 78, login: 'synthetic-owner' }, revision, identity_verified_at: Date.now(), expires_at: Date.now() + 60_000, consumed: false,
      choices: [{ owner: 'owned-org', installation_id: '34', account_id: '56', account_type: 'Organization' }] });
    await expect(selectGithubOrganization(session, '34', providerFetch())).resolves.toBeUndefined();
    expect(await getConnection('default', 'github')).toEqual(before);
    expect((await stored()).outcome).toBe('connected');
  });

  it('documents every blocker code at the anchor its help link uses', () => {
    const guide = readFileSync(new URL('../../../../docs-site/src/content/docs/guides/github-troubleshooting.mdx', import.meta.url), 'utf8');
    for (const code of GITHUB_BLOCKER_CODES) expect(guide, code).toContain(`### \`${code}\``);
    expect(githubBlocker('publisher_app_misconfigured').action?.url).toBe('https://typeroll.com/docs/guides/github-troubleshooting/#publisher_app_misconfigured');
  });

  it('writes one plain sentence per reason and keeps account names as GitHub spells them', () => {
    const organization = { login: 'Moveria-AB', type: 'Organization' as const, id: '57' };
    const notOwner = githubBlocker('not_org_owner', { account: organization, user: { login: 'bootingbots' } });
    expect(notOwner.message).toBe('Only an owner of Moveria-AB can connect it.');
    expect(notOwner.detail).toMatch(/^@bootingbots is not an owner of Moveria-AB\. Only an organization owner can connect it to Typeroll\./);
    expect(githubBlocker('repository_not_selected', { account: organization, installationId: '35', repositories: ['typeroll-shop'] }))
      .toMatchObject({ message: 'Select typeroll-shop for Typeroll on GitHub.', repositories: ['typeroll-shop'],
        action: { kind: 'link', label: 'Select on GitHub', url: 'https://github.com/organizations/Moveria-AB/settings/installations/35' } });
    expect(githubBlocker('repository_not_selected', { account: organization, installationId: '35', repositories: ['a', 'b'] }).detail)
      .toContain('An owner of Moveria-AB must add them under Repository access');
    expect(githubBlocker('repository_not_selected', { account: organization, installationId: '35', repositories: ['a', 'b', 'c', 'd'] }).message)
      .toBe('Select 4 repositories for Typeroll on GitHub.');
    expect(githubBlocker('permissions_missing', { account: organization, notRequested: true }).detail).toContain('Then an owner of Moveria-AB must accept the update.');
    expect(githubBlocker('repository_not_selected', { account: { ...organization, type: 'User', login: 'BootingBots' }, installationId: '36', repositories: ['a'] }).detail)
      .toContain('Only @BootingBots can add it');
    expect(GITHUB_BLOCKER_CODES).not.toContain('repository_selection_limited');
    for (const code of GITHUB_BLOCKER_CODES) {
      const blocker = githubBlocker(code, { account: organization, installationId: '35', user: { login: 'bootingbots' }, previous: { login: 'old', id: '1', type: 'Organization', connected: false }, sites: 2 });
      // One sentence, without internal concepts; the technical text is kept under detail.
      expect(blocker.message.split(/(?<=[.?!])\s+(?=[A-Z@0-9])/).length, `${code}: ${blocker.message}`).toBeLessThanOrEqual(code === 'locked_to_account' ? 2 : 1);
      expect(blocker.message, code).not.toMatch(/\b(claim|claimed|installation|installations|membership|publisher|Who acts)\b/i);
      expect(blocker.detail, code).toBeTruthy();
    }
  });

  it('gives every blocker an owner, a message and, for the person, an action', () => {
    for (const code of GITHUB_BLOCKER_CODES) {
      const blocker = githubBlocker(code, { account: { login: 'owned-org', type: 'Organization', id: '56' }, installationId: '34', previous: { login: 'old', id: '1', type: 'Organization', connected: false } });
      expect(blocker.message.length, code).toBeGreaterThan(20);
      expect(['you', 'github_owner', 'publisher', 'typeroll_admin']).toContain(blocker.who);
      expect(blocker.action, code).toBeDefined();
      if (blocker.action?.url) expect(blocker.action.url, code).toMatch(/^https:\/\/(github\.com|typeroll\.com)\//);
    }
  });
});

describe('Check again without a new sign-in', () => {
  const missing = () => new Response('{}', { status: 404 });
  const appView = (overrides: Record<string, unknown> = {}) => providerFetch({
    '/users/synthetic-owner/installation': missing(), '/orgs/member-org/installation': memberOnly, '/orgs/owned-org/installation': owned,
    '/orgs/member-org/memberships/synthetic-owner': admin(57), ...overrides });

  it('re-checks roles with App authority and offers a now-owned organization for explicit confirmation', async () => {
    await attempt(installations(memberOnly));
    const grant = await getStore().getDoc('organizations/default/publishing_authorizations/github');
    const fetcher = appView();
    const diagnosis = await recheckGithubDiagnosis(session, { person: true }, fetcher);
    expect(diagnosis).toMatchObject({ outcome: 'choose', github_user: { login: 'synthetic-owner' }, installations: [expect.objectContaining({ installation_id: '35', usable: true, blockers: [] })] });
    // Nothing is connected or consumed by a re-check; the person still confirms the account.
    expect((await getConnection('default', 'github')).status).toBe('disconnected');
    expect(await getStore().getDoc('organizations/default/publishing_authorizations/github')).toEqual(grant);
    expect(await githubChoices(session)).toEqual([expect.objectContaining({ installation_id: '35', owner: 'member-org' })]);
    for (const [url, init] of fetcher.mock.calls) {
      expect(String(url)).not.toContain('/login/oauth');
      expect((init?.headers as Record<string, string>).Authorization).not.toContain('synthetic-user-token');
    }
    await selectGithubOrganization(session, '35', fetcher);
    expect((await getConnection('default', 'github')).github?.owner).toBe('member-org');
  });

  it('still reports the role when the person is not an owner yet', async () => {
    await attempt(installations(memberOnly));
    const diagnosis = await recheckGithubDiagnosis(session, { person: true }, appView({ '/orgs/member-org/memberships/synthetic-owner': { state: 'active', role: 'member', user: { id: 78 }, organization: { id: 57 } } }));
    expect(diagnosis.outcome).toBe('action_required');
    expect(blockers(diagnosis, '35')).toEqual(['not_org_owner']);
    expect(await githubChoices(session)).toEqual([]);
  });

  it('finds an installation on an organization the person names', async () => {
    await attempt(installations(memberOnly));
    const diagnosis = await recheckGithubDiagnosis(session, { person: true, owner: 'owned-org' }, appView({ '/orgs/owned-org/memberships/synthetic-owner': admin(56),
      '/orgs/member-org/memberships/synthetic-owner': { state: 'active', role: 'member', user: { id: 78 }, organization: { id: 57 } } }));
    expect(diagnosis.outcome).toBe('choose');
    expect(diagnosis.installations.find(item => item.installation_id === '34')?.usable).toBe(true);
    await expect(recheckGithubDiagnosis({ ...session, orgId: 'default' }, { person: true, owner: 'not a login' })).rejects.toThrow('address name');
  });

  it('does not reveal anything about a named organization the person does not own', async () => {
    await claimAccount('another-org', 'github', '90');
    await attempt(installations(memberOnly));
    const foreign = { ...owned, id: 40, account: { id: 90, login: 'foreign-org', type: 'Organization' }, repository_selection: 'selected', suspended_at: '2026-09-01', permissions: { members: 'read' } };
    const check = async (overrides: Record<string, unknown>) => {
      // Each check runs after the five-second throttle.
      await getStore().updateDoc(diagnosisPath, { rechecked_at: Date.now() - 60_000 });
      return recheckGithubDiagnosis(session, { person: true, owner: 'foreign-org' }, appView({ '/app/installations/40/access_tokens': { token: 'synthetic-installation-token' },
        '/orgs/member-org/memberships/synthetic-owner': { state: 'active', role: 'member', user: { id: 78 }, organization: { id: 57 } }, ...overrides }));
    };
    const answers = [
      await check({ '/orgs/foreign-org/installation': foreign, '/orgs/foreign-org/memberships/synthetic-owner': missing() }),
      // A second check does not reveal it either: the hidden account is never stored as one to re-check.
      await check({ '/orgs/foreign-org/installation': foreign, '/orgs/foreign-org/memberships/synthetic-owner': missing() }),
      await check({ '/orgs/foreign-org/installation': { ...foreign, permissions: {} } }),
      await check({ '/orgs/foreign-org/installation': missing() }),
    ];
    for (const diagnosis of answers) {
      expect(diagnosis.installations.map(item => item.installation_id)).toEqual(['35']);
      expect(diagnosis.blockers.map(item => item.code)).toEqual(['not_org_owner', 'no_installation']);
      expect(diagnosis.blockers[0]).toEqual(answers[0].blockers[0]);
      expect(JSON.stringify(diagnosis)).not.toMatch(/installation_suspended|repository_not_selected|permissions|claimed_by_other_organization|"40"/);
    }
    expect(answers[0].blockers[0].detail).toContain('Either the App is not installed on foreign-org or you are not an owner of it');
    expect((await getStore().getDoc<any>(diagnosisPath)).accounts).toEqual([{ login: 'member-org', type: 'Organization', origin: 'oauth' }]);
  });

  it('explains installation settings only to a proven owner of the account', async () => {
    await claimAccount('another-org', 'github', '57');
    await attempt(installations({ ...memberOnly, suspended_at: '2026-09-01', repository_selection: 'selected' }));
    expect(blockers(await stored(), '35')).toEqual(['not_org_owner']);
    // Once the person proves they own a named organization, it is explained and re-checked like the others.
    await getStore().updateDoc(diagnosisPath, { rechecked_at: null });
    const diagnosis = await recheckGithubDiagnosis(session, { person: true, owner: 'owned-org' }, appView({ '/orgs/owned-org/memberships/synthetic-owner': admin(56),
      '/orgs/member-org/installation': { ...memberOnly, suspended_at: '2026-09-01' }, '/orgs/member-org/memberships/synthetic-owner': { state: 'active', role: 'member', user: { id: 78 }, organization: { id: 57 } } }));
    expect(blockers(diagnosis, '35')).toEqual(['not_org_owner']);
    expect(blockers(diagnosis, '34')).toEqual([]);
    expect((await getStore().getDoc<any>(diagnosisPath)).accounts).toContainEqual({ login: 'owned-org', type: 'Organization', origin: 'owned' });
  });

  it('asks for a sign-in when the proven identity is older than an hour or belongs to someone else', async () => {
    await attempt(installations(memberOnly));
    const fetcher = appView();
    expect((await recheckGithubDiagnosis({ ...session, userId: 'other-admin' }, { person: true }, fetcher)).primary_action).toMatchObject({ kind: 'sign_in' });
    // An API key cannot act as the person; it receives the organization's state.
    expect(await recheckGithubDiagnosis({ ...session, userId: 'api-key:abc' }, { person: false }, fetcher))
      .toMatchObject({ outcome: 'action_required', github_user: null, attempted_by: null, installations: [] });
    await getStore().updateDoc(diagnosisPath, { identity_verified_at: Date.now() - 61 * 60 * 1000 });
    const expired = await recheckGithubDiagnosis(session, { person: true }, fetcher);
    expect(expired.primary_action).toEqual({ kind: 'sign_in', label: 'Continue on GitHub' });
    expect(blockers(expired, '35')).toEqual(['not_org_owner']);
    expect(fetcher).not.toHaveBeenCalled();
    // The sign-in is what the card shows after reloading, too.
    expect((await stored()).primary_action).toEqual({ kind: 'sign_in', label: 'Continue on GitHub' });
  });

  it('checks again after an owner approves an installation request, within the hour of the sign-in', async () => {
    await attempt(installations());
    const started = await startGithubInstallation(session);
    await call(CALLBACK, routeContext(`?state=${new URL(started.url).searchParams.get('state')}&setup_action=request`, started.browser));
    expect((await stored()).outcome).toBe('waiting_on_owner');
    // The owner approved: GitHub now shows the installation to the App, and the person is an owner.
    const diagnosis = await recheckGithubDiagnosis(session, { person: true, owner: 'member-org' }, appView());
    expect(diagnosis).toMatchObject({ outcome: 'choose', installations: [expect.objectContaining({ installation_id: '35', usable: true })] });
    expect(await stored()).toMatchObject({ outcome: 'choose' });
  });

  it('stores a re-check after the 24-hour diagnosis expiry and never reports a failed store as connected', async () => {
    expect((await attempt()).result).toBe('connected');
    await getStore().updateDoc(diagnosisPath, { expires_at: Date.now() - 1, sequence: 7 });
    const suspended = providerFetch({ '/app/installations/34': { ...owned, suspended_at: '2026-09-30' } });
    expect((await recheckGithubDiagnosis({ ...session, userId: 'api-key:abc' }, { person: false }, suspended)).outcome).toBe('needs_attention');
    expect(await storedGithubDiagnosis('default')).toMatchObject({ outcome: 'needs_attention', sequence: 8 });
    // A concurrent result recorded first: this check's own result is still returned.
    await getStore().updateDoc(diagnosisPath, { rechecked_at: null });
    vi.spyOn(getStore(), 'compareAndUpdateDoc').mockResolvedValue(null);
    expect((await recheckGithubDiagnosis({ ...session, userId: 'api-key:abc' }, { person: false }, suspended)).outcome).toBe('needs_attention');
  });

  it('keeps a choice from Check again valid only within the hour of the sign-in', async () => {
    await attempt(installations(memberOnly));
    const verifiedAt = Date.now() - 59 * 60 * 1000;
    await getStore().updateDoc(diagnosisPath, { identity_verified_at: verifiedAt });
    expect((await recheckGithubDiagnosis(session, { person: true }, appView())).outcome).toBe('choose');
    const selectionPath = 'organizations/default/publishing_authorizations/github_selection';
    const selection = await getStore().getDoc<any>(selectionPath);
    expect(selection.expires_at).toBe(verifiedAt + 60 * 60 * 1000);
    expect((await getStore().getDoc<any>(diagnosisPath)).selection_expires_at).toBe(verifiedAt + 60 * 60 * 1000);
    // Ownership is re-verified at save only for an identity proven within the hour.
    await getStore().updateDoc(selectionPath, { identity_verified_at: Date.now() - 61 * 60 * 1000 });
    await expect(selectGithubOrganization(session, '35', appView())).rejects.toMatchObject({ code: 'state_expired' });
    expect((await getConnection('default', 'github')).status).toBe('disconnected');
  });

  it('throttles repeated checks for five seconds per organization', async () => {
    await attempt(installations(memberOnly));
    const first = await recheckGithubDiagnosis(session, { person: true }, appView());
    const fetcher = appView();
    const second = await recheckGithubDiagnosis(session, { person: true }, fetcher);
    expect(fetcher).not.toHaveBeenCalled();
    expect(second).toEqual(first);
  });

  it('names the one confirmation a ready personal account needs, not a sign-in', async () => {
    await attempt(installations(memberOnly));
    const diagnosis = await recheckGithubDiagnosis(session, { person: true }, appView({ '/users/synthetic-owner/installation': personal,
      '/orgs/member-org/memberships/synthetic-owner': { state: 'active', role: 'member', user: { id: 78 }, organization: { id: 57 } } }));
    expect(diagnosis.primary_action).toEqual({ kind: 'sign_in', label: 'Connect @synthetic-owner' });
    expect(diagnosis.installations.find(item => item.installation_id === '36')).toMatchObject({ usable: true, account: { type: 'User' } });
    expect(await githubChoices(session)).toEqual([]);
    expect((await stored()).primary_action).toEqual({ kind: 'sign_in', label: 'Connect @synthetic-owner' });
    // Sign-in wording only once no GitHub identity is trusted any more.
    await getStore().updateDoc(diagnosisPath, { identity_verified_at: Date.now() - 61 * 60 * 1000 });
    expect((await stored()).primary_action).toEqual({ kind: 'sign_in', label: 'Sign in to GitHub to connect @synthetic-owner' });
  });

  it('adds a publisher note when an installation started here never returned to the callback', async () => {
    await attempt(installations());
    const started = await startGithubInstallation(session);
    const grantPath = 'organizations/default/publishing_authorizations/github';
    // Installed on GitHub after the person started the installation here.
    const ready = appView({ '/users/synthetic-owner/installation': { ...personal, created_at: new Date().toISOString(), updated_at: new Date().toISOString() } });
    // Within two minutes GitHub may still be returning: no note.
    expect((await recheckGithubDiagnosis(session, { person: true }, ready)).blockers.map(item => item.code)).toEqual([]);
    // Three minutes later, with the App installed on the person's own account and no callback, the Setup URL is probably missing.
    await getStore().updateDoc(grantPath, { expires_at: Date.now() + 7 * 60 * 1000 });
    await getStore().updateDoc(diagnosisPath, { rechecked_at: null });
    const diagnosis = await recheckGithubDiagnosis(session, { person: true }, ready);
    expect(diagnosis).toMatchObject({ outcome: 'action_required', primary_action: { kind: 'sign_in', label: 'Connect @synthetic-owner' } });
    expect(diagnosis.blockers).toEqual([expect.objectContaining({ code: 'setup_url_missing', who: 'publisher',
      action: { kind: 'contact_publisher', label: 'How to fix this', url: 'https://typeroll.com/docs/guides/github-troubleshooting/#setup_url_missing' } })]);
    expect(diagnosis.blockers[0].detail).toContain('Setup URL (http://localhost/api/orgs/publishing/github/callback, with “Redirect on update”)');
    // Other admins and API keys see the publisher note too.
    expect((await currentGithubDiagnosis('default')).blockers.map(item => item.code)).toEqual(['setup_url_missing']);
    // Nothing installed on an account the person owns: no note, only the installation step.
    await getStore().updateDoc(diagnosisPath, { rechecked_at: null });
    expect((await recheckGithubDiagnosis(session, { person: true }, appView())).blockers.map(item => item.code)).toEqual(['no_installation']);
    // A return to the callback consumes the installation; afterwards there is nothing to report.
    await call(CALLBACK, routeContext(`?state=${new URL(started.url).searchParams.get('state')}&setup_action=install&installation_id=36`, started.browser));
    await getStore().updateDoc(diagnosisPath, { rechecked_at: null });
    expect((await recheckGithubDiagnosis(session, { person: true }, ready)).blockers).toEqual([]);
  });

  it('adds no publisher note for an account that already had the App, or after a return to the Setup URL', async () => {
    await attempt(installations());
    await startGithubInstallation(session);
    // Three minutes later, nothing has returned to the callback.
    await getStore().updateDoc('organizations/default/publishing_authorizations/github', { expires_at: Date.now() + 7 * 60 * 1000 });
    // Installed and last changed long before the installation started here: GitHub showed its settings, where Save
    // stays disabled until something changes, so it never called the Setup URL. The Setup URL is not the cause.
    const earlier = { ...personal, created_at: '2026-01-05T10:00:00Z', updated_at: '2026-02-01T10:00:00Z' };
    const before = await recheckGithubDiagnosis(session, { person: true }, appView({ '/users/synthetic-owner/installation': earlier }));
    expect(before).toMatchObject({ outcome: 'action_required', primary_action: { kind: 'sign_in', label: 'Connect @synthetic-owner' }, blockers: [] });
    // Without times from GitHub nothing shows that the person installed anything here.
    await getStore().updateDoc(diagnosisPath, { rechecked_at: null });
    expect((await recheckGithubDiagnosis(session, { person: true }, appView({ '/users/synthetic-owner/installation': personal }))).blockers).toEqual([]);
    // GitHub returned to the Setup URL without Typeroll's state and named the installation: that return proves GitHub
    // calls the Setup URL, even though the installation started here is still pending.
    const now = new Date().toISOString();
    const returned = await call(CALLBACK, routeContext('?setup_action=install&installation_id=36'));
    expect(returned.headers.get('location')).toBe('/app/settings/publishing?github=installation_returned&installation_id=36#github');
    await getStore().updateDoc(diagnosisPath, { rechecked_at: null });
    const hinted = await recheckGithubDiagnosis(session, { person: true, installationId: '36' },
      appView({ '/app/installations/36': { ...personal, created_at: now, updated_at: now } }));
    expect(hinted).toMatchObject({ outcome: 'action_required', primary_action: { kind: 'sign_in' }, installations: [expect.objectContaining({ installation_id: '36' })] });
    expect(hinted.blockers.map(item => item.code)).not.toContain('setup_url_missing');
    expect((await currentGithubDiagnosis('default')).blockers.map(item => item.code)).toEqual([]);
  });

  it('decides from GitHub’s installation times whether the App changed after the installation started', () => {
    const since = Date.parse('2026-12-14T09:00:00Z');
    expect(changedSince({ created_at: '2026-12-14T09:01:00Z' }, since)).toBe(true);
    expect(changedSince({ created_at: '2026-01-01T00:00:00Z', updated_at: '2026-12-14T09:00:00Z' }, since)).toBe(true);
    expect(changedSince({ created_at: '2026-01-01T00:00:00Z', updated_at: '2026-12-14T08:59:59Z' }, since)).toBe(false);
    expect(changedSince({}, since)).toBe(false);
    expect(changedSince({ created_at: 'not a time', updated_at: 1765702800000 }, since)).toBe(false);
  });

  it('re-checks a saved connection with App authority, also for API keys', async () => {
    expect((await attempt()).result).toBe('connected');
    const suspended = await recheckGithubDiagnosis({ ...session, userId: 'api-key:abc' }, { person: false }, providerFetch({ '/app/installations/34': { ...owned, suspended_at: '2026-09-30' } }));
    expect(suspended).toMatchObject({ outcome: 'needs_attention', installations: [expect.objectContaining({ usable: false, blockers: [expect.objectContaining({ code: 'installation_suspended' })] })] });
    // The state of a saved connection is shared with every publishing admin.
    expect((await currentGithubDiagnosis('default', { userId: 'other-admin' })).outcome).toBe('needs_attention');
  });

  it('serves the portal re-check only to same-origin publishing admins', async () => {
    await attempt(installations(memberOnly));
    vi.stubGlobal('fetch', appView());
    const request = (origin: string, body: unknown) => {
      const context = routeContext();
      context.request = new Request('http://localhost/api/orgs/publishing/github/diagnosis', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin }, body: JSON.stringify(body) });
      return context;
    };
    expect((await call(RECHECK, request('https://elsewhere.test', { action: 'recheck' }))).status).toBe(403);
    expect((await call(RECHECK, request('http://localhost', { action: 'other' }))).status).toBe(400);
    const response = await call(RECHECK, request('http://localhost', { action: 'recheck' }));
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect((await response.json()).diagnosis.outcome).toBe('choose');
    expect((await (await call(DIAGNOSIS, routeContext())).json()).diagnosis.outcome).toBe('choose');
    await getStore().updateDoc('organizations/default/members/dev-user', { role: 'editor' });
    expect((await call(RECHECK, request('http://localhost', { action: 'recheck' }))).status).toBe(403);
  });
});

// Production, December 2026: @bootingbots connects a new Typeroll organization. The App is installed on
// Moveria-AB (member only), the Typeroll organization and bootingbots (both already used by other Typeroll
// organizations), and the person installs it on Pulsello, choosing Pulsello on GitHub's installation page.
describe('The account chosen on GitHub is the one that is connected', () => {
  const user = { id: 78, login: 'bootingbots' };
  const org = (id: number, login: string, accountId: number) => ({ id, app_id: 12, account: { id: accountId, login, type: 'Organization' }, repository_selection: 'all', suspended_at: null, permissions });
  const moveria = org(101, 'Moveria-AB', 201);
  const typeroll = org(190351803, 'Typeroll', 202);
  const pulsello = org(191829604, 'Pulsello', 203);
  const own = { id: 160961505, app_id: 12, account: { id: 78, login: 'bootingbots', type: 'User' }, repository_selection: 'all', suspended_at: null, permissions: { contents: 'write', administration: 'write' } };
  const member = (orgId: number) => ({ state: 'active', role: 'member', user: { id: 78 }, organization: { id: orgId } });
  const github = (overrides: Record<string, unknown> = {}) => providerFetch({
    '/user': user, '/user/installations?per_page=100&page=1': { installations: [moveria, typeroll, own, pulsello] },
    '/orgs/Moveria-AB/memberships/bootingbots': member(201), '/orgs/Typeroll/memberships/bootingbots': admin(202), '/orgs/Pulsello/memberships/bootingbots': admin(203),
    '/app/installations/191829604': pulsello, '/app/installations/191829604/access_tokens': { token: 'synthetic-installation-token' },
    '/app/installations/101': moveria, '/app/installations/101/access_tokens': { token: 'synthetic-installation-token' },
    '/app/installations/190351803': typeroll, '/app/installations/190351803/access_tokens': { token: 'synthetic-installation-token' },
    '/orgs/Pulsello': { id: 203 }, '/orgs/Typeroll': { id: 202 },
    ...overrides });
  beforeEach(async () => {
    // The Typeroll GitHub organization is used by a Typeroll organization this person does not belong to; their
    // personal account by one they are an owner of.
    await claimAccount('typeroll', 'github', '202');
    await claimAccount('autopilot-sverige-ab-4', 'github', '78');
    await getStore().setDoc('organizations/autopilot-sverige-ab-4', { name: 'Autopilot Sverige AB' });
    await getStore().setDoc('organizations/autopilot-sverige-ab-4/members/dev-user', { role: 'owner' });
    await getStore().setDoc('organizations/typeroll', { name: 'Typeroll internal' });
  });
  const signIn = async (fetcher: typeof fetch, options: { installationId?: string } = {}) => {
    const started = await startGithubConnection(session, '', options);
    const input = { browser: started.browser, state: new URL(started.url).searchParams.get('state')!, code: 'synthetic-code' };
    try { return await finishGithubConnection(session, input, fetcher); } catch (error) { return error as Error & { code?: string }; }
  };

  it('connects Pulsello right after it was chosen on GitHub, and shows no other account', async () => {
    // Connect GitHub opens GitHub's installation page.
    expect((await currentGithubDiagnosis('default', session)).primary_action).toEqual({ kind: 'install', label: 'Connect GitHub' });
    const started = await startGithubInstallation(session);
    const state = new URL(started.url).searchParams.get('state')!;
    // GitHub returns to the Setup URL with the installation the person chose.
    const returned = routeContext(`?state=${state}&setup_action=install&installation_id=191829604`, started.browser);
    const location = new URL((await call(CALLBACK, returned)).headers.get('location')!);
    expect(location.origin + location.pathname).toBe('https://github.com/login/oauth/authorize');
    const browser = returned.cookies.set.mock.calls[0][1];
    // GitHub lists every installation the person can see; only the chosen one is evaluated and connected.
    const fetcher = github();
    expect(await finishGithubConnection(session, { state: location.searchParams.get('state')!, browser, code: 'synthetic-code' }, fetcher)).toBe('connected');
    expect((await getConnection('default', 'github')).github).toMatchObject({ owner: 'Pulsello', installation_id: '191829604', account_id: '203' });
    const diagnosis = await stored();
    expect(diagnosis).toMatchObject({ outcome: 'connected', blockers: [], installations: [expect.objectContaining({ installation_id: '191829604', usable: true })] });
    expect(diagnosis.installations).toHaveLength(1);
    expect(JSON.stringify(await getStore().getDoc(diagnosisPath))).not.toMatch(/Moveria|Autopilot|"Typeroll"/);
    // Unrelated organizations were never asked about.
    expect(fetcher.mock.calls.map(([url]) => String(url)).filter(url => /Moveria|Typeroll\//.test(url))).toEqual([]);
  });

  it('explains only the chosen account when it cannot be connected, and names a Typeroll organization the person belongs to', async () => {
    const error = await signIn(github(), { installationId: '160961505' });
    expect(error).toMatchObject({ code: 'claimed_by_other_organization' });
    const diagnosis = await stored();
    expect(diagnosis.installations.map(item => item.account.login)).toEqual(['bootingbots']);
    const claim = diagnosis.installations[0].blockers[0];
    expect(claim.code).toBe('claimed_by_other_organization');
    expect(claim.message).toBe('@bootingbots already publishes for Autopilot Sverige AB.');
    expect(claim.detail).toContain('Publish these sites from Autopilot Sverige AB, or choose another account you own');
    // The next step is the person's own: choose another account they own.
    expect(diagnosis.primary_action).toMatchObject({ kind: 'install', label: 'Choose another account' });
    // Other publishing admins and API keys see neither the account nor the other organization.
    expect(JSON.stringify(await currentGithubDiagnosis('default'))).not.toMatch(/bootingbots|Autopilot/);
  });

  it('never makes another owner’s organization the next step when nothing can be connected', async () => {
    // Before Pulsello had the App: an unbound sign-in sees Moveria-AB (member only) and two accounts used elsewhere.
    expect(await signIn(github({ '/user/installations?per_page=100&page=1': { installations: [moveria, typeroll, own] } }))).toBeInstanceOf(Error);
    const diagnosis = await stored();
    expect(diagnosis.outcome).toBe('action_required');
    // Every account the person owns already publishes elsewhere: one step, installing on the account for this organization.
    expect(diagnosis.primary_action).toMatchObject({ kind: 'install', label: 'Connect GitHub' });
    expect(diagnosis.blockers).toEqual([expect.objectContaining({ code: 'no_installation', who: 'you', message: 'Choose the GitHub account that stores your sites.' })]);
    expect(diagnosis.blockers[0].message).not.toMatch(/Moveria|bootingbots|Typeroll /);
    const claims = Object.fromEntries(diagnosis.installations.map(item => [item.account.login, item.blockers.map(blocker => blocker.message).join(' ')]));
    expect(claims.bootingbots).toContain('already publishes for Autopilot Sverige AB');
    // Not a member of the organization that holds the Typeroll account: it is not named.
    expect(claims.Typeroll).toContain('already used by another Typeroll organization');
    expect(claims.Typeroll).not.toContain('Typeroll internal');
  });

  it('finds the installation chosen on GitHub with Check again after a return without Typeroll’s state', async () => {
    await signIn(github({ '/user/installations?per_page=100&page=1': { installations: [moveria, typeroll, own] } }));
    const app = (overrides: Record<string, unknown> = {}) => github({ '/users/bootingbots/installation': own, '/orgs/Moveria-AB/installation': moveria,
      '/orgs/Typeroll/installation': typeroll, ...overrides });
    // Installed from GitHub directly: the setup return carries no state, only the installation id.
    const returned = await call(CALLBACK, routeContext('?setup_action=install&installation_id=191829604'));
    expect(returned.headers.get('location')).toBe('/app/settings/publishing?github=installation_returned&installation_id=191829604#github');
    const diagnosis = await recheckGithubDiagnosis(session, { person: true, installationId: '191829604' }, app());
    expect(diagnosis).toMatchObject({ outcome: 'choose', blockers: [], installations: [expect.objectContaining({ installation_id: '191829604', usable: true })] });
    expect(diagnosis.installations).toHaveLength(1);
    expect(await githubChoices(session)).toEqual([expect.objectContaining({ installation_id: '191829604', owner: 'Pulsello' })]);
    await selectGithubOrganization(session, '191829604', app());
    expect((await getConnection('default', 'github')).github).toMatchObject({ owner: 'Pulsello' });
  });

  it('keeps the accounts the sign-in showed after a hinted Check again', async () => {
    await signIn(github({ '/user/installations?per_page=100&page=1': { installations: [moveria, typeroll, own] } }));
    const shown = [{ login: 'Moveria-AB', type: 'Organization', origin: 'oauth' }, { login: 'Typeroll', type: 'Organization', origin: 'oauth' },
      { login: 'bootingbots', type: 'User', origin: 'oauth' }];
    expect((await getStore().getDoc<any>(diagnosisPath)).accounts).toEqual(shown);
    const app = github({ '/users/bootingbots/installation': own, '/orgs/moveria-ab/installation': moveria, '/orgs/typeroll/installation': typeroll,
      '/orgs/pulsello/installation': pulsello });
    // A hint the person does not own (any link can carry one) changes nothing in the identity.
    await recheckGithubDiagnosis(session, { person: true, installationId: '101' }, app);
    expect((await getStore().getDoc<any>(diagnosisPath)).accounts).toEqual(shown);
    // A hint the person proves they own adds that account and keeps the others.
    await getStore().updateDoc(diagnosisPath, { rechecked_at: null });
    await recheckGithubDiagnosis(session, { person: true, installationId: '191829604' }, app);
    expect((await getStore().getDoc<any>(diagnosisPath)).accounts).toEqual([...shown, { login: 'Pulsello', type: 'Organization', origin: 'owned' }]);
    // Check again without the hint still re-reads every account the sign-in showed.
    await getStore().updateDoc(diagnosisPath, { rechecked_at: null });
    const later = await recheckGithubDiagnosis(session, { person: true }, app);
    expect(later.installations.map(item => item.account.login).sort()).toEqual(['Moveria-AB', 'Pulsello', 'Typeroll', 'bootingbots']);
  });

  it('reveals nothing about a hinted installation the person does not own', async () => {
    await signIn(github({ '/user/installations?per_page=100&page=1': { installations: [own] } }));
    const answers = [];
    for (const overrides of [{ '/orgs/Moveria-AB/memberships/bootingbots': member(201) }, { '/app/installations/101': new Response('{}', { status: 404 }) }]) {
      await getStore().updateDoc(diagnosisPath, { rechecked_at: null });
      answers.push(await recheckGithubDiagnosis(session, { person: true, installationId: '101' }, github(overrides)));
    }
    for (const diagnosis of answers) {
      expect(diagnosis.installations).toEqual([]);
      expect(diagnosis.blockers).toEqual([expect.objectContaining({ code: 'no_installation', who: 'you', action: expect.objectContaining({ kind: 'install', label: 'Choose another account' }) })]);
      expect(JSON.stringify(diagnosis)).not.toMatch(/Moveria|"101"/);
    }
    expect(answers[0]).toEqual({ ...answers[1], checked_at: answers[0].checked_at });
    await expect(recheckGithubDiagnosis(session, { person: true, installationId: 'not-an-id' })).rejects.toMatchObject({ status: 400 });
  });

  it('binds a sign-in from the card to the installation chosen on GitHub', async () => {
    vi.stubGlobal('fetch', github());
    const context = routeContext();
    context.request = new Request('http://localhost/api/orgs/publishing/github', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'http://localhost' },
      body: JSON.stringify({ chosen_installation_id: '191829604' }) });
    const { authorization_url: url } = await (await call(PROVIDER, context)).json();
    expect(new URL(url).pathname).toBe('/login/oauth/authorize');
    expect(await getStore().getDoc('organizations/default/publishing_authorizations/github')).toMatchObject({ installation_id: '191829604' });
    const browser = context.cookies.set.mock.calls[0][1];
    // Nothing tied the installation to this organization: the sign-in offers it, and only an explicit choice connects it.
    expect(await finishGithubConnection(session, { state: new URL(url).searchParams.get('state')!, browser, code: 'synthetic-code' }, github())).toBe('select');
    expect((await getConnection('default', 'github')).status).toBe('disconnected');
    expect((await stored()).outcome).toBe('choose');
    await selectGithubOrganization(session, '191829604', github());
    expect((await getConnection('default', 'github')).github?.owner).toBe('Pulsello');
    // An installation the person cannot see is never connected in its place.
    await disconnect('default', 'github', (await getConnection('default', 'github')).revision);
    const error = await signIn(github({ '/user/installations?per_page=100&page=1': { installations: [moveria] } }), { installationId: '191829604' });
    expect(error).toMatchObject({ code: 'no_installation' });
    expect((await stored()).blockers[0].message).toBe('The account you chose cannot be connected.');
  });
});

// Incident 2026-12-12: claims were written only for connections saved after claims existed. The personal account
// bootingbots had been connected to another organization since 2026-09-11 without a claim, so the portal offered
// it to this organization too. Every saved connection, connected or disconnected, now holds its account.
describe('GitHub accounts saved before claims existed', () => {
  const user = { id: 60662805, login: 'bootingbots' };
  const own = { id: 160961505, app_id: 12, account: { id: 60662805, login: 'bootingbots', type: 'User' }, repository_selection: 'all', suspended_at: null,
    permissions: { contents: 'write', administration: 'write' } };
  const github = () => providerFetch({ '/user': user, '/user/installations?per_page=100&page=1': { installations: [own] },
    '/app/installations/160961505': own, '/app/installations/160961505/access_tokens': { token: 'synthetic-installation-token' }, '/users/bootingbots': { id: 60662805, type: 'User' } });
  const legacy = (orgId: string, accountId: string, status: 'connected' | 'disconnected', connectedAt = '2026-09-11T10:00:00.000Z') =>
    getStore().setDoc(`organizations/${orgId}/publishing_connections/github`, { status, revision: `${orgId}-revision`, connected_at: connectedAt, connected_by: 'someone',
      github: { app_id: '12', installation_id: '160961505', account_id: accountId, owner: 'bootingbots', account_type: 'User' }, encrypted_credentials: null });
  const signIn = async () => {
    const started = await startGithubConnection(session, '', { installationId: '160961505' });
    const input = { browser: started.browser, state: new URL(started.url).searchParams.get('state')!, code: 'synthetic-code' };
    try { return await finishGithubConnection(session, input, github()); } catch (error) { return error as Error & { code?: string }; }
  };
  beforeEach(async () => {
    for (const [id, name] of [['default', 'Pulsello'], ['autopilot-sverige-ab-4', 'Autopilot Sverige AB']]) await getStore().setDoc(`organizations/${id}`, { name });
  });

  it('refuses an account another organization connected before claims existed, and backfills its claim', async () => {
    await legacy('autopilot-sverige-ab-4', '60662805', 'connected');
    expect(await getStore().getDoc('publishing_account_claims/github-60662805')).toBeNull();
    const error = await signIn();
    expect(error).toMatchObject({ code: 'claimed_by_other_organization' });
    expect((await getConnection('default', 'github')).status).toBe('disconnected');
    const diagnosis = await stored();
    expect(diagnosis.installations[0].blockers.map(item => item.code)).toEqual(['claimed_by_other_organization']);
    // Not a member of the other organization: it is not named.
    expect(diagnosis.installations[0].blockers[0].message).toBe('@bootingbots is already used by another Typeroll organization.');
    expect(diagnosis.primary_action).toMatchObject({ kind: 'install', label: 'Choose another account' });
    expect(await getStore().getDoc('publishing_account_claims/github-60662805')).toMatchObject({ org_id: 'autopilot-sverige-ab-4' });
    // Saving it directly is refused too.
    await expect(claimAccount('default', 'github', '60662805')).rejects.toMatchObject({ code: 'claimed_by_other_organization' });
  });

  it('treats a disconnected connection saved before claims as holding its account', async () => {
    await legacy('autopilot-sverige-ab-4', '60662805', 'disconnected');
    expect(await signIn()).toMatchObject({ code: 'claimed_by_other_organization' });
    expect((await getConnection('default', 'github')).status).toBe('disconnected');
  });

  it('backfills idempotently: a claim is never replaced, a connected organization wins an old tie, and conflicts are recorded', async () => {
    await legacy('autopilot-sverige-ab-4', '60662805', 'disconnected', '2026-01-01T00:00:00.000Z');
    await getStore().setDoc('organizations/third', { name: 'Third' });
    await legacy('third', '60662805', 'connected', '2026-10-01T00:00:00.000Z');
    await getStore().setDoc('organizations/default/publishing_connections/github', { status: 'disconnected', revision: 'r',
      github: { app_id: '12', installation_id: '191829604', account_id: '203', owner: 'Pulsello' } });
    await getStore().setDoc('publishing_account_claims/github-999', { org_id: 'someone-else' });
    expect(await advanceGithubClaimsBackfill()).toBe(true);
    expect(await getStore().getDoc('publishing_account_claims/github-60662805')).toMatchObject({ org_id: 'third' });
    expect(await getStore().getDoc('publishing_account_claims/github-203')).toMatchObject({ org_id: 'default' });
    expect(await getStore().getDoc(GITHUB_CLAIMS_BACKFILL_PATH)).toMatchObject({ phase: 'complete', accounts: 2, conflicts: 1, organizations: 3, lease: null });
    // Both Organizations that saved bootingbots are reported with the claim holder; nothing is moved.
    expect(await getStore().getDoc(githubClaimConflictPath('60662805'))).toMatchObject({ account_id: '60662805', claim_holder: 'third',
      organizations: [{ org_id: 'third', status: 'connected' }, { org_id: 'autopilot-sverige-ab-4', status: 'disconnected' }] });
    expect(await getStore().getDoc(githubClaimConflictPath('203'))).toBeNull();
    const before = await getStore().getDoc('publishing_account_claims/github-60662805');
    // Later changes never move a claim, and the scan runs once.
    await legacy('autopilot-sverige-ab-4', '60662805', 'connected');
    expect(await advanceGithubClaimsBackfill()).toBe(true);
    expect(await getStore().getDoc('publishing_account_claims/github-60662805')).toEqual(before);
    expect(await getStore().getDoc('publishing_account_claims/github-999')).toMatchObject({ org_id: 'someone-else' });
    expect(await githubAccountHolder('60662805')).toBe('third');
    expect(await githubAccountHolder('424242')).toBeNull();
  });

  it('prefers the earliest known first connection, and reports a claim held by an Organization without the connection', async () => {
    await getStore().setDoc('organizations/third', { name: 'Third' });
    await getStore().setDoc('organizations/autopilot-sverige-ab-4/publishing_connections/github', { status: 'connected', revision: 'a', connected_at: '2026-01-05T00:00:00.000Z',
      github: { app_id: '12', installation_id: '160961505', account_id: '60662805', owner: 'bootingbots', account_type: 'User' } });
    // Reconnected later, but first connected earlier.
    await getStore().setDoc('organizations/third/publishing_connections/github', { status: 'connected', revision: 't', connected_at: '2026-11-01T00:00:00.000Z',
      first_connected_at: '2026-01-01T00:00:00.000Z', github: { app_id: '12', installation_id: '160961505', account_id: '60662805', owner: 'bootingbots', account_type: 'User' } });
    await getStore().setDoc('organizations/default/publishing_connections/github', { status: 'connected', revision: 'd', connected_at: '2026-02-01T00:00:00.000Z',
      github: { app_id: '12', installation_id: '7', account_id: '700', owner: 'Seven' } });
    await getStore().setDoc('publishing_account_claims/github-700', { org_id: 'someone-else' });
    expect(await advanceGithubClaimsBackfill()).toBe(true);
    expect(await githubAccountHolder('60662805')).toBe('third');
    expect(await getStore().getDoc(githubClaimConflictPath('700'))).toMatchObject({ claim_holder: 'someone-else', organizations: [{ org_id: 'default' }] });
  });

  it('runs in bounded, resumable steps over many organizations under a lease, never guessing an unclaimed account', async () => {
    const ids = Array.from({ length: 1205 }, (_, index) => `org-${String(index).padStart(4, '0')}`);
    for (const id of ids) await getStore().setDoc(`organizations/${id}`, { name: id });
    // Two more Organizations (default, autopilot-sverige-ab-4) sort first. Early in the order: account 1001 in org-0003. Late in the order: bootingbots in org-1200 and account 1002 in org-1204.
    await legacy('org-0003', '1001', 'connected');
    await legacy('org-1200', '60662805', 'disconnected');
    await legacy('org-1204', '1002', 'connected');
    await getStore().setDoc('publishing_account_claims/github-5005', { org_id: 'default' });
    // Another request holds the lease: this one does nothing and waits for it.
    await getStore().setDoc(GITHUB_CLAIMS_BACKFILL_PATH, { phase: 'scan', cursor: '', lease: { id: 'other', expires_at: Date.now() + 60_000 }, organizations: 0, accounts: 0, conflicts: 0 });
    expect(await advanceGithubClaimsBackfill(1)).toBe(false);
    expect(await getStore().getDoc(GITHUB_CLAIMS_BACKFILL_PATH)).toMatchObject({ cursor: '', lease: { id: 'other' } });
    // A partial backfill: a claimed account is unaffected, an account another Organization saved is held, an account
    // nobody has scanned yet is neither offered nor claimed.
    await getStore().setDoc(GITHUB_CLAIMS_BACKFILL_PATH, { phase: 'scan', cursor: '', lease: null, organizations: 0, accounts: 0, conflicts: 0 });
    expect(await advanceGithubClaimsBackfill(1)).toBe(false);
    expect(await getStore().getDoc(GITHUB_CLAIMS_BACKFILL_PATH)).toMatchObject({ phase: 'scan', cursor: 'org-0197', organizations: 200, lease: null });
    await getStore().updateDoc(GITHUB_CLAIMS_BACKFILL_PATH, { lease: { id: 'other', expires_at: Date.now() + 60_000 } }); // held elsewhere again
    expect(await githubAccountHolder('5005', 'default')).toBe('default');
    expect(await githubAccountHolder('1001', 'default')).toBe('org-0003');
    await expect(claimAccount('default', 'github', '1001')).rejects.toMatchObject({ code: 'claimed_by_other_organization' });
    await expect(githubAccountHolder('60662805', 'default')).rejects.toMatchObject({ code: 'account_check_pending' });
    await expect(claimAccount('default', 'github', '60662805')).rejects.toMatchObject({ code: 'account_check_pending' });
    expect(await getStore().getDoc('publishing_account_claims/github-60662805')).toBeNull();
    // The Organization that saved an account is not answered by its own record either, until the scan is complete.
    await expect(githubAccountHolder('1001', 'org-0003')).rejects.toMatchObject({ code: 'account_check_pending' });
    // An expired lease is taken over. Each request does a bounded amount of work, resuming from the cursor.
    await getStore().updateDoc(GITHUB_CLAIMS_BACKFILL_PATH, { lease: { id: 'other', expires_at: Date.now() - 1 } });
    const listed = vi.spyOn(getStore(), 'listDocs');
    expect(await advanceGithubClaimsBackfill()).toBe(false);
    expect(listed.mock.calls.filter(([collection]) => collection === 'organizations')).toHaveLength(2);
    expect(await getStore().getDoc(GITHUB_CLAIMS_BACKFILL_PATH)).toMatchObject({ phase: 'scan', cursor: 'org-0597', organizations: 600 });
    listed.mockRestore();
    let requests = 0;
    while (!await advanceGithubClaimsBackfill()) requests++;
    expect(requests).toBeGreaterThanOrEqual(2);
    expect(await getStore().getDoc(GITHUB_CLAIMS_BACKFILL_PATH)).toMatchObject({ phase: 'complete', organizations: 1207, accounts: 3, conflicts: 0, lease: null });
    expect(await githubAccountHolder('60662805', 'default')).toBe('org-1200');
    expect(await githubAccountHolder('1002', 'default')).toBe('org-1204');
    expect(await githubAccountHolder('1001', 'org-0003')).toBe('org-0003');
    expect(await githubAccountHolder('424242', 'default')).toBeNull();
  }, 60_000);

  it('asks to try again, without connecting, while the account cannot be checked yet', async () => {
    await getStore().setDoc(GITHUB_CLAIMS_BACKFILL_PATH, { phase: 'scan', cursor: '', lease: { id: 'other', expires_at: Date.now() + 60_000 } });
    const error = await signIn();
    expect(error).toMatchObject({ code: 'account_check_pending' });
    expect((await getConnection('default', 'github')).status).toBe('disconnected');
    const diagnosis = await stored();
    expect(diagnosis.installations[0].blockers.map(item => item.code)).toEqual(['account_check_pending']);
    expect(diagnosis.primary_action).toMatchObject({ kind: 'sign_in', label: 'Try again' });
    expect(await getStore().getDoc('publishing_account_claims/github-60662805')).toBeNull();
  });

  it('still connects an account nobody holds', async () => {
    expect(await signIn()).toBe('connected');
    expect((await getConnection('default', 'github')).github).toMatchObject({ account_id: '60662805', owner: 'bootingbots' });
    expect(await githubAccountHolder('60662805')).toBe('default');
  });
});

// Incident 2026-12-12: a person started connecting GitHub in Pulsello and installed the App on GitHub. GitHub
// returned without Typeroll's state (or after their Typeroll session ended); they signed in, landed in their default
// organization, and the card's next step connected the installation there without asking. A flow now completes only
// in the organization where it started; any other organization asks one question that names both sides.
describe('A GitHub connection is saved only in the organization the person chose', () => {
  const user = { id: 78, login: 'bootingbots' };
  const pulselloInstallation = { id: 191829604, app_id: 12, account: { id: 203, login: 'Pulsello', type: 'Organization' }, repository_selection: 'all', suspended_at: null, permissions };
  const pulselloOrg = { ...session, orgId: 'pulsello' };
  const github = (overrides: Record<string, unknown> = {}) => providerFetch({
    '/user': user, '/user/installations?per_page=100&page=1': { installations: [pulselloInstallation] },
    '/orgs/Pulsello/memberships/bootingbots': admin(203), '/orgs/Pulsello': { id: 203 },
    '/app/installations/191829604': pulselloInstallation, '/app/installations/191829604/access_tokens': { token: 'synthetic-installation-token' },
    '/users/bootingbots/installation': new Response('{}', { status: 404 }), ...overrides });
  const grant = (orgId: string) => getStore().getDoc<Record<string, unknown>>(`organizations/${orgId}/publishing_authorizations/github`);
  const activeOrganization = (context: ReturnType<typeof routeContext>) => {
    const call = context.cookies.set.mock.calls.find(([name]) => name === 'typeroll_organization');
    return call ? JSON.parse(call[1] as string).orgId : null;
  };
  const location = (response: Response) => new URL(response.headers.get('location')!, 'http://localhost');
  beforeEach(async () => {
    await getStore().setDoc('organizations/default', { name: 'Autopilot Sverige AB' });
    await getStore().setDoc('organizations/pulsello', { name: 'Pulsello AB' });
    await getStore().setDoc('organizations/pulsello/members/dev-user', { role: 'owner' });
  });

  it('reproduces the incident: a return without Typeroll’s state connects nothing in the active organization until the person confirms it there', async () => {
    // Connect GitHub in Pulsello opens GitHub's installation page: a pending intent in Pulsello.
    await startGithubInstallation(pulselloOrg, { intent: 'connect' });
    // An earlier GitHub sign-in by the same person in Autopilot, the default organization, within the hour.
    const earlier = await startGithubConnection(session);
    await finishGithubConnection(session, { state: new URL(earlier.url).searchParams.get('state')!, browser: earlier.browser, code: 'synthetic-code' },
      github({ '/user/installations?per_page=100&page=1': { installations: [] } })).catch(() => undefined);
    // GitHub returns to the Setup URL without Typeroll's state while Autopilot is active.
    const returned = routeContext('?setup_action=install&installation_id=191829604');
    expect((await call(CALLBACK, returned)).headers.get('location')).toBe('/app/settings/publishing?github=installation_returned&installation_id=191829604#github');
    expect(activeOrganization(returned)).toBeNull();
    // The card checks again by itself: a choice, nothing saved.
    expect(await recheckGithubDiagnosis(session, { person: true, installationId: '191829604' }, github({ '/orgs/Pulsello/installation': pulselloInstallation })))
      .toMatchObject({ outcome: 'choose' });
    expect((await getConnection('default', 'github')).status).toBe('disconnected');
    // Continue on GitHub from the card: the sign-in proves who the person is and still connects nothing.
    vi.stubGlobal('fetch', github());
    const context = routeContext();
    context.request = new Request('http://localhost/api/orgs/publishing/github', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'http://localhost' },
      body: JSON.stringify({ chosen_installation_id: '191829604' }) });
    const { authorization_url: url } = await (await call(PROVIDER, context)).json();
    expect(await grant('default')).toMatchObject({ org_id: 'default', installation_id: '191829604', confirm_choice: true });
    expect(await finishGithubConnection(session, { state: new URL(url).searchParams.get('state')!, browser: context.cookies.set.mock.calls[0][1], code: 'synthetic-code' }, github()))
      .toBe('select');
    expect((await getConnection('default', 'github')).status).toBe('disconnected');
    expect(await stored()).toMatchObject({ outcome: 'choose', installations: [expect.objectContaining({ installation_id: '191829604', usable: true })] });
    expect(await githubChoices(session)).toEqual([expect.objectContaining({ owner: 'Pulsello', installation_id: '191829604' })]);
    // Pulsello's own flow is untouched, and nothing was saved there either.
    expect(await grant('pulsello')).toMatchObject({ kind: 'install', org_id: 'pulsello', consumed: false, intent: 'connect' });
    expect((await getConnection('pulsello', 'github')).status).toBe('disconnected');
    // Only the explicit Connect for Autopilot connects it to Autopilot.
    await selectGithubOrganization(session, '191829604', github());
    expect((await getConnection('default', 'github')).github).toMatchObject({ owner: 'Pulsello', installation_id: '191829604' });
  });

  it('continues an installation return with valid state in the organization where it started, and makes it active again', async () => {
    const started = await startGithubInstallation(pulselloOrg, { intent: 'connect' });
    const state = new URL(started.url).searchParams.get('state')!;
    // Autopilot is active when GitHub returns (another tab, or a new Typeroll sign-in).
    const returned = routeContext(`?state=${state}&setup_action=install&installation_id=191829604`, started.browser);
    const next = location(await call(CALLBACK, returned));
    expect(next.origin + next.pathname).toBe('https://github.com/login/oauth/authorize');
    expect(activeOrganization(returned)).toBe('pulsello');
    expect(await grant('pulsello')).toMatchObject({ org_id: 'pulsello', installation_id: '191829604', intent: 'connect', consumed: false });
    expect(await grant('default')).toBeNull();
    const browser = returned.cookies.set.mock.calls.find(([name]) => name === 'typeroll_publishing_github')![1];
    expect(await finishGithubConnection(pulselloOrg, { state: next.searchParams.get('state')!, browser, code: 'synthetic-code' }, github())).toBe('connected');
    expect((await getConnection('pulsello', 'github')).github).toMatchObject({ owner: 'Pulsello', installation_id: '191829604' });
    expect((await getConnection('default', 'github')).status).toBe('disconnected');
  });

  it('finishes a sign-in started in another organization there, never in the active one', async () => {
    const started = await startGithubConnection(pulselloOrg, '', { intent: 'connect' });
    vi.stubGlobal('fetch', github());
    const returned = routeContext(`?code=synthetic-code&state=${new URL(started.url).searchParams.get('state')}`, started.browser);
    expect((await call(CALLBACK, returned)).headers.get('location')).toBe('/app/settings/publishing?github=connected#github');
    expect(activeOrganization(returned)).toBe('pulsello');
    expect((await getConnection('pulsello', 'github')).github).toMatchObject({ owner: 'Pulsello' });
    expect((await getConnection('default', 'github')).status).toBe('disconnected');
    expect(await getStore().getDoc(diagnosisPath)).toBeNull();
  });

  it('connects nothing anywhere when the person is no longer an owner or admin where the flow started', async () => {
    vi.stubGlobal('fetch', github());
    for (const kind of ['install', 'sign_in'] as const) {
      await getStore().setDoc('organizations/pulsello/members/dev-user', { role: 'owner' });
      const started = kind === 'install' ? await startGithubInstallation(pulselloOrg, { intent: 'connect' }) : await startGithubConnection(pulselloOrg, '', { intent: 'connect' });
      await getStore().setDoc('organizations/pulsello/members/dev-user', { role: 'editor' });
      const state = new URL(started.url).searchParams.get('state');
      const returned = routeContext(kind === 'install' ? `?state=${state}&setup_action=install&installation_id=191829604` : `?code=synthetic-code&state=${state}`, started.browser);
      expect((await call(CALLBACK, returned)).headers.get('location')).toBe('/app/settings/publishing?github=state_expired#github');
      expect(activeOrganization(returned)).toBeNull();
      expect(returned.cookies.delete).toHaveBeenCalled();
    }
    expect(await grant('default')).toBeNull();
    for (const orgId of ['default', 'pulsello']) expect((await getConnection(orgId, 'github')).status).toBe('disconnected');
    expect(await getStore().getDoc(diagnosisPath)).toBeNull();
  });

  it('asks in the active organization, connecting nothing, when the organization where the flow started removed the person', async () => {
    const installing = await startGithubInstallation(pulselloOrg, { intent: 'connect' });
    // Removing a member also removes the organization from their list, so the flow cannot be found any more.
    await getStore().deleteDoc('organizations/pulsello/members/dev-user');
    await getStore().deleteDoc('user_organizations/dev-user/organizations/pulsello');
    const returned = routeContext(`?state=${new URL(installing.url).searchParams.get('state')}&setup_action=install&installation_id=191829604`, installing.browser);
    // The card then asks whether to connect the account to Autopilot, naming both; nothing is connected by itself.
    expect((await call(CALLBACK, returned)).headers.get('location')).toBe('/app/settings/publishing?github=installation_returned&installation_id=191829604#github');
    expect(activeOrganization(returned)).toBeNull();
    for (const orgId of ['default', 'pulsello']) expect((await getConnection(orgId, 'github')).status).toBe('disconnected');
  });

  it('after the Typeroll session ended on GitHub, signs in and continues the installation in the organization where it started', async () => {
    const started = await startGithubInstallation(pulselloOrg, { intent: 'connect' });
    const state = new URL(started.url).searchParams.get('state')!;
    vi.stubEnv('NODE_ENV', 'production');
    const signedOut = routeContext(`?state=${state}&setup_action=install&installation_id=191829604&code=synthetic-installation-code`, started.browser);
    const login = location(await call(CALLBACK, signedOut));
    expect(login.pathname).toBe('/login');
    const next = login.searchParams.get('next')!;
    // The original callback, without GitHub's installation-time code; the browser binding stays.
    expect(next).toBe(`/api/orgs/publishing/github/callback?state=${state}&setup_action=install&installation_id=191829604`);
    expect(safeReturnPath(next)).toBe(next);
    expect(signedOut.cookies.delete).not.toHaveBeenCalled();
    vi.unstubAllEnvs();
    for (const [name, value] of Object.entries({ INTEGRATIONS_SECRET_KEY: 'synthetic-encryption-key-for-tests-only-32chars', PORTAL_PUBLIC_URL: 'http://localhost',
      TYPEROLL_PUBLISH_GITHUB_APP_ID: '12', TYPEROLL_PUBLISH_GITHUB_CLIENT_ID: 'synthetic-client', TYPEROLL_PUBLISH_GITHUB_CLIENT_SECRET: 'synthetic-client-secret',
      TYPEROLL_PUBLISH_GITHUB_PRIVATE_KEY: privateKey, TYPEROLL_PUBLISH_GITHUB_APP_SLUG: 'synthetic-publisher' })) vi.stubEnv(name, value);
    // Signed in again, the default organization is active; the flow continues in Pulsello.
    const resumed = routeContext(next.slice('/api/orgs/publishing/github/callback'.length), started.browser);
    const authorize = location(await call(CALLBACK, resumed));
    expect(authorize.origin + authorize.pathname).toBe('https://github.com/login/oauth/authorize');
    expect(activeOrganization(resumed)).toBe('pulsello');
    expect(await grant('pulsello')).toMatchObject({ org_id: 'pulsello', installation_id: '191829604', intent: 'connect' });
  });

  it('after the Typeroll session ended during a sign-in, returns to the organization where it started without carrying the OAuth code', async () => {
    const started = await startGithubConnection(pulselloOrg, '', { intent: 'connect' });
    const state = new URL(started.url).searchParams.get('state')!;
    vi.stubEnv('NODE_ENV', 'production');
    const signedOut = routeContext(`?code=synthetic-code&state=${state}`, started.browser);
    const response = await call(CALLBACK, signedOut);
    expect(response.headers.get('location')).not.toContain('synthetic-code');
    const next = location(response).searchParams.get('next')!;
    expect(next).toBe(`/api/orgs/publishing/github/callback?state=${state}&signed_out=1`);
    vi.unstubAllEnvs();
    vi.stubEnv('INTEGRATIONS_SECRET_KEY', 'synthetic-encryption-key-for-tests-only-32chars');
    const resumed = routeContext(next.slice('/api/orgs/publishing/github/callback'.length), started.browser);
    expect((await call(CALLBACK, resumed)).headers.get('location')).toBe('/app/settings/publishing?github=session_expired#github');
    expect(activeOrganization(resumed)).toBe('pulsello');
    // Single use: the sign-in is closed and nothing was connected or recorded anywhere.
    expect(await grant('pulsello')).toMatchObject({ consumed: true, encrypted_verifier: null });
    for (const orgId of ['default', 'pulsello']) expect((await getConnection(orgId, 'github')).status).toBe('disconnected');
    const again = routeContext(next.slice('/api/orgs/publishing/github/callback'.length), started.browser);
    expect((await call(CALLBACK, again)).headers.get('location')).toBe('/app/settings/publishing?github=state_expired#github');
    // Another browser cannot use the state to switch organizations.
    const elsewhere = routeContext(next.slice('/api/orgs/publishing/github/callback'.length), 'z'.repeat(43));
    expect((await call(CALLBACK, elsewhere)).headers.get('location')).toBe('/app/settings/publishing?github=state_expired#github');
    expect(activeOrganization(elsewhere)).toBeNull();
  });

  it('binds every pending flow and account choice to the organization it was started in', async () => {
    // A Pulsello flow copied to Autopilot, as if keyed only by the person, matches nothing there.
    const installing = await startGithubInstallation(pulselloOrg, { intent: 'connect' });
    await getStore().setDoc('organizations/default/publishing_authorizations/github', (await grant('pulsello'))!);
    await expect(resumeGithubInstallation(session, { state: new URL(installing.url).searchParams.get('state')!, browser: installing.browser, setupAction: 'install', installationId: '191829604' }))
      .rejects.toMatchObject({ unrecorded: true, blocker: expect.objectContaining({ code: 'state_expired' }) });
    expect(await (await import('../../lib/publishing/github-connection')).pendingGithubInstallation(session)).toBeNull();
    // A sign-in stored before flows named their organization matches nothing either.
    const signingIn = await startGithubConnection(session);
    const { org_id: _ignored, ...legacy } = (await grant('default'))!;
    await getStore().setDoc('organizations/default/publishing_authorizations/github', legacy);
    await expect(finishGithubConnection(session, { state: new URL(signingIn.url).searchParams.get('state')!, browser: signingIn.browser, code: 'synthetic-code' }, github()))
      .rejects.toMatchObject({ unrecorded: true });
    expect((await getConnection('default', 'github')).status).toBe('disconnected');
    // Account choices made for Pulsello are offered and selectable only in Pulsello.
    const { storeGithubSelection } = await import('../../lib/publishing/github-connection');
    await storeGithubSelection(pulselloOrg, { user: { id: '78', login: 'bootingbots' }, verifiedAt: Date.now() }, (await getConnection('pulsello', 'github')).revision,
      [{ owner: 'Pulsello', installation_id: '191829604', account_id: '203', account_type: 'Organization' }]);
    await getStore().setDoc('organizations/default/publishing_authorizations/github_selection',
      (await getStore().getDoc('organizations/pulsello/publishing_authorizations/github_selection'))!);
    expect(await githubChoices(session)).toEqual([]);
    await expect(selectGithubOrganization(session, '191829604', github())).rejects.toMatchObject({ blocker: expect.objectContaining({ code: 'state_expired' }) });
    expect((await getConnection('default', 'github')).status).toBe('disconnected');
    expect(await githubChoices(pulselloOrg)).toEqual([expect.objectContaining({ owner: 'Pulsello' })]);
  });
});

describe('Only select repositories', () => {
  const selected = { ...owned, repository_selection: 'selected' };
  const listing = (...names: string[]) => ({ '/installation/repositories?per_page=100&page=1': { total_count: names.length, repository_selection: 'selected', repositories: names.map(name => ({ name })) } });
  /** A site that has published, so its repository exists in owned-org. */
  async function publishedSite(id: string, repository: string) {
    await getStore().setDoc(`organizations/default/sites/${id}`, { name: id, git_repository: repository });
    await getStore().setDoc(`organizations/default/sites/${id}/deploys/d1`, { status: 'succeeded' });
  }
  /** owned-org was connected before and then disconnected: reconnecting it keeps its repositories. */
  async function previouslyConnected() {
    expect((await attempt()).result).toBe('connected');
    await disconnect('default', 'github', (await getConnection('default', 'github')).revision);
  }

  it('connects a selected installation when nothing depends on existing repositories', async () => {
    expect((await attempt({ ...installations(selected), '/app/installations/34': selected })).result).toBe('connected');
    expect(await getConnection('default', 'github')).toMatchObject({ status: 'connected', github: { owner: 'owned-org', installation_id: '34' } });
    expect(await stored()).toMatchObject({ outcome: 'connected', blockers: [] });
  });

  it('names the existing repositories a reconnected account must select, and connects once they are', async () => {
    await previouslyConnected();
    await publishedSite('shop', 'typeroll-shop');
    await getStore().setDoc('organizations/default/publishing_private/github_build_engine', { status: 'ready', owner: 'owned-org', installation_id: '34', github: { repo: 'typeroll-github-builder-abc' } });
    const provider = { ...installations(selected), '/app/installations/34': selected };
    const { error } = await attempt({ ...provider, ...listing('typeroll', 'typeroll-shop') });
    expect(error).toMatchObject({ code: 'repository_not_selected' });
    const diagnosis = await stored();
    expect(diagnosis.installations[0].blockers).toEqual([expect.objectContaining({ code: 'repository_not_selected', who: 'you',
      message: 'Select typeroll-github-builder-abc for Typeroll on GitHub.', repositories: ['typeroll-github-builder-abc'],
      action: { kind: 'link', label: 'Select on GitHub', url: 'https://github.com/organizations/owned-org/settings/installations/34' } })]);
    expect(diagnosis.primary_action).toMatchObject({ label: 'Select on GitHub' });
    expect(JSON.stringify([diagnosis.blockers, diagnosis.installations])).not.toMatch(/Allow all|access to all repositories/);
    expect((await getConnection('default', 'github')).status).toBe('disconnected');
    // Selected on GitHub: the same account connects.
    expect((await attempt({ ...provider, ...listing('typeroll', 'typeroll-shop', 'typeroll-github-builder-abc') })).result).toBe('connected');
  });

  it('checks the selection again when the account is saved', async () => {
    await previouslyConnected();
    const second = { ...owned, id: 35, account: { id: 57, login: 'second-org', type: 'Organization' } };
    const provider = { ...installations(selected, second), '/app/installations/34': selected, ...listing('typeroll'),
      '/orgs/second-org/memberships/synthetic-owner': admin(57), '/app/installations/35': second, '/orgs/second-org': { id: 57 } };
    expect((await attempt(provider)).result).toBe('select');
    // A site published meanwhile: its repository is not selected.
    await publishedSite('shop', 'typeroll-shop');
    await expect(selectGithubOrganization(session, '34', providerFetch(provider))).rejects.toMatchObject({ code: 'repository_not_selected',
      blocker: { repositories: ['typeroll-shop'] } });
    expect((await getConnection('default', 'github')).status).toBe('disconnected');
  });

  it('does not ask a new account for the previous account’s repositories', async () => {
    await previouslyConnected();
    await publishedSite('shop', 'typeroll-shop');
    const second = { ...selected, id: 35, account: { id: 57, login: 'second-org', type: 'Organization' } };
    const provider = { ...installations(second), '/orgs/second-org/memberships/synthetic-owner': admin(57), '/app/installations/35': second, '/orgs/second-org': { id: 57 } };
    expect((await attempt(provider, { intent: 'change' })).result).toBe('select');
    expect(blockers(await stored(), '35')).toEqual(['locked_to_account']);
  });

  it('Check again finds a repository removed from the selection of a working connection', async () => {
    expect((await attempt()).result).toBe('connected');
    await publishedSite('shop', 'typeroll-shop');
    const fetcher = providerFetch({ '/app/installations/34': selected, ...listing('typeroll') });
    const diagnosis = await recheckGithubDiagnosis({ orgId: 'default', userId: 'dev-user' }, { person: true }, fetcher);
    expect(diagnosis.outcome).toBe('needs_attention');
    expect(diagnosis.installations[0].blockers).toEqual([expect.objectContaining({ code: 'repository_not_selected', repositories: ['typeroll-shop'] })]);
    expect(diagnosis.repository_access?.map(option => option.mode)).toEqual(['placeholder', 'existing', 'all']);
  });
});
