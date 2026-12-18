// An OpenID Connect sign-in hands its tokens to a bound external access
// provider (lib/access-provider/sign-in.ts) before Core drops them, and the
// extra scopes and resource indicator such a provider needs; account creation
// at the provider (prompt=create) and the Organizations its answer names.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { paths, type Organization } from '@typeroll/shared';
import { setRuntimeStore, type ReadWriteStore } from '../../lib/datastore';
import { Browser, ORIGIN, memoryStore } from '../helpers/identity';
import { OIDC_CLIENT, OIDC_ISSUER, fakeOidcProvider, type FakeOidcProvider, type OidcPerson } from '../helpers/oidc-provider';
import { createPortalAuth, oidcSignInConfig, type PortalAuth, type PortalAuthConfig } from '../../lib/identity/portal-auth';
import { startProviderSignUp } from '../../lib/identity/provider-sign-up';
import { accessDecisions, setAccessProviderRuntime } from '../../lib/access-provider';
import { _newIsolateForTests, _resetExternalAccessForTests, _sharedAccessPathForTests } from '../../lib/access-provider/external';
import { ACCESS_PROVIDER_API, ACCESS_PROVIDER_VERSION, type AccessProviderMethods, type AccessSignIn, type AccessSignedIn } from '../../lib/access-provider/contract';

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
let answer: AccessSignedIn;

const service: AccessProviderMethods = {
  describe: async () => ({ ok: true, value: { api: ACCESS_PROVIDER_API, version: ACCESS_PROVIDER_VERSION, name: 'Example Accounts', manage_url: null } }),
  members: async () => ({ ok: true, value: { members: [] } }),
  forget: async () => ({ ok: true, value: { forgotten: true } }),
  signedIn: async input => {
    handed.push(input);
    return refuse ? { ok: false, error: { code: 'provider_unavailable', status: 503, message: 'down' } } : { ok: true, value: answer };
  },
  access: async () => ({ ok: true, value: { organizations: [] } }),
};

function portalAuth(config: Partial<PortalAuthConfig> = {}): PortalAuth {
  return createPortalAuth({ secret: SECRET, baseURL: ORIGIN, store: () => store, oidc: OIDC, ...config });
}

async function providerSignIn(browser: Browser, person: OidcPerson, extra: Record<string, unknown> = {}) {
  provider.state.person = person;
  const started = await browser.post('/api/auth/sign-in/social', { provider: PROVIDER_ID, callbackURL: '/app', errorCallbackURL: `/login?provider=${PROVIDER_ID}`, ...extra });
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
  answer = { stored: true };
  setRuntimeStore(() => store);
  vi.stubGlobal('fetch', provider.fetch);
  setAccessProviderRuntime(() => service);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  setAccessProviderRuntime(null);
  setRuntimeStore(null);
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

describe('account creation at the provider (OIDC_SIGNIN_SIGNUP)', () => {
  const env = { OIDC_SIGNIN_ISSUER: 'https://id.example.test/api/auth', OIDC_SIGNIN_CLIENT_ID: 'client', OIDC_SIGNIN_CLIENT_SECRET: 'secret' };

  it('is off by default and refuses a misspelt switch', () => {
    expect(oidcSignInConfig(env)!.signUp).toBeUndefined();
    expect(oidcSignInConfig({ ...env, OIDC_SIGNIN_SIGNUP: 'off' })!.signUp).toBeUndefined();
    expect(oidcSignInConfig({ ...env, OIDC_SIGNIN_SIGNUP: ' ON ' })!.signUp).toBe(true);
    expect(() => oidcSignInConfig({ ...env, OIDC_SIGNIN_SIGNUP: 'yes' })).toThrow(/OIDC_SIGNIN_SIGNUP/);
  });

  it('sends prompt=create with state, PKCE, nonce and the resource, and signs the new person in', async () => {
    const auth = portalAuth({ oidc: { ...OIDC, signUp: true } });
    const browser = new Browser(auth.handler);
    const { authorization, callback } = await providerSignIn(browser, { sub: 'person-10', email: 'new@example.test', email_verified: true }, { additionalParams: { prompt: 'create' } });
    expect(authorization.searchParams.get('prompt')).toBe('create');
    expect(authorization.searchParams.get('code_challenge_method')).toBe('S256');
    expect(authorization.searchParams.get('code_challenge')).toBeTruthy();
    expect(authorization.searchParams.get('nonce')).toBeTruthy();
    expect(authorization.searchParams.get('state')).toBeTruthy();
    expect(authorization.searchParams.get('resource')).toBe(RESOURCE);
    expect(callback.headers.get('location')).toBe('/app');
    expect(await sessionUser(browser)).not.toBeNull();
  });

  it('refuses extra authorization parameters for the provider unless they are exactly prompt=create with sign-up on', async () => {
    // A new address per request: Better Auth allows few sign-in attempts per address.
    let address = 10;
    const start = (auth: PortalAuth, path: string, additionalParams: unknown) =>
      new Browser(auth.handler, `203.0.113.${address++}`).post(`/api/auth${path}`, { provider: PROVIDER_ID, callbackURL: '/app', additionalParams });
    const off = portalAuth();
    const on = portalAuth({ oidc: { ...OIDC, signUp: true } });
    for (const [auth, params] of [
      [off, { prompt: 'create' }],
      [on, { prompt: 'login' }],
      [on, { prompt: 'create', resource: 'https://elsewhere.example.test' }],
      [on, { resource: 'https://elsewhere.example.test' }],
    ] as const) {
      const response = await start(auth, '/sign-in/social', params);
      expect(response.status).toBe(400);
      expect((await response.json() as { code: string }).code).toBe('AUTHORIZATION_PARAMS_NOT_ALLOWED');
    }
    // Linking an account never creates one at the provider (refused before the session check).
    const linked = await start(on, '/link-social', { prompt: 'create' });
    expect((await linked.json() as { code?: string }).code).toBe('AUTHORIZATION_PARAMS_NOT_ALLOWED');
  });

  it('starts from a plain link: a redirect to the provider that sets the flow cookies', async () => {
    const auth = portalAuth({ oidc: { ...OIDC, signUp: true } });
    const response = await startProviderSignUp(auth, { ...OIDC, signUp: true }, new Request(`${ORIGIN}/signup/provider`, { headers: { 'cf-connecting-ip': '203.0.113.9' } }), '/app/sites');
    expect(response.status).toBe(303);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const location = new URL(response.headers.get('location')!);
    expect(location.origin + location.pathname).toBe(`${OIDC_ISSUER}/oauth2/authorize`);
    expect(location.searchParams.get('prompt')).toBe('create');
    expect(location.searchParams.get('code_challenge')).toBeTruthy();
    expect(response.headers.getSetCookie().length).toBeGreaterThan(0);

    // The browser that followed the link completes the sign-in.
    const browser = new Browser(auth.handler);
    for (const cookie of response.headers.getSetCookie()) {
      const [pair] = cookie.split(';');
      const [name, ...value] = pair!.split('=');
      browser.cookies.set(name!, value.join('='));
    }
    provider.state.person = { sub: 'person-11', email: 'link@example.test', email_verified: true };
    const authorization = provider.authorize(location.toString());
    const callback = await browser.request(`/api/auth/callback/${PROVIDER_ID}?code=synthetic-code&state=${encodeURIComponent(authorization.searchParams.get('state')!)}`);
    expect(callback.headers.get('location')).toBe('/app/sites');
    expect(await sessionUser(browser)).not.toBeNull();
  });

  it('opens the login page instead when provider sign-up is off or sign-in is not configured', async () => {
    const off = await startProviderSignUp(portalAuth(), OIDC, new Request(`${ORIGIN}/signup/provider`), '/app/sites');
    expect(off.headers.get('location')).toBe('/login?mode=signup&next=%2Fapp%2Fsites');
    const none = await startProviderSignUp(null, null, new Request(`${ORIGIN}/signup/provider`), null);
    expect(none.headers.get('location')).toBe('/login?mode=signup');
  });

  it('returns to account creation with an error when the provider cannot be reached', async () => {
    const auth = portalAuth({ oidc: { ...OIDC, signUp: true }, oidcDiscoveryTimeoutMs: 50 });
    vi.stubGlobal('fetch', async () => new Response('down', { status: 503 }));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const response = await startProviderSignUp(auth, { ...OIDC, signUp: true }, new Request(`${ORIGIN}/signup/provider`), null);
    expect(response.headers.get('location')).toBe(`/login?mode=signup&provider=${PROVIDER_ID}&error=provider_sign_up_unavailable`);
  });
});

describe('Organizations named by the provider at sign-in', () => {
  const organization = (id: string) => store.getDoc<Organization & { id: string }>(paths.org(id));

  it('creates each missing one, marked and without members, and the person lands in it', async () => {
    answer = { stored: true, organizations: [{ id: 'acme-studio', name: '  Acme Studio ' }] };
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const auth = portalAuth();
    const browser = new Browser(auth.handler);
    const { callback } = await providerSignIn(browser, { sub: 'person-20', email: 'owner@example.test', email_verified: true });
    expect(callback.headers.get('location')).toBe('/app');
    const created = await organization('acme-studio');
    expect(created).toMatchObject({
      name: 'Acme Studio', slug: 'acme-studio', plan: 'free', roles_enforced: true,
      created_by_access_provider: true, access_provider_id: PROVIDER_ID, created_at: expect.any(String),
    });
    expect(await store.listDocs(paths.members('acme-studio'))).toEqual([]);
    expect(await store.getDoc(`${paths.org('acme-studio')}/hosting_groups/default`)).not.toBeNull();
  });

  it('is idempotent: a later sign-in changes nothing, even with another name', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const auth = portalAuth();
    answer = { stored: true, organizations: [{ id: 'acme-studio', name: 'Acme Studio' }] };
    await providerSignIn(new Browser(auth.handler), { sub: 'person-21', email: 'again@example.test', email_verified: true });
    const first = await organization('acme-studio');
    answer = { stored: true, organizations: [{ id: 'acme-studio', name: 'Renamed' }] };
    const browser = new Browser(auth.handler);
    await providerSignIn(browser, { sub: 'person-21', email: 'again@example.test', email_verified: true });
    expect(await sessionUser(browser)).not.toBeNull();
    expect(await organization('acme-studio')).toEqual(first);
  });

  it('never takes over an existing Organization, and the sign-in continues', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await store.setDoc(paths.org('existing'), { name: 'Existing', slug: 'existing', plan: 'free', created_at: '2026-01-01T00:00:00.000Z' });
    answer = { stored: true, organizations: [{ id: 'existing', name: 'Taken Over' }] };
    const auth = portalAuth();
    const browser = new Browser(auth.handler);
    const { callback } = await providerSignIn(browser, { sub: 'person-22', email: 'other@example.test', email_verified: true });
    expect(callback.headers.get('location')).toBe('/app');
    expect(await sessionUser(browser)).not.toBeNull();
    expect(await organization('existing')).toEqual({ id: 'existing', name: 'Existing', slug: 'existing', plan: 'free', created_at: '2026-01-01T00:00:00.000Z' });
    expect(warn.mock.calls.map(([line]) => JSON.parse(String(line)))).toContainEqual(expect.objectContaining({ event: 'access_provider_organization_refused', organization_id: 'existing' }));
  });

  it('skips invalid entries and creates the valid ones', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    answer = { stored: true, organizations: [
      { id: '../escape', name: 'Path' }, { id: 'analytics-v1', name: 'Reserved' }, { id: 'ok-org', name: '' },
      { id: 'ok-org', name: 'x'.repeat(81) }, { id: 'ok-org', name: 'Bad\u0007name' }, { id: 7, name: 'Number' } as never,
      { id: 'ok-org', name: 'Valid' }, { id: 'ok-org', name: 'Duplicate' },
    ] };
    const auth = portalAuth();
    const browser = new Browser(auth.handler);
    await providerSignIn(browser, { sub: 'person-23', email: 'mixed@example.test', email_verified: true });
    expect(await sessionUser(browser)).not.toBeNull();
    expect((await store.listDocs<Organization>('organizations')).map(org => [org.id, org.name])).toEqual([['ok-org', 'Valid']]);
    expect(warn.mock.calls.map(([line]) => JSON.parse(String(line)))).toContainEqual({ event: 'access_provider_organization_invalid', skipped: 7 });
  });

  it('fails the sign-in when an Organization cannot be stored, so a retry creates it', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    answer = { stored: true, organizations: [{ id: 'later-org', name: 'Later' }] };
    const original = store.compareAndReplaceDoc.bind(store);
    const spy = vi.spyOn(store, 'compareAndReplaceDoc').mockImplementation(async (path, ...rest) => {
      if (path === paths.org('later-org')) throw new Error('store down');
      return original(path, ...rest);
    });
    const auth = portalAuth();
    const browser = new Browser(auth.handler);
    const { callback } = await providerSignIn(browser, { sub: 'person-24', email: 'retry@example.test', email_verified: true });
    expect(new URL(callback.headers.get('location')!, ORIGIN).searchParams.get('error')).toBe('access_provider_unavailable');
    expect(await sessionUser(browser)).toBeNull();

    spy.mockRestore();
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const retry = new Browser(auth.handler);
    await providerSignIn(retry, { sub: 'person-24', email: 'retry@example.test', email_verified: true });
    expect(await sessionUser(retry)).not.toBeNull();
    expect(await organization('later-org')).toMatchObject({ name: 'Later', created_by_access_provider: true });
  });

  it('creates nothing in the mode link, where Core\'s own Organizations still decide, and the sign-in continues', async () => {
    vi.stubEnv('ACCESS_PROVIDER_MODE', 'link');
    try {
      answer = { stored: true, organizations: [{ id: 'linked-only', name: 'Linked only' }] };
      const browser = new Browser(portalAuth().handler);
      await providerSignIn(browser, { sub: 'person-26', email: 'link@example.test', email_verified: true });
      expect(handed).toHaveLength(1);
      expect(await sessionUser(browser)).not.toBeNull();
      expect(await organization('linked-only')).toBeNull();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('creates nothing without a bound provider', async () => {
    setAccessProviderRuntime(null);
    answer = { stored: true, organizations: [{ id: 'never', name: 'Never' }] };
    await providerSignIn(new Browser(portalAuth().handler), { sub: 'person-25', email: 'none@example.test', email_verified: true });
    expect(await organization('never')).toBeNull();
  });
});

describe('the access answer a sign-in brings', () => {
  const acme = { id: 'acme', name: 'Acme', role: 'owner' as const, groups: [{ id: 'default', name: 'Default', default: true, internal: true, capabilities: ['typeroll.site.read' as const] }] };
  let asked: number;
  beforeEach(async () => {
    _resetExternalAccessForTests();
    await store.setDoc(paths.org('acme'), { id: 'acme', name: 'Acme', slug: 'acme', plan: 'free' });
    asked = 0;
    vi.spyOn(service, 'access').mockImplementation(async () => { asked++; return { ok: true, value: { organizations: [{ ...acme, role: 'editor' }] } }; });
  });
  afterEach(() => _resetExternalAccessForTests());

  /** The signed-in person's role in Acme, asked as a page in a new isolate would. */
  const roleInNewIsolate = async (browser: Browser) => {
    _newIsolateForTests();
    return accessDecisions().organizationRole((await sessionUser(browser))!.id, 'acme');
  };

  it('answers the first page without asking the provider again', async () => {
    answer = { stored: true, access: { organizations: [acme] } };
    const browser = new Browser(portalAuth().handler);
    await providerSignIn(browser, { sub: 'person-30', email: 'fast@example.test', email_verified: true });
    expect(await roleInNewIsolate(browser)).toBe('owner');
    expect(asked).toBe(0);
  });

  it('asks the provider as before when it brings no answer (an older provider) or one that cannot be read', async () => {
    const browser = new Browser(portalAuth().handler);
    await providerSignIn(browser, { sub: 'person-31', email: 'older@example.test', email_verified: true });
    expect(await roleInNewIsolate(browser)).toBe('editor');
    expect(asked).toBe(1);

    answer = { stored: true, access: { organizations: 'all' } as never };
    const other = new Browser(portalAuth().handler, '198.51.100.31');
    await providerSignIn(other, { sub: 'person-32', email: 'unreadable@example.test', email_verified: true });
    expect(await sessionUser(other)).not.toBeNull();
    expect(await roleInNewIsolate(other)).toBe('editor');
    expect(asked).toBe(2);
  });

  it('includes an Organization the sign-in created, and an older provider\'s sign-in that created one drops what was kept', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const studio = { ...acme, id: 'acme-studio', name: 'Acme Studio' };
    answer = { stored: true, organizations: [{ id: 'acme-studio', name: 'Acme Studio' }], access: { organizations: [acme, studio] } };
    const browser = new Browser(portalAuth().handler);
    await providerSignIn(browser, { sub: 'person-33', email: 'studio@example.test', email_verified: true });
    _newIsolateForTests();
    const userId = (await sessionUser(browser))!.id;
    expect((await accessDecisions().organizations({ userId })).map(organization => organization.id)).toEqual(['acme', 'acme-studio']);
    expect(asked).toBe(0);

    // Without an answer: an earlier kept one is dropped, so the new Organization shows at the next question.
    await store.setDoc(_sharedAccessPathForTests(userId), { value: { organizations: [] }, expires_at: Date.now() + 20_000, delete_at: Date.now() + 20_000 });
    answer = { stored: true, organizations: [{ id: 'acme-later', name: 'Acme Later' }] };
    await providerSignIn(new Browser(portalAuth().handler, '198.51.100.33'), { sub: 'person-33', email: 'studio@example.test', email_verified: true });
    expect(await store.getDoc(_sharedAccessPathForTests(userId))).toMatchObject({ dropped: expect.any(String) });
  });

  it('is dropped when the person signs out', async () => {
    answer = { stored: true, access: { organizations: [acme] } };
    const browser = new Browser(portalAuth().handler);
    await providerSignIn(browser, { sub: 'person-34', email: 'out@example.test', email_verified: true });
    const userId = (await sessionUser(browser))!.id;
    expect(await store.getDoc(_sharedAccessPathForTests(userId))).toMatchObject({ value: { organizations: [{ id: 'acme' }] } });
    expect((await browser.post('/api/auth/sign-out', {})).status).toBe(200);
    expect(await store.getDoc(_sharedAccessPathForTests(userId))).toMatchObject({ dropped: expect.any(String) });
    _newIsolateForTests();
    expect(await accessDecisions().organizationRole(userId, 'acme')).toBe('editor');
    expect(asked).toBe(1);
  });

  it('is kept by a sign-in right after a sign-out, so its first page does not ask the provider', async () => {
    answer = { stored: true, access: { organizations: [acme] } };
    const browser = new Browser(portalAuth().handler);
    const person = { sub: 'person-36', email: 'again@example.test', email_verified: true };
    await providerSignIn(browser, person);
    const userId = (await sessionUser(browser))!.id;
    expect((await browser.post('/api/auth/sign-out', {})).status).toBe(200);
    expect(await store.getDoc(_sharedAccessPathForTests(userId))).toMatchObject({ dropped: expect.any(String), reason: 'session_ended' });
    // Within a second, far inside the room left for another isolate's clock.
    await providerSignIn(browser, person);
    expect(await store.getDoc(_sharedAccessPathForTests(userId))).toMatchObject({ value: { organizations: [{ id: 'acme', role: 'owner' }] } });
    expect(await roleInNewIsolate(browser)).toBe('owner');
    expect(asked).toBe(0);
  });

  it('keeps nothing in the mode link, where the provider does not decide', async () => {
    vi.stubEnv('ACCESS_PROVIDER_MODE', 'link');
    try {
      answer = { stored: true, access: { organizations: [acme] } };
      const browser = new Browser(portalAuth().handler);
      await providerSignIn(browser, { sub: 'person-35', email: 'linkonly@example.test', email_verified: true });
      expect(await store.getDoc(_sharedAccessPathForTests((await sessionUser(browser))!.id))).toBeNull();
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
