// Sign-in with an external OpenID Connect provider, offline: discovery, JWKS
// and token endpoint are a fake provider that signs ID tokens with Ed25519.
// Also the switches that turn password sign-up and sign-in off.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReadWriteStore } from '../../lib/datastore';
import { Browser, ORIGIN, memoryStore } from '../helpers/identity';
import { OIDC_CLIENT, OIDC_ISSUER, fakeOidcProvider, type FakeOidcProvider, type OidcPerson } from '../helpers/oidc-provider';
import { createPortalAuth, oidcSignInConfig, passwordSignInConfig, type PortalAuth, type PortalAuthConfig } from '../../lib/identity/portal-auth';
import { _setAccountMailSenderForTests, type AccountMail } from '../../lib/identity/account-mail';

const SECRET = 'test-auth-secret-0123456789abcdef-0123456789';
const PROVIDER_ID = 'example-id';
const OIDC = {
  providerId: PROVIDER_ID, name: 'Example ID', issuer: OIDC_ISSUER,
  discoveryUrl: `${OIDC_ISSUER}/.well-known/openid-configuration`, ...OIDC_CLIENT,
};
const PASSWORD = 'correct horse battery';

let store: ReadWriteStore;
let mail: AccountMail[];
let provider: FakeOidcProvider;

function portalAuth(config: Partial<PortalAuthConfig> = {}): PortalAuth {
  return createPortalAuth({ secret: SECRET, baseURL: ORIGIN, store: () => store, oidc: OIDC, ...config });
}

async function session(browser: Browser) {
  const response = await browser.request('/api/auth/get-session');
  return response.json() as Promise<{ user: { id: string; email: string; emailVerified: boolean; name: string } } | null>;
}

/** The whole browser round trip: start, the provider's redirect back, the callback. */
async function providerSignIn(browser: Browser, person: OidcPerson, next = '/app') {
  provider.state.person = person;
  const started = await browser.post('/api/auth/sign-in/social', { provider: PROVIDER_ID, callbackURL: next, errorCallbackURL: `/login?provider=${PROVIDER_ID}` });
  expect(started.status).toBe(200);
  const authorization = provider.authorize((await started.json() as { url: string }).url);
  const state = authorization.searchParams.get('state')!;
  const callback = await browser.request(`/api/auth/callback/${PROVIDER_ID}?code=synthetic-code&state=${encodeURIComponent(state)}`);
  return { authorization, callback };
}

async function passwordAccount(auth: PortalAuth, email: string, { confirm = true } = {}) {
  await new Browser(auth.handler, '198.51.100.40').post('/api/auth/sign-up/email', { email, password: PASSWORD, name: 'Password Person' });
  if (confirm) {
    const link = mail.at(-1)!.text.match(/https?:\/\/\S+/)![0]!.replace(ORIGIN, '');
    await new Browser(auth.handler).request(link);
  }
  return (await store.listDocs<{ email: string }>('auth_user')).find(user => user.email === email)!;
}

const accounts = async () => (await store.listDocs<{ providerId: string; accountId: string; userId: string }>('auth_account'))
  .map(account => ({ providerId: account.providerId, accountId: account.accountId, userId: account.userId }));

beforeEach(() => {
  store = memoryStore();
  mail = [];
  _setAccountMailSenderForTests(async message => { mail.push(message); });
  provider = fakeOidcProvider();
  vi.stubGlobal('fetch', provider.fetch);
});
afterEach(() => { vi.unstubAllGlobals(); _setAccountMailSenderForTests(null); });

describe('external OIDC sign-in', () => {
  it('creates a user from a verified EdDSA ID token, with PKCE, a nonce and client_secret_basic', async () => {
    const auth = portalAuth();
    const browser = new Browser(auth.handler);
    const { authorization, callback } = await providerSignIn(browser, { sub: 'person-1', email: 'Ada@Example.test', email_verified: true, name: 'Ada' });

    expect(`${authorization.origin}${authorization.pathname}`).toBe(`${OIDC_ISSUER}/oauth2/authorize`);
    expect(authorization.searchParams.get('redirect_uri')).toBe(`${ORIGIN}/api/auth/callback/${PROVIDER_ID}`);
    expect(authorization.searchParams.get('client_id')).toBe(OIDC_CLIENT.clientId);
    expect(authorization.searchParams.get('scope')?.split(' ').sort()).toEqual(['email', 'openid', 'profile']);
    expect(authorization.searchParams.get('code_challenge_method')).toBe('S256');
    expect(authorization.searchParams.get('code_challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(authorization.searchParams.get('nonce')).toBeTruthy();

    const [token] = provider.state.tokenRequests;
    expect(token!.authorization).toBe(`Basic ${Buffer.from(`${OIDC_CLIENT.clientId}:${OIDC_CLIENT.clientSecret}`).toString('base64')}`);
    expect(token!.body.get('client_secret')).toBeNull();
    expect(token!.body.get('code_verifier')).toMatch(/^[A-Za-z0-9._~-]{43,128}$/);

    expect(callback.status).toBe(302);
    expect(callback.headers.get('location')).toBe('/app');
    const user = (await session(browser))!.user;
    expect(user).toMatchObject({ email: 'ada@example.test', emailVerified: true, name: 'Ada' });
    expect(await accounts()).toEqual([{ providerId: PROVIDER_ID, accountId: 'person-1', userId: user.id }]);
  });

  it('keeps the account on the provider subject when the address changes', async () => {
    const auth = portalAuth();
    await providerSignIn(new Browser(auth.handler), { sub: 'person-2', email: 'before@example.test', email_verified: true });
    const browser = new Browser(auth.handler);
    await providerSignIn(browser, { sub: 'person-2', email: 'after@example.test', email_verified: true });
    expect((await session(browser))?.user.email).toBe('before@example.test');
    expect(await store.listDocs('auth_user')).toHaveLength(1);
  });

  it('links an existing account when the provider asserts the same verified address', async () => {
    const auth = portalAuth();
    const existing = await passwordAccount(auth, 'grace@example.test');
    const browser = new Browser(auth.handler);
    const { callback } = await providerSignIn(browser, { sub: 'person-3', email: 'grace@example.test', email_verified: true });
    expect(callback.headers.get('location')).toBe('/app');
    expect((await session(browser))?.user.id).toBe(existing.id);
    expect((await accounts()).map(account => [account.providerId, account.userId]).sort()).toEqual([['credential', existing.id], [PROVIDER_ID, existing.id]]);
    // The password keeps working beside the provider.
    expect((await new Browser(auth.handler).post('/api/auth/sign-in/email', { email: 'grace@example.test', password: PASSWORD })).status).toBe(200);
  });

  it('never links on an unverified address', async () => {
    const auth = portalAuth();
    await passwordAccount(auth, 'linus@example.test');
    const browser = new Browser(auth.handler);
    const { callback } = await providerSignIn(browser, { sub: 'person-4', email: 'linus@example.test', email_verified: false });
    expect(callback.status).toBe(302);
    const location = new URL(callback.headers.get('location')!, ORIGIN);
    expect(location.pathname).toBe('/login');
    expect(location.searchParams.get('provider')).toBe(PROVIDER_ID);
    expect(location.searchParams.get('error')).toBe('account_not_linked');
    expect(await session(browser)).toBeNull();
    expect((await accounts()).map(account => account.providerId)).toEqual(['credential']);
  });

  it('lets the verified owner take over a password account nobody confirmed', async () => {
    const auth = portalAuth();
    const squatter = await passwordAccount(auth, 'owner@example.test', { confirm: false });
    const browser = new Browser(auth.handler);
    await providerSignIn(browser, { sub: 'person-9', email: 'owner@example.test', email_verified: true });
    expect((await session(browser))?.user).toMatchObject({ id: squatter.id, emailVerified: true });
    expect((await accounts()).map(account => account.providerId)).toEqual([PROVIDER_ID]);
    expect((await new Browser(auth.handler).post('/api/auth/sign-in/email', { email: 'owner@example.test', password: PASSWORD })).status).toBe(401);
  });

  it('creates an unconfirmed account for a new unverified address', async () => {
    const auth = portalAuth();
    const browser = new Browser(auth.handler);
    await providerSignIn(browser, { sub: 'person-10', email: 'fresh@example.test', email_verified: false });
    expect((await session(browser))?.user).toMatchObject({ email: 'fresh@example.test', emailVerified: false });
  });

  it('refuses an ID token the provider did not sign', async () => {
    const auth = portalAuth();
    provider.state.signingKey = provider.otherKey();
    const browser = new Browser(auth.handler);
    const { callback } = await providerSignIn(browser, { sub: 'person-5', email: 'forged@example.test', email_verified: true });
    expect(callback.headers.get('location')).toContain('error=');
    expect(await session(browser)).toBeNull();
    expect(await store.listDocs('auth_user')).toHaveLength(0);
  });

  it('refuses an ID token from another authorization request', async () => {
    const auth = portalAuth();
    const browser = new Browser(auth.handler);
    provider.state.person = { sub: 'person-6', email: 'replay@example.test', email_verified: true };
    const started = await browser.post('/api/auth/sign-in/social', { provider: PROVIDER_ID, callbackURL: '/app' });
    const state = new URL((await started.json() as { url: string }).url).searchParams.get('state')!;
    provider.state.nonce = 'nonce-of-another-request';
    const callback = await browser.request(`/api/auth/callback/${PROVIDER_ID}?code=synthetic-code&state=${encodeURIComponent(state)}`);
    expect(callback.headers.get('location')).toContain('error=');
    expect(await session(browser)).toBeNull();
  });

  it('keeps the portal working while discovery fails, and discovers again at the next sign-in', async () => {
    provider.state.discoveryStatus = 503;
    const auth = portalAuth();
    await passwordAccount(auth, 'steady@example.test');
    const signedIn = new Browser(auth.handler);
    expect((await signedIn.post('/api/auth/sign-in/email', { email: 'steady@example.test', password: PASSWORD })).status).toBe(200);
    expect(await session(signedIn)).not.toBeNull();

    provider.state.discoveryStatus = 200;
    const browser = new Browser(auth.handler);
    const { callback } = await providerSignIn(browser, { sub: 'person-7', email: 'later@example.test', email_verified: true });
    expect(callback.headers.get('location')).toBe('/app');
    expect((await session(browser))?.user.email).toBe('later@example.test');
  });

  it('does not let a discovery that never answers hold up session lookups', async () => {
    provider.state.discoveryStatus = 0;
    const auth = portalAuth({ oidcDiscoveryTimeoutMs: 50 });
    expect(await session(new Browser(auth.handler))).toBeNull();
    expect(provider.state.discoveryRequests).toBe(1);
  });
});

describe('password switches', () => {
  it('refuses password sign-up when it is off, and password sign-in still works', async () => {
    const on = portalAuth();
    await passwordAccount(on, 'kept@example.test');
    const auth = portalAuth({ password: { signUp: false } });
    const signUp = await new Browser(auth.handler).post('/api/auth/sign-up/email', { email: 'new@example.test', password: PASSWORD, name: 'New' });
    expect(signUp.status).toBe(400);
    expect((await signUp.json() as { code: string }).code).toBe('EMAIL_PASSWORD_SIGN_UP_DISABLED');
    expect(await store.listDocs('auth_user')).toHaveLength(1);
    expect((await new Browser(auth.handler).post('/api/auth/sign-in/email', { email: 'kept@example.test', password: PASSWORD })).status).toBe(200);
  });

  it('refuses password sign-in, sign-up and reset when password sign-in is off, and keeps existing sessions', async () => {
    const on = portalAuth();
    await passwordAccount(on, 'old@example.test');
    const earlier = new Browser(on.handler);
    expect((await earlier.post('/api/auth/sign-in/email', { email: 'old@example.test', password: PASSWORD })).status).toBe(200);

    const auth = portalAuth({ password: { signIn: false } });
    const attempts = await Promise.all([
      new Browser(auth.handler).post('/api/auth/sign-in/email', { email: 'old@example.test', password: PASSWORD }),
      new Browser(auth.handler).post('/api/auth/sign-up/email', { email: 'new@example.test', password: PASSWORD, name: 'New' }),
      new Browser(auth.handler).post('/api/auth/request-password-reset', { email: 'old@example.test', redirectTo: '/reset-password' }),
      new Browser(auth.handler).post('/api/auth/reset-password', { token: 'anything', newPassword: 'a whole new password' }),
    ]);
    expect(attempts.map(response => response.status)).toEqual([404, 404, 404, 404]);
    expect(mail.map(message => message.to)).toEqual(['old@example.test']);

    const moved = new Browser(auth.handler);
    moved.cookies = new Map(earlier.cookies);
    expect((await session(moved))?.user.email).toBe('old@example.test');
    // The same person signs in through the provider into the same account.
    const browser = new Browser(auth.handler);
    await providerSignIn(browser, { sub: 'person-8', email: 'old@example.test', email_verified: true });
    expect((await session(browser))?.user.id).toBe((await session(moved))?.user.id);
  });
});

describe('without a provider', () => {
  it('offers no provider and makes no request to one', async () => {
    const auth = createPortalAuth({ secret: SECRET, baseURL: ORIGIN, store: () => store });
    await passwordAccount(auth, 'plain@example.test');
    expect((await new Browser(auth.handler).post('/api/auth/sign-in/email', { email: 'plain@example.test', password: PASSWORD })).status).toBe(200);
    const started = await new Browser(auth.handler).post('/api/auth/sign-in/social', { provider: 'oidc', callbackURL: '/app' });
    expect(started.status).toBeGreaterThanOrEqual(400);
    expect(provider.fetch).not.toHaveBeenCalled();
  });
});

describe('configuration from the environment', () => {
  const env = { OIDC_SIGNIN_ISSUER: 'https://id.example.test/api/auth/', OIDC_SIGNIN_CLIENT_ID: ' client ', OIDC_SIGNIN_CLIENT_SECRET: 'secret' };

  it('needs the issuer, client ID and secret, and defaults the rest', () => {
    expect(oidcSignInConfig({})).toBeNull();
    expect(oidcSignInConfig({ ...env, OIDC_SIGNIN_CLIENT_SECRET: '' })).toBeNull();
    expect(oidcSignInConfig(env)).toEqual({
      providerId: 'oidc', name: 'SSO', issuer: 'https://id.example.test/api/auth',
      discoveryUrl: 'https://id.example.test/api/auth/.well-known/openid-configuration', clientId: 'client', clientSecret: 'secret',
    });
    expect(oidcSignInConfig({ ...env, OIDC_SIGNIN_PROVIDER_ID: 'example-id', OIDC_SIGNIN_NAME: 'Example ID', OIDC_SIGNIN_DISCOVERY_URL: 'https://id.example.test/.well-known/openid-configuration/api/auth' }))
      .toMatchObject({ providerId: 'example-id', name: 'Example ID', discoveryUrl: 'https://id.example.test/.well-known/openid-configuration/api/auth' });
  });

  it('refuses a provider id that is taken and an issuer without https', () => {
    for (const id of ['github', 'credential', 'Upper', 'with space']) expect(() => oidcSignInConfig({ ...env, OIDC_SIGNIN_PROVIDER_ID: id })).toThrow(/OIDC_SIGNIN_PROVIDER_ID/);
    expect(() => oidcSignInConfig({ ...env, OIDC_SIGNIN_ISSUER: 'http://id.example.test' })).toThrow(/OIDC_SIGNIN_ISSUER/);
    expect(oidcSignInConfig({ ...env, OIDC_SIGNIN_ISSUER: 'http://localhost:3000/api/auth' })?.issuer).toBe('http://localhost:3000/api/auth');
  });

  it('keeps password sign-in and sign-up on unless turned off; sign-in off turns sign-up off', () => {
    expect(passwordSignInConfig({})).toEqual({ signIn: true, signUp: true });
    expect(passwordSignInConfig({ AUTH_PASSWORD_SIGNUP: 'off' })).toEqual({ signIn: true, signUp: false });
    expect(passwordSignInConfig({ AUTH_PASSWORD_SIGNIN: 'false' })).toEqual({ signIn: false, signUp: false });
    expect(passwordSignInConfig({ AUTH_PASSWORD_SIGNIN: 'on', AUTH_PASSWORD_SIGNUP: 'yes' })).toEqual({ signIn: true, signUp: true });
  });
});
