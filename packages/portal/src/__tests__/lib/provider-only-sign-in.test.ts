// Provider-only sign-in (lib/identity/provider-only.ts): with an external
// access provider deciding access (ACCESS_PROVIDER_MODE=enforce), the OpenID
// Connect provider's redirect flow is the only way in. Every other Better Auth
// route that could start a session or add a way in is closed; existing
// sessions keep working; `link` mode and deployments without a provider are
// unchanged; enforce without OpenID Connect sign-in fails closed. Offline: the
// provider is the fake of helpers/oidc-provider.ts.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setRuntimeStore, type ReadWriteStore } from '../../lib/datastore';
import { Browser, ORIGIN, memoryStore } from '../helpers/identity';
import { OIDC_CLIENT, OIDC_ISSUER, fakeOidcProvider, type FakeOidcProvider, type OidcPerson } from '../helpers/oidc-provider';
import { createPortalAuth, oidcSignInConfig, signInMode, type PortalAuth, type PortalAuthConfig } from '../../lib/identity/portal-auth';
import { _setAccountMailSenderForTests } from '../../lib/identity/account-mail';
import { signInPagePath, startProviderSignIn } from '../../lib/identity/provider-sign-up';
import {
  SIGN_IN_ATTEMPT_COOKIE, SIGN_IN_ATTEMPT_LIMIT, SIGN_IN_MANAGED_EXTERNALLY, SIGN_IN_NOT_CONFIGURED, SIGN_IN_NOT_CONFIGURED_MESSAGE, closedAuthRoute, providerOnlyLogin, signInAttemptCookie, signInAttempts, signInModeFor,
} from '../../lib/identity/provider-only';
import { setAccessProviderRuntime } from '../../lib/access-provider';
import { ACCESS_PROVIDER_API, ACCESS_PROVIDER_VERSION, type AccessProviderMethods } from '../../lib/access-provider/contract';

const SECRET = 'test-auth-secret-0123456789abcdef-0123456789';
const PROVIDER_ID = 'example-id';
const OIDC = {
  providerId: PROVIDER_ID, name: 'Example ID', issuer: OIDC_ISSUER,
  discoveryUrl: `${OIDC_ISSUER}/.well-known/openid-configuration`, ...OIDC_CLIENT,
};
const GITHUB = { clientId: 'synthetic-github-client', clientSecret: 'synthetic-github-secret' };
const PASSWORD = 'correct horse battery';
const ENV = {
  AUTH_SECRET: SECRET, PORTAL_PUBLIC_URL: ORIGIN,
  OIDC_SIGNIN_ISSUER: OIDC_ISSUER, OIDC_SIGNIN_CLIENT_ID: OIDC_CLIENT.clientId, OIDC_SIGNIN_CLIENT_SECRET: OIDC_CLIENT.clientSecret,
  OIDC_SIGNIN_PROVIDER_ID: PROVIDER_ID, OIDC_SIGNIN_NAME: 'Example ID',
};

let store: ReadWriteStore;
let provider: FakeOidcProvider;
let bound: boolean;
let mail: string[];

const service: AccessProviderMethods = {
  describe: async () => ({ ok: true, value: { api: ACCESS_PROVIDER_API, version: ACCESS_PROVIDER_VERSION, name: 'Example Accounts', manage_url: null } }),
  members: async () => ({ ok: true, value: { members: [] } }),
  forget: async () => ({ ok: true, value: { forgotten: true } }),
  signedIn: async () => ({ ok: true, value: { stored: true } }),
  access: async () => ({ ok: true, value: { organizations: [] } }),
};

function portalAuth(config: Partial<PortalAuthConfig> = {}): PortalAuth {
  return createPortalAuth({ secret: SECRET, baseURL: ORIGIN, store: () => store, oidc: OIDC, github: GITHUB, ...config });
}

/** Bind the access provider in a mode; `null` unbinds it. */
function bind(mode: 'enforce' | 'link' | null) {
  bound = mode !== null;
  if (mode) vi.stubEnv('ACCESS_PROVIDER_MODE', mode);
}

async function sessionUser(browser: Browser) {
  const response = await browser.request('/api/auth/get-session');
  return ((await response.json()) as { user: { id: string; email: string } } | null)?.user ?? null;
}

async function providerSignIn(browser: Browser, person: OidcPerson, next = '/app') {
  provider.state.person = person;
  const started = await browser.post('/api/auth/sign-in/social', { provider: PROVIDER_ID, callbackURL: next, errorCallbackURL: `/login?provider=${PROVIDER_ID}` });
  expect(started.status).toBe(200);
  const authorization = provider.authorize((await started.json() as { url: string }).url);
  const callback = await browser.request(`/api/auth/callback/${PROVIDER_ID}?code=synthetic-code&state=${encodeURIComponent(authorization.searchParams.get('state')!)}`);
  return { authorization, callback };
}

/** A confirmed password account, made while no provider decides access, and its signed-in browser. */
async function passwordAccount(auth: PortalAuth, email: string) {
  const browser = new Browser(auth.handler, '198.51.100.40');
  await browser.post('/api/auth/sign-up/email', { email, password: PASSWORD, name: 'Password Person' });
  const link = mail.at(-1)!.match(/https?:\/\/\S+/)![0]!.replace(ORIGIN, '');
  // The link opens in the browser that signed up, which keeps the password.
  const confirming = new Browser(auth.handler);
  confirming.cookies = new Map(browser.cookies);
  expect((await confirming.request(link)).status).toBe(302);
  expect((await browser.post('/api/auth/sign-in/email', { email, password: PASSWORD })).status).toBe(200);
  return browser;
}

const code = async (response: Response) => ((await response.json()) as { code?: string }).code;

beforeEach(() => {
  store = memoryStore();
  mail = [];
  _setAccountMailSenderForTests(async message => { mail.push(message.text); });
  provider = fakeOidcProvider();
  bound = false;
  setRuntimeStore(() => store);
  vi.stubGlobal('fetch', provider.fetch);
  setAccessProviderRuntime(() => bound ? service : null);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  setAccessProviderRuntime(null);
  setRuntimeStore(null);
  _setAccountMailSenderForTests(null);
});

describe('sign-in mode', () => {
  it('is provider-only only while a provider decides access with OpenID Connect sign-in configured', () => {
    expect(signInMode(ENV)).toEqual({ kind: 'standard' });
    bind('link');
    expect(signInMode(ENV)).toEqual({ kind: 'standard' });
    bind('enforce');
    expect(signInMode(ENV)).toEqual({ kind: 'provider_only', providerId: PROVIDER_ID, name: 'Example ID' });
    // The default mode of a bound provider is enforce.
    vi.stubEnv('ACCESS_PROVIDER_MODE', '');
    expect(signInMode(ENV).kind).toBe('provider_only');
  });

  it('fails closed without OpenID Connect sign-in, without accounts and on a configuration it cannot read', () => {
    bind('enforce');
    const { OIDC_SIGNIN_CLIENT_SECRET: _secret, ...withoutOidc } = ENV;
    expect(signInMode(withoutOidc)).toEqual({ kind: 'misconfigured', message: SIGN_IN_NOT_CONFIGURED_MESSAGE });
    const { AUTH_SECRET: _auth, ...withoutAccounts } = ENV;
    expect(signInMode(withoutAccounts).kind).toBe('misconfigured');
    expect(signInMode({ ...ENV, OIDC_SIGNIN_ISSUER: 'http://id.example.test' })).toMatchObject({ kind: 'misconfigured', message: expect.stringContaining('OIDC_SIGNIN_ISSUER') });
    vi.stubEnv('ACCESS_PROVIDER_MODE', 'enforced');
    expect(signInMode(ENV)).toMatchObject({ kind: 'misconfigured', message: expect.stringContaining('ACCESS_PROVIDER_MODE') });
  });

  it('closes every route but the provider flow and those of existing sessions, also routes it does not know', () => {
    const only = signInModeFor(true, OIDC);
    for (const path of ['/get-session', '/sign-out', '/list-sessions', '/revoke-session', '/revoke-sessions', '/revoke-other-sessions', '/list-accounts', '/account-info', '/unlink-account', '/update-user']) {
      expect(closedAuthRoute(only, { path }), path).toBeNull();
    }
    for (const path of ['/sign-in/social', '/link-social', '/callback/:id']) {
      expect(closedAuthRoute(only, { path, provider: PROVIDER_ID }), path).toBeNull();
      expect(closedAuthRoute(only, { path, provider: 'github' }), path).toMatchObject({ status: 403, code: SIGN_IN_MANAGED_EXTERNALLY });
    }
    for (const path of ['/sign-in/email', '/sign-up/email', '/sign-in/magic-link', '/email-otp/send-verification-otp', '/sign-in/anonymous', '/sign-in/passkey', '/some-new-route']) {
      expect(closedAuthRoute(only, { path }), path).toMatchObject({ status: 403, code: SIGN_IN_MANAGED_EXTERNALLY, redirect: null });
    }
    expect(closedAuthRoute(only, { path: '/verify-email' })?.redirect).toBe(`/login?error=${SIGN_IN_MANAGED_EXTERNALLY}`);
    const misconfigured = signInModeFor(true, null);
    expect(closedAuthRoute(misconfigured, { path: '/sign-in/social', provider: PROVIDER_ID })).toMatchObject({ status: 503, code: SIGN_IN_NOT_CONFIGURED });
    expect(closedAuthRoute(misconfigured, { path: '/get-session' })).toBeNull();
    expect(closedAuthRoute(signInModeFor(false, null), { path: '/sign-in/email' })).toBeNull();
  });
});

describe('provider-only sign-in (enforce)', () => {
  beforeEach(() => bind('enforce'));

  it.each([
    ['/api/auth/sign-in/email', { email: 'ada@example.test', password: PASSWORD }],
    ['/api/auth/sign-up/email', { email: 'new@example.test', password: PASSWORD, name: 'New Person' }],
    ['/api/auth/request-password-reset', { email: 'ada@example.test', redirectTo: '/reset-password' }],
    ['/api/auth/reset-password', { token: 'synthetic-token', newPassword: 'another correct horse' }],
    ['/api/auth/send-verification-email', { email: 'ada@example.test' }],
    ['/api/auth/change-email', { newEmail: 'other@example.test' }],
    ['/api/auth/delete-user', {}],
    ['/api/auth/update-session', {}],
    ['/api/auth/sign-in/social', { provider: 'github', callbackURL: '/app' }],
    ['/api/auth/link-social', { provider: 'github', callbackURL: '/app' }],
  ])('refuses POST %s with 403 sign_in_managed_externally', async (path, body) => {
    const auth = portalAuth();
    const response = await new Browser(auth.handler).post(path, body);
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: SIGN_IN_MANAGED_EXTERNALLY, message: expect.stringContaining('Example ID') });
    expect(mail).toEqual([]);
  });

  it.each([
    ['/api/auth/verify-email?token=synthetic-token', ''],
    // The page the link would have opened is kept, a portal path only.
    ['/api/auth/verify-email?token=synthetic-token&callbackURL=%2Fapp%2Fsites', '&next=%2Fapp%2Fsites'],
    ['/api/auth/verify-email?token=synthetic-token&callbackURL=https%3A%2F%2Fevil.example.test%2F', ''],
    ['/api/auth/reset-password/synthetic-token?callbackURL=%2Freset-password', ''],
    ['/api/auth/callback/github?code=synthetic&state=synthetic', ''],
  ])('sends the link or return %s to the sign-in page with the error', async (path, next) => {
    const auth = portalAuth();
    const response = await new Browser(auth.handler).request(path);
    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe(`${ORIGIN}/login?error=${SIGN_IN_MANAGED_EXTERNALLY}${next}`);
  });

  it('refuses password routes with the same error when password sign-in is also off', async () => {
    const auth = portalAuth({ password: { signIn: false } });
    for (const [path, body] of [
      ['/api/auth/sign-in/email', { email: 'ada@example.test', password: PASSWORD }],
      ['/api/auth/sign-up/email', { email: 'new@example.test', password: PASSWORD, name: 'New Person' }],
      ['/api/auth/request-password-reset', { email: 'ada@example.test', redirectTo: '/reset-password' }],
    ] as const) {
      const response = await new Browser(auth.handler).post(path, body);
      expect(response.status, path).toBe(403);
      expect(await code(response), path).toBe(SIGN_IN_MANAGED_EXTERNALLY);
    }
    // Without a deciding provider they stay hidden (404), as before.
    bind(null);
    expect((await new Browser(auth.handler).post('/api/auth/sign-in/email', { email: 'ada@example.test', password: PASSWORD })).status).toBe(404);
  });

  it('refuses the same routes when the server calls them', async () => {
    const auth = portalAuth();
    await expect(auth.api.signInEmail({ body: { email: 'ada@example.test', password: PASSWORD } })).rejects.toMatchObject({ statusCode: 403, body: { code: SIGN_IN_MANAGED_EXTERNALLY } });
  });

  it('signs in and creates accounts through the provider, back to the page that asked', async () => {
    const auth = portalAuth();
    const browser = new Browser(auth.handler);
    const { callback } = await providerSignIn(browser, { sub: 'person-1', email: 'ada@example.test', email_verified: true }, '/app/sites/s1');
    expect(callback.headers.get('location')).toBe('/app/sites/s1');
    expect(await sessionUser(browser)).toMatchObject({ email: 'ada@example.test' });
  });

  it('links an existing password account by its verified address, and the password stays closed', async () => {
    bind(null);
    const auth = portalAuth();
    await passwordAccount(auth, 'grace@example.test');
    bind('enforce');
    const browser = new Browser(auth.handler);
    await providerSignIn(browser, { sub: 'person-3', email: 'grace@example.test', email_verified: true });
    expect(await sessionUser(browser)).toMatchObject({ email: 'grace@example.test' });
    expect((await new Browser(auth.handler).post('/api/auth/sign-in/email', { email: 'grace@example.test', password: PASSWORD })).status).toBe(403);
  });

  it('keeps sessions that started before, with a password; they sign out normally', async () => {
    bind(null);
    const auth = portalAuth();
    const browser = await passwordAccount(auth, 'early@example.test');
    bind('enforce');
    expect(await sessionUser(browser)).toMatchObject({ email: 'early@example.test' });
    expect((await browser.request('/api/auth/list-sessions')).status).toBe(200);
    // Changing the password is closed, also for a signed-in person.
    const change = await browser.post('/api/auth/change-password', { currentPassword: PASSWORD, newPassword: 'another correct horse' });
    expect(change.status).toBe(403);
    expect(await code(change)).toBe(SIGN_IN_MANAGED_EXTERNALLY);
    expect((await browser.post('/api/auth/sign-out')).status).toBe(200);
    expect(await sessionUser(browser)).toBeNull();
  });

  it('refuses to unlink the provider login, the only way in', async () => {
    const auth = portalAuth();
    const browser = new Browser(auth.handler);
    await providerSignIn(browser, { sub: 'person-5', email: 'only@example.test', email_verified: true });
    const internal = (await auth.$context).internalAdapter;
    const user = (await sessionUser(browser))!;
    await internal.linkAccount({ providerId: 'github', accountId: '4242', userId: user.id });
    const accounts = await internal.findAccounts(user.id);
    const oidc = accounts.find(account => account.providerId === PROVIDER_ID)!;
    const github = accounts.find(account => account.providerId === 'github')!;
    const refused = await browser.post('/api/auth/unlink-account', { accountId: oidc.id });
    expect(refused.status).toBe(400);
    expect(await code(refused)).toBe('FAILED_TO_UNLINK_LAST_ACCOUNT');
    // A GitHub login, no way in any more, can go.
    expect((await browser.post('/api/auth/unlink-account', { accountId: github.id })).status).toBe(200);
  });

  it('starts the provider flow from /login with the return path and comes back there', async () => {
    const auth = portalAuth();
    const response = await startProviderSignIn(auth, OIDC, new Request(`${ORIGIN}/login?next=%2Fmcp%2Fconsent%3Fclient_id%3Dc`, { headers: { 'cf-connecting-ip': '203.0.113.9' } }), '/mcp/consent?client_id=c');
    expect(response.status).toBe(303);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const location = new URL(response.headers.get('location')!);
    expect(location.origin + location.pathname).toBe(`${OIDC_ISSUER}/oauth2/authorize`);
    expect(location.searchParams.get('prompt')).toBeNull();
    expect(location.searchParams.get('code_challenge_method')).toBe('S256');

    const browser = new Browser(auth.handler);
    for (const cookie of response.headers.getSetCookie()) {
      const [name, ...value] = cookie.split(';')[0]!.split('=');
      browser.cookies.set(name!, value.join('='));
    }
    provider.state.person = { sub: 'person-6', email: 'mcp@example.test', email_verified: true };
    const authorization = provider.authorize(location.toString());
    const callback = await browser.request(`/api/auth/callback/${PROVIDER_ID}?code=synthetic-code&state=${encodeURIComponent(authorization.searchParams.get('state')!)}`);
    expect(callback.headers.get('location')).toBe('/mcp/consent?client_id=c');
    expect(await sessionUser(browser)).toMatchObject({ email: 'mcp@example.test' });
  });

  it('takes no authorization parameter from a browser, a new sign-in (prompt=login) included', async () => {
    const auth = portalAuth();
    let ip = 10;
    const start = (additionalParams: unknown) => new Browser(auth.handler, `198.51.100.${ip++}`).post('/api/auth/sign-in/social', { provider: PROVIDER_ID, callbackURL: '/app', additionalParams });
    for (const params of [{ prompt: 'login' }, { prompt: 'none' }, { prompt: 'create' }, { max_age: '0' }]) {
      const refused = await start(params);
      expect(refused.status, JSON.stringify(params)).toBe(400);
      expect(await code(refused)).toBe('AUTHORIZATION_PARAMS_NOT_ALLOWED');
    }
    expect((await start(undefined)).status).toBe(200);
  });

  describe('the app parameter (OIDC_SIGNIN_APP_PARAM)', () => {
    const APP_CONSENT = '/mcp/consent?client_id=typeroll-mobile&redirect_uri=typerollmobile%3A%2F%2Foauth';
    const labelled = { ...OIDC, signUp: true, appParam: { name: 'surface', value: 'app' } };
    let ip = 40;
    const start = (auth: ReturnType<typeof portalAuth>, body: Record<string, unknown>) =>
      new Browser(auth.handler, `198.51.100.${ip++}`).post('/api/auth/sign-in/social', { provider: PROVIDER_ID, ...body });
    const sent = async (response: Response) => new URL(((await response.json()) as { url: string }).url).searchParams;

    it('is added by Core when the sign-in returns to the app approval page, from the page and from the form', async () => {
      const auth = portalAuth({ oidc: labelled });
      const fromPage = await startProviderSignIn(auth, labelled, new Request(`${ORIGIN}/login`), APP_CONSENT);
      expect(new URL(fromPage.headers.get('location')!).searchParams.get('surface')).toBe('app');
      const fromForm = await sent(await start(auth, { callbackURL: APP_CONSENT }));
      expect(fromForm.getAll('surface')).toEqual(['app']);
      // Account creation at the provider keeps its own parameter.
      const signUp = await sent(await start(auth, { callbackURL: APP_CONSENT, additionalParams: { prompt: 'create' } }));
      expect([signUp.get('prompt'), signUp.get('surface')]).toEqual(['create', 'app']);
    });

    it('is left out of every other sign-in and when unset', async () => {
      const auth = portalAuth({ oidc: labelled });
      for (const callbackURL of [
        '/app', '/mcp/consent?client_id=another-client', '/mcp/consent', '/app?client_id=typeroll-mobile',
        '/mcp/consent/more?client_id=typeroll-mobile', '/mcp/consent?client_id=typeroll-mobile&client_id=another-client',
      ]) {
        const response = await start(auth, { callbackURL });
        expect(response.status, callbackURL).toBe(200);
        expect((await sent(response)).has('surface'), callbackURL).toBe(false);
      }
      const unset = await sent(await start(portalAuth(), { callbackURL: APP_CONSENT }));
      expect(unset.has('surface')).toBe(false);
    });

    it('cannot be sent, changed or asked for by a browser', async () => {
      const auth = portalAuth({ oidc: labelled });
      for (const additionalParams of [{ surface: 'app' }, { surface: 'web' }, { prompt: 'create', surface: 'web' }]) {
        for (const callbackURL of ['/app', APP_CONSENT]) {
          const refused = await start(auth, { callbackURL, additionalParams });
          expect(refused.status, JSON.stringify(additionalParams)).toBe(400);
          expect(await code(refused)).toBe('AUTHORIZATION_PARAMS_NOT_ALLOWED');
        }
      }
      // Fields beside the return path decide nothing.
      const other = await sent(await start(auth, { callbackURL: '/app', surface: 'app', appParam: { name: 'surface', value: 'app' }, client_id: 'typeroll-mobile' }));
      expect(other.has('surface')).toBe(false);
      // Linking an account is no sign-in from the app.
      const browser = new Browser(auth.handler);
      await providerSignIn(browser, { sub: 'person-link', email: 'link@example.test', email_verified: true });
      const linked = await browser.post('/api/auth/link-social', { provider: PROVIDER_ID, callbackURL: APP_CONSENT });
      expect(linked.status).toBe(200);
      expect((await sent(linked)).has('surface')).toBe(false);
    });

    it('is read from one validated setting', () => {
      const env = { OIDC_SIGNIN_ISSUER: 'https://id.example.test', OIDC_SIGNIN_CLIENT_ID: 'c', OIDC_SIGNIN_CLIENT_SECRET: 's' };
      expect(oidcSignInConfig(env)!.appParam).toBeUndefined();
      expect(oidcSignInConfig({ ...env, OIDC_SIGNIN_APP_PARAM: ' vendor_surface=app ' })!.appParam).toEqual({ name: 'vendor_surface', value: 'app' });
      for (const bad of ['surface', 'surface=', '=app', 'surface=a b', 'surface=a&prompt=login', 'Surface=app', 'prompt=login', 'resource=https://x', 'state=1', 'a=b=c', 'surface=app,other=1']) {
        expect(() => oidcSignInConfig({ ...env, OIDC_SIGNIN_APP_PARAM: bad }), bad).toThrow(/OIDC_SIGNIN_APP_PARAM/);
      }
      // Never the name of a claim a token carries anyway: an ordinary logout token would then count as an app session.
      for (const claim of ['iss', 'aud', 'sub', 'sid', 'exp', 'iat', 'nbf', 'jti', 'events', 'nonce', 'typ', 'azp', 'auth_time', 'acr', 'amr']) {
        expect(() => oidcSignInConfig({ ...env, OIDC_SIGNIN_APP_PARAM: `${claim}=app` }), claim).toThrow(/OIDC_SIGNIN_APP_PARAM/);
      }
    });
  });

  it('asks the provider for its sign-up page only with provider sign-up on', async () => {
    const on = { ...OIDC, signUp: true };
    const signUp = await startProviderSignIn(portalAuth({ oidc: on }), on, new Request(`${ORIGIN}/login`), null, { signUp: true });
    expect(new URL(signUp.headers.get('location')!).searchParams.get('prompt')).toBe('create');
    const off = await startProviderSignIn(portalAuth(), OIDC, new Request(`${ORIGIN}/login`), null, { signUp: true });
    expect(new URL(off.headers.get('location')!).searchParams.get('prompt')).toBeNull();
  });

  it('returns to the sign-in page with an error, not into a loop, when the flow cannot start or fails', async () => {
    const auth = portalAuth({ oidcDiscoveryTimeoutMs: 50 });
    vi.stubGlobal('fetch', async () => new Response('down', { status: 503 }));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const response = await startProviderSignIn(auth, OIDC, new Request(`${ORIGIN}/login`), '/app/sites');
    expect(response.headers.get('location')).toBe(`/login?provider=${PROVIDER_ID}&error=provider_sign_in_unavailable&next=%2Fapp%2Fsites`);
    // The sign-in page then shows the error and "Sign in again" instead of starting again.
    const page = providerOnlyLogin(signInModeFor(true, OIDC), new URL(response.headers.get('location')!, ORIGIN).searchParams);
    expect(page).toEqual({ kind: 'error', message: 'Sign-in with Example ID could not be started. Please try again in a moment.', action: 'Sign in again' });
    expect(signInPagePath('/app/sites')).toBe('/login?next=%2Fapp%2Fsites');
    // Account creation that fails keeps its choice, for "Sign in again".
    const signUp = await startProviderSignIn(auth, OIDC, new Request(`${ORIGIN}/login?mode=signup`), '/app/sites', { signUp: true });
    expect(signUp.headers.get('location')).toBe(`/login?mode=signup&provider=${PROVIDER_ID}&error=provider_sign_in_unavailable&next=%2Fapp%2Fsites`);
  });
});

describe('the sign-in page', () => {
  const only = signInModeFor(true, OIDC);
  const page = (mode: Parameters<typeof providerOnlyLogin>[0], query: string) => providerOnlyLogin(mode, new URLSearchParams(query));

  it('continues to the provider, or shows only an error, a signed-out note or the misconfiguration', () => {
    expect(page(only, 'next=%2Fapp')).toEqual({ kind: 'start', signUp: false });
    expect(page(only, 'mode=signup')).toEqual({ kind: 'start', signUp: true });
    expect(page(only, 'signed_out=1')).toEqual({ kind: 'signed_out' });
    // A session from before the provider: nothing has failed, so the link does not say "Sign in again".
    expect(page(only, 'error=access_sign_in_required&next=%2Fapp')).toEqual({ kind: 'error', message: 'You need to sign in with Example ID to continue.', action: 'Continue with Example ID' });
    expect(page(only, 'error=email_not_verified')).toMatchObject({ kind: 'error', message: expect.not.stringContaining('password') });
    expect(page(only, `error=${SIGN_IN_MANAGED_EXTERNALLY}`)).toMatchObject({ kind: 'error', message: expect.stringContaining('Sign in with Example ID') });
    expect(page(signInModeFor(true, null), '')).toEqual({ kind: 'unavailable', message: SIGN_IN_NOT_CONFIGURED_MESSAGE });
    expect(page(signInModeFor(false, OIDC), '')).toBeNull();
  });

  it('starts again when an earlier flow was left, such as for an invitation that created the account', () => {
    for (const attempts of [1, 2]) expect(providerOnlyLogin(only, new URLSearchParams('next=%2Fapp'), { attempts })).toEqual({ kind: 'start', signUp: false });
  });

  it('shows an error instead of looping when flows it started keep coming back without a session', () => {
    // Each start counts up, so a provider that signs in silently stops at the limit.
    let attempts = 0, starts = 0;
    while (starts < 10 && providerOnlyLogin(only, new URLSearchParams(), { attempts })?.kind === 'start') {
      starts += 1;
      attempts = signInAttempts(signInAttemptCookie(true, attempts).match(/=(\d+);/)?.[1]);
    }
    expect(starts).toBe(SIGN_IN_ATTEMPT_LIMIT);
    for (const value of [undefined, '', '0', '-1', '12', 'x']) expect(signInAttempts(value)).toBe(0);
    const pending = (query: string) => providerOnlyLogin(only, new URLSearchParams(query), { attempts: SIGN_IN_ATTEMPT_LIMIT });
    expect(pending('next=%2Fapp')).toEqual({ kind: 'error', message: expect.stringContaining('did not complete'), action: 'Sign in again' });
    expect(pending('mode=signup')).toMatchObject({ kind: 'error' });
    // A provider error wins; signing out is no failed attempt.
    expect(pending('error=email_not_verified')).toMatchObject({ kind: 'error', message: expect.not.stringContaining('did not complete') });
    expect(pending('signed_out=1')).toEqual({ kind: 'signed_out' });
    expect(signInAttemptCookie(true)).toBe(`${SIGN_IN_ATTEMPT_COOKIE}=1; Path=/login; Max-Age=60; HttpOnly; SameSite=Lax; Secure`);
    expect(signInAttemptCookie(false)).not.toContain('Secure');
  });
});

describe('unchanged without a deciding provider', () => {
  for (const mode of ['link', null] as const) {
    it(`keeps password sign-in, sign-up, reset and GitHub ${mode ? 'in the mode link' : 'without a provider'}`, async () => {
      bind(mode);
      const auth = portalAuth();
      const browser = await passwordAccount(auth, `person-${mode ?? 'none'}@example.test`);
      expect(await sessionUser(browser)).not.toBeNull();
      expect((await new Browser(auth.handler).post('/api/auth/request-password-reset', { email: 'x@example.test', redirectTo: '/reset-password' })).status).toBe(200);
      const github = await new Browser(auth.handler).post('/api/auth/sign-in/social', { provider: 'github', callbackURL: '/app' });
      expect(github.status).toBe(200);
      expect((await github.json() as { url: string }).url).toContain('github.com');
      expect(signInMode(ENV)).toEqual({ kind: 'standard' });
    });
  }
});

describe('enforce without OpenID Connect sign-in', () => {
  it('fails closed with a configuration error instead of falling back to passwords; sessions stay', async () => {
    const auth = portalAuth({ oidc: undefined });
    const browser = await passwordAccount(auth, 'misconfigured@example.test');
    bind('enforce');
    for (const [path, body] of [
      ['/api/auth/sign-in/email', { email: 'misconfigured@example.test', password: PASSWORD }],
      ['/api/auth/sign-up/email', { email: 'new@example.test', password: PASSWORD, name: 'New' }],
      ['/api/auth/sign-in/social', { provider: 'github', callbackURL: '/app' }],
    ] as const) {
      const response = await new Browser(auth.handler).post(path, body);
      expect(response.status, path).toBe(503);
      expect(await response.json(), path).toMatchObject({ code: SIGN_IN_NOT_CONFIGURED, message: SIGN_IN_NOT_CONFIGURED_MESSAGE });
    }
    expect(await sessionUser(browser)).toMatchObject({ email: 'misconfigured@example.test' });
  });
});
