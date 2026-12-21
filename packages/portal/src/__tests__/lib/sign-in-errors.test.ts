// A provider sign-in that fails on its return to the portal: Better Auth's own error page is never shown, the
// sign-in page explains the failure in plain words and offers to sign in again (or continues when the browser is
// signed in after all), provider-only sign-in does not loop, and the log says which code it was. Offline: the
// provider is the fake of helpers/oidc-provider.ts.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReadWriteStore } from '../../lib/datastore';
import { Browser, ORIGIN, memoryStore } from '../helpers/identity';
import { OIDC_CLIENT, OIDC_ISSUER, fakeOidcProvider, type FakeOidcProvider, type OidcPerson } from '../helpers/oidc-provider';
import { createPortalAuth, type PortalAuth } from '../../lib/identity/portal-auth';
import { _setAccountMailSenderForTests } from '../../lib/identity/account-mail';
import { isExpectedSignInError, oauthErrorMessage, signInErrorReference } from '../../lib/auth-errors';
import { signedInLoginRedirect } from '../../lib/identity/login-page';
import { SIGN_IN_ATTEMPT_LIMIT, providerOnlyLogin, signInModeFor } from '../../lib/identity/provider-only';
import { safeReturnPath } from '../../lib/return-path';

const SECRET = 'test-auth-secret-0123456789abcdef-0123456789';
const PROVIDER_ID = 'example-id';
const OIDC = {
  providerId: PROVIDER_ID, name: 'Example ID', issuer: OIDC_ISSUER,
  discoveryUrl: `${OIDC_ISSUER}/.well-known/openid-configuration`, ...OIDC_CLIENT,
};
const PERSON: OidcPerson = { sub: 'person-1', email: 'ada@example.test', email_verified: true, name: 'Ada' };

let store: ReadWriteStore;
let provider: FakeOidcProvider;
let warnings: string[];
let errors: string[];

function portalAuth(): PortalAuth {
  return createPortalAuth({ secret: SECRET, baseURL: ORIGIN, store: () => store, oidc: OIDC });
}

/** Start a sign-in as the login form does, and the provider's answer: the callback path the provider would return to. */
async function startSignIn(browser: Browser, next = '/app/sites') {
  const started = await browser.post('/api/auth/sign-in/social', {
    provider: PROVIDER_ID, callbackURL: next, errorCallbackURL: `/login?provider=${PROVIDER_ID}&next=${encodeURIComponent(next)}`,
  });
  expect(started.status).toBe(200);
  const authorization = provider.authorize((await started.json() as { url: string }).url);
  const state = authorization.searchParams.get('state')!;
  return { state, callback: `/api/auth/callback/${PROVIDER_ID}?code=synthetic-code&state=${encodeURIComponent(state)}` };
}

async function sessionUser(browser: Browser) {
  return ((await (await browser.request('/api/auth/get-session')).json()) as { user: { email: string } } | null)?.user ?? null;
}

/** The structured log lines of an event. */
const logged = (lines: string[], event: string) => lines.map(line => { try { return JSON.parse(line) as Record<string, unknown>; } catch { return null; } })
  .filter((line): line is Record<string, unknown> => line?.event === event);

beforeEach(() => {
  store = memoryStore();
  _setAccountMailSenderForTests(async () => {});
  provider = fakeOidcProvider();
  provider.state.person = PERSON;
  vi.stubGlobal('fetch', provider.fetch);
  warnings = [];
  errors = [];
  vi.spyOn(console, 'warn').mockImplementation((...args: unknown[]) => { warnings.push(args.map(String).join(' ')); });
  vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => { errors.push(args.map(String).join(' ')); });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); _setAccountMailSenderForTests(null); });

describe('a provider return that fails', () => {
  it('goes to the sign-in page, not Better Auth\'s error page, when its sign-in state is gone', async () => {
    const auth = portalAuth();
    const browser = new Browser(auth.handler);
    const { callback } = await startSignIn(browser);
    // The first return signs in; the same return again (another tab, reload, back button) has no state left.
    expect((await browser.request(callback)).headers.get('location')).toBe('/app/sites');
    const again = await browser.request(callback);
    expect(again.status).toBe(302);
    expect(again.headers.get('location')).toBe(`${ORIGIN}/login?error=state_mismatch`);
    // The browser is still signed in, so the sign-in page continues instead of showing the error.
    expect(await sessionUser(browser)).toMatchObject({ email: 'ada@example.test' });
    expect(signedInLoginRedirect({ emailVerified: true, orgId: 'org-1' }, null, 'standard')).toBe('/app');

    // A provider page opened again from a bookmark or history, in a browser that never started that sign-in.
    const stranger = await new Browser(auth.handler, '198.51.100.9').request(`/api/auth/callback/${PROVIDER_ID}?code=synthetic-code&state=unknown-state`);
    expect(stranger.headers.get('location')).toBe(`${ORIGIN}/login?error=state_mismatch`);
    // An old link to Better Auth's error page lands there too.
    const old = await new Browser(auth.handler).request('/api/auth/error?error=state_mismatch');
    expect(old.status).toBe(302);
    expect(old.headers.get('location')).toBe(`${ORIGIN}/login?error=state_mismatch`);
  });

  it('keeps the sign-in\'s own error page and return path when the state is there but not this browser\'s', async () => {
    const auth = portalAuth();
    const { callback } = await startSignIn(new Browser(auth.handler));
    // The provider's return opens in a browser without the sign-in's cookie (another browser, or cookies refused).
    const elsewhere = await new Browser(auth.handler, '198.51.100.10').request(callback);
    expect(elsewhere.headers.get('location')).toBe(`/login?provider=${PROVIDER_ID}&next=%2Fapp%2Fsites&error=state_mismatch`);
  });

  it('returns provider errors and failed code exchanges to the sign-in page of that sign-in', async () => {
    const auth = portalAuth();
    const browser = new Browser(auth.handler);
    const cancelled = await startSignIn(browser);
    const denied = await browser.request(`/api/auth/callback/${PROVIDER_ID}?error=access_denied&error_description=The+user+said+no&state=${encodeURIComponent(cancelled.state)}`);
    expect(denied.headers.get('location')).toBe(`/login?provider=${PROVIDER_ID}&next=%2Fapp%2Fsites&error=access_denied&error_description=The+user+said+no`);

    const expired = await startSignIn(browser);
    provider.state.person = null;
    const exchange = await browser.request(expired.callback);
    expect(new URL(exchange.headers.get('location')!, ORIGIN).searchParams.get('error')).toBe('invalid_code');
    expect(await sessionUser(browser)).toBeNull();
  });

  it('logs the code and provider of every failed return, without the state, code, description or cookies', async () => {
    const auth = portalAuth();
    const browser = new Browser(auth.handler);
    const { state, callback } = await startSignIn(browser);
    await browser.request(`/api/auth/callback/${PROVIDER_ID}?error=access_denied&error_description=secret+words&state=${encodeURIComponent(state)}`);
    await browser.request(callback);
    await new Browser(auth.handler).request(`/api/auth/callback/${PROVIDER_ID}?error=temporarily_unavailable&state=${encodeURIComponent('x'.repeat(40))}`);

    const expected = logged(warnings, 'sign_in_failed');
    expect(expected.map(line => line.code)).toEqual(['access_denied', 'state_mismatch', 'state_mismatch']);
    expect(expected.every(line => line.provider === PROVIDER_ID)).toBe(true);
    for (const line of [...warnings, ...errors].filter(text => text.includes('sign_in_failed'))) {
      expect(line).not.toContain(state);
      expect(line).not.toContain('secret words');
      expect(line).not.toContain('secret+words');
      expect(line).not.toContain('synthetic-code');
      expect(line).not.toContain('session_token');
    }

    // A code that is not the person's situation is an error, to look into.
    const unexpected = await startSignIn(browser);
    await browser.request(`/api/auth/callback/${PROVIDER_ID}?error=server_error&state=${encodeURIComponent(unexpected.state)}`);
    expect(logged(errors, 'sign_in_failed').map(line => line.code)).toEqual(['server_error']);
  });

  it('logs nothing for a return that signs in', async () => {
    const auth = portalAuth();
    const browser = new Browser(auth.handler);
    const { callback } = await startSignIn(browser, '/app/sites?error=not-a-failure');
    expect((await browser.request(callback)).headers.get('location')).toBe('/app/sites?error=not-a-failure');
    expect(logged([...warnings, ...errors], 'sign_in_failed')).toEqual([]);
  });
});

describe('the sign-in page\'s words for a failed return', () => {
  it('says what happened in plain words, names no code, and asks to sign in again', () => {
    const interrupted = 'This sign-in has expired or was already used, for example in another tab. Please sign in again.';
    for (const code of ['state_mismatch', 'state_not_found', 'state_invalid', 'please_restart_the_process', 'invalid_callback_request']) {
      expect(oauthErrorMessage(code)).toBe(interrupted);
      expect(oauthErrorMessage(code, { provider: 'Example ID', passwordSignIn: false })).toBe(interrupted);
    }
    expect(oauthErrorMessage('invalid_code', { provider: 'Example ID' })).toBe('Signing in with Example ID did not finish. Please sign in again.');
    expect(oauthErrorMessage('login_required', { provider: 'Example ID' })).toBe('Signing in with Example ID did not finish. Please sign in again.');
    expect(oauthErrorMessage('access_denied', { provider: 'Example ID' })).toBe('Example ID sign-in was cancelled.');
    expect(oauthErrorMessage('email_not_verified', { provider: 'Example ID' })).toContain('has not verified your email address');
    expect(oauthErrorMessage('something_new', { provider: 'Example ID', passwordSignIn: false })).toBe('Could not sign in with Example ID. Please try again.');
    for (const code of ['state_mismatch', 'invalid_code', 'access_denied', 'something_new']) expect(oauthErrorMessage(code)).not.toContain(code);
    expect(oauthErrorMessage(null)).toBeNull();
  });

  it('shows the code only as a reference of the shape Better Auth uses', () => {
    expect(signInErrorReference('state_mismatch')).toBe('state_mismatch');
    for (const code of [null, undefined, '', '<script>', 'a b', 'x'.repeat(65)]) expect(signInErrorReference(code)).toBeNull();
    expect(isExpectedSignInError('state_mismatch')).toBe(true);
    expect(isExpectedSignInError('access_denied')).toBe(true);
    expect(isExpectedSignInError('internal_server_error')).toBe(false);
    expect(isExpectedSignInError('unable_to_get_user_info')).toBe(false);
  });
});

describe('a signed-in browser on the sign-in page', () => {
  it('continues to the page that asked, or the app, whatever error came along', () => {
    const member = { emailVerified: true, orgId: 'org-1' };
    for (const mode of ['standard', 'provider_only'] as const) {
      expect(signedInLoginRedirect(member, '/app/sites/site-1', mode)).toBe('/app/sites/site-1');
      expect(signedInLoginRedirect(member, null, mode)).toBe('/app');
      expect(signedInLoginRedirect(null, '/app', mode)).toBeNull();
    }
    expect(signedInLoginRedirect({ emailVerified: true, orgId: null }, '/app/sites', 'standard')).toBe('/onboarding?next=%2Fapp%2Fsites');
    expect(signedInLoginRedirect({ emailVerified: true }, '/join/site?invite=1', 'standard')).toBe('/join/site?invite=1');
    expect(signedInLoginRedirect({ emailVerified: false, orgId: 'org-1' }, '/app', 'standard')).toBe('/verify-email?next=%2Fapp');
    // Provider-only: signing in through the provider takes over an unconfirmed password account instead.
    expect(signedInLoginRedirect({ emailVerified: false, orgId: 'org-1' }, '/app', 'provider_only')).toBeNull();
  });

  it('goes only to a portal page: `next` from the address is checked first', () => {
    for (const next of ['https://evil.example/app', '//evil.example/app', '/\\evil.example', '/login?next=/app', 'javascript:alert(1)', '/api/auth/sign-out']) {
      expect(safeReturnPath(next)).toBeNull();
      expect(signedInLoginRedirect({ emailVerified: true, orgId: 'org-1' }, safeReturnPath(next), 'standard')).toBe('/app');
    }
    expect(safeReturnPath('/app/sites?tab=pages')).toBe('/app/sites?tab=pages');
  });
});

describe('provider-only sign-in after a failed return', () => {
  const only = signInModeFor(true, OIDC);

  it('shows the message and "Sign in again" instead of going back to the provider by itself', () => {
    for (const attempts of [0, 1, SIGN_IN_ATTEMPT_LIMIT]) {
      expect(providerOnlyLogin(only, new URLSearchParams('error=state_mismatch'), { attempts })).toEqual({
        kind: 'error', message: 'This sign-in has expired or was already used, for example in another tab. Please sign in again.', action: 'Sign in again',
      });
    }
    expect(providerOnlyLogin(only, new URLSearchParams('error=invalid_code&next=%2Fapp'))).toMatchObject({ kind: 'error', action: 'Sign in again' });
    // Its link is the sign-in page without the error, which starts the provider once (the attempt cookie counts it).
    expect(providerOnlyLogin(only, new URLSearchParams('next=%2Fapp'))).toEqual({ kind: 'start', signUp: false });
  });

  it('ends in a page, not a loop, when every return fails', () => {
    // Each round: the page starts the provider (no error), the return fails and comes back with one.
    let rounds = 0;
    let query = '';
    while (rounds < 10) {
      const page = providerOnlyLogin(only, new URLSearchParams(query));
      if (page?.kind !== 'start') break;
      rounds += 1;
      query = 'error=state_mismatch';
    }
    expect(rounds).toBe(1);
  });
});
