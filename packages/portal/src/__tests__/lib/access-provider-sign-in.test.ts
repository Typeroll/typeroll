// An OpenID Connect sign-in hands its tokens to a bound external access
// provider (lib/access-provider/sign-in.ts) before Core drops them, and the
// extra scopes and resource indicator such a provider needs.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReadWriteStore } from '../../lib/datastore';
import { Browser, ORIGIN, memoryStore } from '../helpers/identity';
import { OIDC_CLIENT, OIDC_ISSUER, fakeOidcProvider, type FakeOidcProvider, type OidcPerson } from '../helpers/oidc-provider';
import { createPortalAuth, oidcSignInConfig, type PortalAuth, type PortalAuthConfig } from '../../lib/identity/portal-auth';
import { setAccessProviderRuntime } from '../../lib/access-provider';
import { ACCESS_PROVIDER_API, ACCESS_PROVIDER_VERSION, type AccessProviderMethods, type AccessSignIn } from '../../lib/access-provider/contract';

const SECRET = 'test-auth-secret-0123456789abcdef-0123456789';
const PROVIDER_ID = 'example-id';
const RESOURCE = 'https://portal.example.test';
const OIDC = {
  providerId: PROVIDER_ID, name: 'Example ID', issuer: OIDC_ISSUER,
  discoveryUrl: `${OIDC_ISSUER}/.well-known/openid-configuration`, ...OIDC_CLIENT,
  extraScopes: ['offline_access'], resource: RESOURCE,
};

let store: ReadWriteStore;
let provider: FakeOidcProvider;
let handed: AccessSignIn[];
let refuse: boolean;

const service: AccessProviderMethods = {
  describe: async () => ({ ok: true, value: { api: ACCESS_PROVIDER_API, version: ACCESS_PROVIDER_VERSION, name: 'Example Accounts', manage_url: null } }),
  members: async () => ({ ok: true, value: { members: [] } }),
  forget: async () => ({ ok: true, value: { forgotten: true } }),
  signedIn: async input => {
    handed.push(input);
    return refuse ? { ok: false, error: { code: 'provider_unavailable', status: 503, message: 'down' } } : { ok: true, value: { stored: true } };
  },
  access: async () => ({ ok: true, value: { organizations: [] } }),
};

function portalAuth(config: Partial<PortalAuthConfig> = {}): PortalAuth {
  return createPortalAuth({ secret: SECRET, baseURL: ORIGIN, store: () => store, oidc: OIDC, ...config });
}

async function providerSignIn(browser: Browser, person: OidcPerson) {
  provider.state.person = person;
  const started = await browser.post('/api/auth/sign-in/social', { provider: PROVIDER_ID, callbackURL: '/app', errorCallbackURL: `/login?provider=${PROVIDER_ID}` });
  const authorization = provider.authorize((await started.json() as { url: string }).url);
  const state = authorization.searchParams.get('state')!;
  const callback = await browser.request(`/api/auth/callback/${PROVIDER_ID}?code=synthetic-code&state=${encodeURIComponent(state)}`);
  return { authorization, callback };
}

const sessionUser = async (browser: Browser) =>
  ((await (await browser.request('/api/auth/get-session')).json()) as { user: { id: string } } | null)?.user ?? null;

beforeEach(() => {
  store = memoryStore();
  provider = fakeOidcProvider();
  provider.state.tokenOverrides = { refresh_token: 'synthetic-refresh-token', scope: 'openid profile email offline_access' };
  handed = [];
  refuse = false;
  vi.stubGlobal('fetch', provider.fetch);
  setAccessProviderRuntime(() => service);
});
afterEach(() => {
  vi.unstubAllGlobals();
  setAccessProviderRuntime(null);
});

describe('sign-in handed to an external access provider', () => {
  it('asks for the extra scopes and the resource, and hands over the tokens Core then drops', async () => {
    const auth = portalAuth();
    const browser = new Browser(auth.handler);
    const { authorization, callback } = await providerSignIn(browser, { sub: 'person-1', email: 'ada@example.test', email_verified: true });

    expect(authorization.searchParams.get('scope')?.split(' ').sort()).toEqual(['email', 'offline_access', 'openid', 'profile']);
    expect(authorization.searchParams.get('resource')).toBe(RESOURCE);
    expect(provider.state.tokenRequests[0]!.body.get('resource')).toBe(RESOURCE);

    expect(callback.headers.get('location')).toBe('/app');
    const user = (await sessionUser(browser))!;
    expect(handed).toEqual([{
      user_id: user.id, provider_id: PROVIDER_ID, subject: 'person-1', email: 'ada@example.test',
      tokens: {
        access_token: 'synthetic-access-token', refresh_token: 'synthetic-refresh-token',
        access_token_expires_at: expect.any(String), scope: 'openid profile email offline_access',
      },
    }]);
    const [account] = await store.listDocs<{ providerId: string; accessToken?: string | null; refreshToken?: string | null; idToken?: string | null }>('auth_account');
    expect([account!.accessToken ?? null, account!.refreshToken ?? null, account!.idToken ?? null]).toEqual([null, null, null]);
  });

  it('hands over the tokens of every later sign-in for the same person', async () => {
    const auth = portalAuth();
    await providerSignIn(new Browser(auth.handler), { sub: 'person-2', email: 'grace@example.test', email_verified: true });
    provider.state.tokenOverrides = { refresh_token: 'second-refresh-token' };
    const browser = new Browser(auth.handler);
    await providerSignIn(browser, { sub: 'person-2', email: 'grace@example.test', email_verified: true });
    const user = (await sessionUser(browser))!;
    expect(handed).toHaveLength(2);
    expect(handed[1]).toMatchObject({ user_id: user.id, subject: 'person-2', tokens: { refresh_token: 'second-refresh-token' } });
  });

  it('fails the sign-in when the provider cannot take it', async () => {
    refuse = true;
    const auth = portalAuth();
    const browser = new Browser(auth.handler);
    const { callback } = await providerSignIn(browser, { sub: 'person-3', email: 'linus@example.test', email_verified: true });
    const location = new URL(callback.headers.get('location')!, ORIGIN);
    expect(location.pathname).toBe('/login');
    expect(location.searchParams.get('error')).toBe('access_provider_unavailable');
    expect(await sessionUser(browser)).toBeNull();
  });

  it('hands over the sign-in in the mode link too, so people are linked before the provider decides access', async () => {
    vi.stubEnv('ACCESS_PROVIDER_MODE', 'link');
    try {
      const auth = portalAuth();
      const browser = new Browser(auth.handler);
      await providerSignIn(browser, { sub: 'person-5', email: 'barbara@example.test', email_verified: true });
      const user = (await sessionUser(browser))!;
      expect(handed).toHaveLength(1);
      expect(handed[0]).toMatchObject({ user_id: user.id, subject: 'person-5' });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('hands over nothing without a bound provider', async () => {
    setAccessProviderRuntime(null);
    const auth = portalAuth();
    const browser = new Browser(auth.handler);
    await providerSignIn(browser, { sub: 'person-4', email: 'ken@example.test', email_verified: true });
    expect(await sessionUser(browser)).not.toBeNull();
    expect(handed).toEqual([]);
  });
});

describe('scopes and resource from the environment', () => {
  const env = { OIDC_SIGNIN_ISSUER: 'https://id.example.test/api/auth', OIDC_SIGNIN_CLIENT_ID: 'client', OIDC_SIGNIN_CLIENT_SECRET: 'secret' };

  it('adds the extra scopes once, without the base scopes, and the resource', () => {
    expect(oidcSignInConfig({ ...env, OIDC_SIGNIN_SCOPES: 'offline_access, openid  offline_access', OIDC_SIGNIN_RESOURCE: ' https://portal.example.test ' }))
      .toMatchObject({ extraScopes: ['offline_access'], resource: 'https://portal.example.test' });
    const plain = oidcSignInConfig(env)!;
    expect('extraScopes' in plain || 'resource' in plain).toBe(false);
  });

  it('refuses a malformed scope or resource', () => {
    expect(() => oidcSignInConfig({ ...env, OIDC_SIGNIN_SCOPES: 'offline_access "quoted"' })).toThrow(/OIDC_SIGNIN_SCOPES/);
    expect(() => oidcSignInConfig({ ...env, OIDC_SIGNIN_RESOURCE: 'http://portal.example.test' })).toThrow(/OIDC_SIGNIN_RESOURCE/);
    expect(() => oidcSignInConfig({ ...env, OIDC_SIGNIN_RESOURCE: 'https://portal.example.test/#x' })).toThrow(/OIDC_SIGNIN_RESOURCE/);
  });
});
