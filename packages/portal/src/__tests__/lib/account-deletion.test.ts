// Deleting an account: by the person on /account/delete (lib/account-deletion.ts, POST /api/account/delete), and
// with provider-only sign-in by a signed event of the identity provider (lib/access-provider/account-events.ts).
// Offline: Better Auth over an in-memory store and the fake OpenID Connect provider.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AstroCookies } from 'astro';
import { paths } from '@typeroll/shared';
import { setRuntimeStore, type ReadWriteStore } from '../../lib/datastore';
import { Browser, ORIGIN, memoryStore } from '../helpers/identity';
import { OIDC_CLIENT, OIDC_ISSUER, fakeOidcProvider, type FakeOidcProvider, type OidcPerson } from '../helpers/oidc-provider';
import { getPortalAuth, _resetPortalAuthForTests, type PortalAuth } from '../../lib/identity/portal-auth';
import { _setAccountMailSenderForTests } from '../../lib/identity/account-mail';
import { enforceCsrf } from '../../lib/csrf';
import { safeReturnPath } from '../../lib/return-path';
import { removeAccount } from '../../lib/account-deletion';
import { activateMobileDevice, createMobileDevice, createPersonalConnection, verifyApiToken } from '../../lib/api-keys';
import { deviceHash } from '../../lib/mobile-app';
import { ACCOUNT_DELETED_EVENT } from '../../lib/access-provider/account-events';
import { ORGANIZATION_SITES_EVENT } from '../../lib/access-provider/organization-sites';
import { setAccessProviderRuntime } from '../../lib/access-provider';
import { _resetExternalAccessForTests } from '../../lib/access-provider/external';
import { ACCESS_PROVIDER_API, ACCESS_PROVIDER_VERSION, type AccessProviderMethods } from '../../lib/access-provider/contract';
import { POST as deleteRoute } from '../../pages/api/account/delete';
import { POST as eventRoute } from '../../pages/api/access-provider/account-events';

const SECRET = 'test-auth-secret-0123456789abcdef-0123456789';
const PROVIDER_ID = 'example-id';
const PASSWORD = 'correct horse battery';
const ADA = { sub: 'person-ada', email: 'ada@example.test', email_verified: true };
const GRACE = { sub: 'person-grace', email: 'grace@example.test', email_verified: true };

let store: ReadWriteStore;
let provider: FakeOidcProvider;
let mail: string[];
let forget: AccessProviderMethods['forget'];
const service: AccessProviderMethods = {
  describe: async () => ({ ok: true, value: { api: ACCESS_PROVIDER_API, version: ACCESS_PROVIDER_VERSION, name: 'Example Accounts', manage_url: null } }),
  members: async () => ({ ok: true, value: { members: [] } }),
  forget: input => forget(input),
  signedIn: async () => ({ ok: true, value: { stored: true } }),
  access: async () => ({ ok: true, value: { organizations: [] } }),
};

function configure(mode: 'standard' | 'provider_only') {
  vi.stubEnv('AUTH_SECRET', SECRET);
  vi.stubEnv('PORTAL_PUBLIC_URL', ORIGIN);
  if (mode === 'provider_only') {
    vi.stubEnv('OIDC_SIGNIN_ISSUER', OIDC_ISSUER);
    vi.stubEnv('OIDC_SIGNIN_CLIENT_ID', OIDC_CLIENT.clientId);
    vi.stubEnv('OIDC_SIGNIN_CLIENT_SECRET', OIDC_CLIENT.clientSecret);
    vi.stubEnv('OIDC_SIGNIN_PROVIDER_ID', PROVIDER_ID);
    vi.stubEnv('OIDC_SIGNIN_NAME', 'Example ID');
    vi.stubEnv('ACCESS_PROVIDER_MODE', 'enforce');
    setAccessProviderRuntime(() => service);
  }
  _resetExternalAccessForTests();
  _resetPortalAuthForTests();
  return getPortalAuth()!;
}

function requestCookies(jar: Map<string, string>) {
  return {
    get: (name: string) => { const value = jar.get(name); return value === undefined ? undefined : { value: decodeURIComponent(value) }; },
    set: (name: string, value: string) => { jar.set(name, encodeURIComponent(value)); },
    delete: (name: string) => { jar.delete(name); },
    has: (name: string) => jar.has(name),
  } as unknown as AstroCookies;
}

async function sessionUser(browser: Browser) {
  const response = await browser.request('/api/auth/get-session');
  return ((await response.json()) as { user: { id: string; email: string } } | null)?.user ?? null;
}

async function passwordSession(auth: PortalAuth, email: string) {
  const browser = new Browser(auth.handler, '198.51.100.9');
  await browser.post('/api/auth/sign-up/email', { email, password: PASSWORD, name: 'Password Person' });
  const link = mail.at(-1)!.match(/https?:\/\/\S+/)![0]!.replace(ORIGIN, '');
  const confirming = new Browser(auth.handler);
  confirming.cookies = new Map(browser.cookies);
  await confirming.request(link);
  expect((await browser.post('/api/auth/sign-in/email', { email, password: PASSWORD })).status).toBe(200);
  return { browser, userId: (await sessionUser(browser))!.id };
}

async function providerSignIn(auth: PortalAuth, person: OidcPerson) {
  const browser = new Browser(auth.handler, '198.51.100.30');
  provider.state.person = person;
  const started = await browser.post('/api/auth/sign-in/social', { provider: PROVIDER_ID, callbackURL: '/app' });
  const authorization = provider.authorize((await started.json() as { url: string }).url);
  const callback = await browser.request(`/api/auth/callback/${PROVIDER_ID}?code=synthetic-code&state=${encodeURIComponent(authorization.searchParams.get('state')!)}`);
  expect(callback.status).toBe(302);
  return { browser, userId: (await sessionUser(browser))!.id };
}

async function join(orgId: string, userId: string, role: 'owner' | 'editor', email = `${userId}@example.test`) {
  if (!await store.getDoc(paths.org(orgId))) await store.setDoc(paths.org(orgId), { name: orgId === 'acme' ? 'Acme' : orgId, slug: orgId, plan: 'free' });
  await store.setDoc(`${paths.members(orgId)}/${userId}`, { email, role, joined_at: '2026-01-01T00:00:00.000Z' });
  await store.setDoc(`user_organizations/${encodeURIComponent(userId)}/organizations/${orgId}`, { org_id: orgId });
}

async function device(userId: string) {
  const key = await createMobileDevice(userId, { hash: deviceHash(userId, 'phone-0123456789abcdef'), name: 'Phone' }, 600_000);
  await activateMobileDevice(userId, key.prefix, 20);
  return key.token;
}

const submit = (browser: Browser, fields: Record<string, string>, headers: Record<string, string> = { origin: ORIGIN }) => deleteRoute({
  cookies: requestCookies(browser.cookies),
  request: new Request(`${ORIGIN}/api/account/delete`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers }, body: new URLSearchParams(fields).toString() }),
} as never) as Promise<Response>;
const result = (response: Response) => new URL(response.headers.get('location')!, ORIGIN).searchParams.get('result');
const csrf = (path: string, headers: Record<string, string>, body: string) => enforceCsrf({
  url: new URL(`${ORIGIN}${path}`),
  request: new Request(`${ORIGIN}${path}`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers }, body }),
});
const users = () => store.listDocs<{ id: string; email: string }>('auth_user');

beforeEach(() => {
  store = memoryStore();
  mail = [];
  forget = async () => ({ ok: true, value: { forgotten: true } });
  _setAccountMailSenderForTests(async message => { mail.push(message.text); });
  provider = fakeOidcProvider();
  vi.stubGlobal('fetch', provider.fetch);
  setRuntimeStore(() => store);
  for (const level of ['log', 'info', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  setRuntimeStore(null);
  setAccessProviderRuntime(null);
  _setAccountMailSenderForTests(null);
  _resetExternalAccessForTests();
  _resetPortalAuthForTests();
});

describe('a person deletes their own account', () => {
  it('ends every session, token and device, leaves the Organizations, and removes the account', async () => {
    const auth = configure('standard');
    const { browser, userId } = await passwordSession(auth, 'pat@example.test');
    const other = await passwordSession(auth, 'other@example.test');
    await join('acme', userId, 'owner');
    await join('acme', other.userId, 'owner');
    await join('beta', userId, 'editor');
    const token = (await createPersonalConnection(userId, 'Script', 'api_token')).token;
    const phone = await device(userId);
    const theirs = await device(other.userId);
    expect(await verifyApiToken(token)).not.toBeNull();

    const response = await submit(browser, { confirm_email: 'Pat@Example.test' });
    expect(response.status).toBe(303);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(result(response)).toBe('deleted');

    expect(await sessionUser(browser)).toBeNull();
    expect(await verifyApiToken(token)).toBeNull();
    expect(await verifyApiToken(phone)).toBeNull();
    expect((await users()).map(user => user.email)).toEqual(['other@example.test']);
    expect((await store.listDocs('auth_session')).every(session => (session as { userId?: string }).userId === other.userId)).toBe(true);
    expect((await store.listDocs('auth_account')).every(account => (account as { userId?: string }).userId === other.userId)).toBe(true);
    expect(await store.getDoc(`${paths.members('acme')}/${userId}`)).toBeNull();
    expect(await store.getDoc(`${paths.members('beta')}/${userId}`)).toBeNull();
    expect(await store.listDocs(`user_organizations/${userId}/organizations`)).toEqual([]);
    expect(await store.listDocs(`personal_connections/${userId}/connections`)).toEqual([]);
    // Nothing of anyone else.
    expect(await store.getDoc(`${paths.members('acme')}/${other.userId}`)).not.toBeNull();
    expect(await verifyApiToken(theirs)).not.toBeNull();
    expect(await sessionUser(other.browser)).toMatchObject({ email: 'other@example.test' });
    // The address is free again.
    expect((await passwordSession(auth, 'pat@example.test')).userId).not.toBe(userId);
  });

  it('refuses the only owner of an Organization and changes nothing', async () => {
    const auth = configure('standard');
    const { browser, userId } = await passwordSession(auth, 'pat@example.test');
    const other = await passwordSession(auth, 'other@example.test');
    await join('acme', userId, 'owner');
    await join('acme', other.userId, 'editor');
    await join('beta', userId, 'editor');
    const phone = await device(userId);
    expect(result(await submit(browser, { confirm_email: 'pat@example.test' }))).toBe('last_owner');
    expect(await sessionUser(browser)).toMatchObject({ email: 'pat@example.test' });
    expect(await verifyApiToken(phone)).not.toBeNull();
    expect(await store.getDoc(`${paths.members('beta')}/${userId}`)).not.toBeNull();
    expect(await removeAccount({ userId }, 'core')).toEqual({ ok: false, code: 'last_owner', organizations: [{ id: 'acme', name: 'Acme' }] });
    // With another owner it goes through.
    await join('acme', other.userId, 'owner');
    expect(result(await submit(browser, { confirm_email: 'pat@example.test' }))).toBe('deleted');
  });

  it('asks for the address, and for the password once the sign-in is older than ten minutes', async () => {
    const auth = configure('standard');
    const { browser } = await passwordSession(auth, 'pat@example.test');
    expect(result(await submit(browser, {}))).toBe('email_mismatch');
    expect(result(await submit(browser, { confirm_email: 'other@example.test' }))).toBe('email_mismatch');
    vi.useFakeTimers({ now: Date.now() + 11 * 60_000, toFake: ['Date'] });
    expect(result(await submit(browser, { confirm_email: 'pat@example.test' }))).toBe('password_required');
    expect(result(await submit(browser, { confirm_email: 'pat@example.test', password: 'not the password' }))).toBe('password_incorrect');
    expect(await users()).toHaveLength(1);
    expect(result(await submit(browser, { confirm_email: 'pat@example.test', password: PASSWORD }))).toBe('deleted');
    expect(await users()).toHaveLength(0);
  });

  it('needs the portal page and a browser session: no other origin, no credential', async () => {
    const auth = configure('standard');
    const { browser, userId } = await passwordSession(auth, 'pat@example.test');
    const token = (await createPersonalConnection(userId, 'Script', 'api_token')).token;
    const phone = await device(userId);
    expect((await submit(browser, { confirm_email: 'pat@example.test' }, { origin: 'https://evil.example' })).status).toBe(403);
    expect((await submit(browser, { confirm_email: 'pat@example.test' }, {})).status).toBe(403);
    const nobody = new Browser(auth.handler);
    expect((await submit(nobody, { confirm_email: 'pat@example.test' })).status).toBe(401);
    for (const credential of [token, phone]) {
      expect((await submit(nobody, { confirm_email: 'pat@example.test' }, { origin: ORIGIN, authorization: `Bearer ${credential}` })).status).toBe(401);
    }
    // A form on another site is stopped before the route too.
    const crossSite = csrf('/api/account/delete', { origin: 'https://evil.example' }, 'confirm_email=pat%40example.test');
    expect(crossSite?.status).toBe(403);
    expect(await users()).toHaveLength(1);
    expect(safeReturnPath('/account/delete')).toBe('/account/delete');
  });

  it('is closed with provider-only sign-in: the account is the provider’s', async () => {
    const auth = configure('provider_only');
    const { browser } = await providerSignIn(auth, ADA);
    const response = await submit(browser, { confirm_email: ADA.email });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: 'account_managed_externally' });
    expect(await sessionUser(browser)).toMatchObject({ email: ADA.email });
  });

  it('keeps an account the access provider cannot let go of, and names no unknown person', async () => {
    const auth = configure('provider_only');
    const { browser, userId } = await providerSignIn(auth, ADA);
    forget = async () => ({ ok: false, error: { code: 'unavailable', message: 'down' } } as never);
    expect(await removeAccount({ userId }, 'provider')).toEqual({ ok: false, code: 'try_again' });
    expect(await sessionUser(browser)).toMatchObject({ email: ADA.email });
    expect(await removeAccount({ userId: 'nobody' }, 'provider')).toEqual({ ok: false, code: 'not_found' });
    expect(await removeAccount({ userId: '../auth_user/x' }, 'provider')).toEqual({ ok: false, code: 'not_found' });
  });
});

describe('the identity provider reports a deleted account', () => {
  const token = (event: unknown, claims: Record<string, unknown> = {}, options: Parameters<FakeOidcProvider['logoutToken']>[1] = {}) =>
    provider.logoutToken({ events: { [ACCOUNT_DELETED_EVENT]: event }, ...claims }, { typ: 'provider-request+jwt', ...options });
  const report = (value: string, field = 'request_token') => eventRoute({
    request: new Request(`${ORIGIN}/api/access-provider/account-events`, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ [field]: value }).toString(),
    }),
  } as never) as Promise<Response>;

  it('removes that person’s account, sessions, tokens and devices, and nobody else’s', async () => {
    const auth = configure('provider_only');
    const ada = await providerSignIn(auth, ADA);
    const grace = await providerSignIn(auth, GRACE);
    await join('acme', ada.userId, 'owner');
    const phone = await device(ada.userId);
    const connection = (await createPersonalConnection(ada.userId, 'Assistant')).token;
    const theirs = await device(grace.userId);

    const response = await report(token({ sub: ADA.sub }));
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({ deleted: true });
    expect(await sessionUser(ada.browser)).toBeNull();
    expect(await verifyApiToken(phone)).toBeNull();
    expect(await verifyApiToken(connection)).toBeNull();
    expect((await users()).map(user => user.email)).toEqual([GRACE.email]);
    // The only owner is not refused: the provider decides who belongs to an Organization.
    expect(await store.getDoc(`${paths.members('acme')}/${ada.userId}`)).toBeNull();
    expect(await sessionUser(grace.browser)).toMatchObject({ email: GRACE.email });
    expect(await verifyApiToken(theirs)).not.toBeNull();
    // Reported again, or for someone unknown here: nothing to delete.
    expect(await (await report(token({ sub: ADA.sub }))).json()).toEqual({ deleted: false });
    expect(await (await report(token({ sub: 'someone-unknown' }))).json()).toEqual({ deleted: false });
    expect(await users()).toHaveLength(1);
  });

  it('refuses everything that is not a fresh request token of the provider for this event', async () => {
    const auth = configure('provider_only');
    const ada = await providerSignIn(auth, ADA);
    const now = Math.floor(Date.now() / 1000);
    const refused: Array<[string, Promise<Response>]> = [
      ['a logout token', report(provider.logoutToken({ sub: ADA.sub }))],
      ['a logout token naming the event', report(provider.logoutToken({ events: { [ACCOUNT_DELETED_EVENT]: { sub: ADA.sub } } }))],
      ['another key', report(token({ sub: ADA.sub }, {}, { key: provider.otherKey() }))],
      ['another audience', report(token({ sub: ADA.sub }, { aud: 'another-client' }))],
      ['another issuer', report(token({ sub: ADA.sub }, { iss: 'https://elsewhere.example.test' }))],
      ['another event', report(provider.logoutToken({ events: { [ORGANIZATION_SITES_EVENT]: { sub: ADA.sub } } }, { typ: 'provider-request+jwt' }))],
      ['the subject outside the event', report(token({}, { sub: ADA.sub }))],
      ['an empty subject', report(token({ sub: '' }))],
      ['a subject that is not text', report(token({ sub: 7 }))],
      ['no jti', report(token({ sub: ADA.sub }, { jti: undefined }))],
      ['too old', report(token({ sub: ADA.sub }, { iat: now - 600 }))],
      ['another field', report(token({ sub: ADA.sub }), 'logout_token')],
      ['not a token', report('nonsense')],
    ];
    for (const [what, response] of refused) expect((await response).status, what).toBe(400);
    expect(await sessionUser(ada.browser)).toMatchObject({ email: ADA.email });
    expect(await users()).toHaveLength(1);
  });

  it('acts once per token', async () => {
    const auth = configure('provider_only');
    await providerSignIn(auth, ADA);
    const once = token({ sub: ADA.sub });
    expect((await report(once)).status).toBe(200);
    // The same person signs up again at the provider; the old report must not delete the new account.
    const again = await providerSignIn(auth, ADA);
    const replay = await report(once);
    expect(replay.status).toBe(400);
    expect(await sessionUser(again.browser)).toMatchObject({ email: ADA.email });
  });

  it('answers 503 and accepts the same token again when the account could not be removed', async () => {
    const auth = configure('provider_only');
    const ada = await providerSignIn(auth, ADA);
    forget = async () => ({ ok: false, error: { code: 'unavailable', message: 'down' } } as never);
    const same = token({ sub: ADA.sub });
    const failed = await report(same);
    expect(failed.status).toBe(503);
    expect(await failed.json()).toMatchObject({ code: 'account_event_unavailable' });
    expect(await sessionUser(ada.browser)).toMatchObject({ email: ADA.email });
    forget = async () => ({ ok: true, value: { forgotten: true } });
    expect(await (await report(same)).json()).toEqual({ deleted: true });
  });

  it('exists only with provider-only sign-in, and needs no Origin', async () => {
    configure('standard');
    expect((await report('anything')).status).toBe(404);
    expect(csrf('/api/access-provider/account-events', {}, 'request_token=x')).toBeNull();
  });
});
