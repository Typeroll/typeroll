// The provider's question about which Sites one of its Organizations or groups still has
// (lib/access-provider/organization-sites.ts), the address where an Organization's people are managed, and the
// Organization's name following the provider's.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { paths, type Organization } from '@typeroll/shared';
import { setRuntimeStore, getStore, type ReadWriteStore } from '../../lib/datastore';
import { ORIGIN, memoryStore } from '../helpers/identity';
import { OIDC_CLIENT, OIDC_ISSUER, fakeOidcProvider, type FakeOidcProvider } from '../helpers/oidc-provider';
import { _resetPortalAuthForTests } from '../../lib/identity/portal-auth';
import { enforceCsrf } from '../../lib/csrf';
import { accessDecisions, accessProviderDescription, setAccessProviderRuntime } from '../../lib/access-provider';
import { _resetExternalAccessForTests } from '../../lib/access-provider/external';
import { ORGANIZATION_SITES_EVENT, SITES_NAMED } from '../../lib/access-provider/organization-sites';
import { ACCESS_PROVIDER_API, ACCESS_PROVIDER_VERSION, type AccessOrganization, type AccessProviderMethods } from '../../lib/access-provider/contract';
import { POST } from '../../pages/api/access-provider/sites';

let store: ReadWriteStore;
let provider: FakeOidcProvider;
let organizations: AccessOrganization[];
let service: AccessProviderMethods;

const acme = (over: Partial<AccessOrganization> = {}): AccessOrganization => ({
  id: 'acme', name: 'Acme', role: 'owner', groups: [
    { id: 'team', name: 'Team', default: true, internal: true, capabilities: ['typeroll.site.read'] },
    { id: 'client', name: 'Client', default: false, internal: true, capabilities: ['typeroll.site.read'] },
  ], ...over,
});
const token = (event: unknown, claims: Record<string, unknown> = {}, options: Parameters<FakeOidcProvider['logoutToken']>[1] = {}) =>
  provider.logoutToken({ exp: Math.floor(Date.now() / 1000) + 120, events: { [ORGANIZATION_SITES_EVENT]: event }, ...claims }, { typ: 'provider-request+jwt', ...options });
const ask = (value: string, field = 'request_token') => POST({
  request: new Request(`${ORIGIN}/api/access-provider/sites`, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ [field]: value }).toString(),
  }),
} as never) as Promise<Response>;

beforeEach(async () => {
  vi.stubEnv('AUTH_SECRET', 'test-auth-secret-0123456789abcdef-0123456789');
  vi.stubEnv('PORTAL_PUBLIC_URL', ORIGIN);
  vi.stubEnv('OIDC_SIGNIN_PROVIDER_ID', 'example-id');
  vi.stubEnv('OIDC_SIGNIN_NAME', 'Example ID');
  vi.stubEnv('OIDC_SIGNIN_ISSUER', OIDC_ISSUER);
  vi.stubEnv('OIDC_SIGNIN_CLIENT_ID', OIDC_CLIENT.clientId);
  vi.stubEnv('OIDC_SIGNIN_CLIENT_SECRET', OIDC_CLIENT.clientSecret);
  for (const level of ['info', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation(() => {});
  store = memoryStore();
  setRuntimeStore(() => store);
  provider = fakeOidcProvider();
  vi.stubGlobal('fetch', provider.fetch);
  organizations = [acme()];
  service = {
    describe: async () => ({ ok: true, value: { api: ACCESS_PROVIDER_API, version: ACCESS_PROVIDER_VERSION, name: 'Example Accounts', manage_url: 'https://accounts.example.test/people' } }),
    members: async () => ({ ok: true, value: { members: [] } }),
    forget: async () => ({ ok: true, value: { forgotten: true } }),
    signedIn: async () => ({ ok: true, value: { stored: true } }),
    access: async () => ({ ok: true, value: { organizations } }),
    organizationFor: async ({ provider_organization_id }) => ({
      ok: true, value: { organization: provider_organization_id === 'provider-acme' ? { id: 'acme', default_group_id: 'team' } : null },
    }),
  };
  setAccessProviderRuntime(() => service);
  _resetExternalAccessForTests();
  _resetPortalAuthForTests();
  await store.setDoc(paths.org('acme'), { name: 'Acme', slug: 'acme', plan: 'free' });
  await store.setDoc(paths.site('acme', 'main'), { name: 'Main', slug: 'main' });
  await store.setDoc(paths.site('acme', 'campaign'), { name: 'Campaign', slug: 'campaign', access_group: 'team', archived_at: '2026-01-01T00:00:00.000Z' });
  await store.setDoc(paths.site('acme', 'shop'), { name: 'Shop', slug: 'shop', access_group: 'client' });
});
afterEach(() => {
  setAccessProviderRuntime(null);
  setRuntimeStore(null as never);
  _resetPortalAuthForTests();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('which Sites an Organization still has', () => {
  it('counts every Site of the Organization, archived ones too', async () => {
    const response = await ask(token({ organization_id: 'provider-acme' }));
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({ sites: 3, names: ['Campaign', 'Main', 'Shop'], default_group: false });
  });

  it('counts the Sites of one group, with those that name none in the default group', async () => {
    expect(await (await ask(token({ organization_id: 'provider-acme', group_id: 'client' }))).json()).toEqual({ sites: 1, names: ['Shop'], default_group: false });
    expect(await (await ask(token({ organization_id: 'provider-acme', group_id: 'team' }))).json()).toEqual({ sites: 2, names: ['Campaign', 'Main'], default_group: true });
    expect(await (await ask(token({ organization_id: 'provider-acme', group_id: 'empty' }))).json()).toEqual({ sites: 0, names: [], default_group: false });
  });

  it('answers zero for an Organization this deployment does not have, and names only the first Sites', async () => {
    expect(await (await ask(token({ organization_id: 'provider-other' }))).json()).toEqual({ sites: 0, names: [], default_group: false });
    for (let index = 0; index < 30; index++) await store.setDoc(paths.site('acme', `more-${index}`), { name: `More ${index}`, slug: `more-${index}` });
    const many = await (await ask(token({ organization_id: 'provider-acme' }))).json() as { sites: number; names: string[] };
    expect(many.sites).toBe(33);
    expect(many.names).toHaveLength(SITES_NAMED);
  });

  it('refuses anything but a current request token of the provider for this client', async () => {
    const event = { organization_id: 'provider-acme' };
    const refused = {
      'a logout token type': token(event, {}, { typ: 'logout+jwt' }),
      'an untyped token': token(event, {}, { typ: 'JWT' }),
      'another key': token(event, {}, { key: provider.otherKey() }),
      'another client': token(event, { aud: 'someone-else' }),
      'another issuer': token(event, { iss: 'https://other.example.test' }),
      'an old token': token(event, { iat: Math.floor(Date.now() / 1000) - 3_600 }),
      'an expired token': token(event, { exp: Math.floor(Date.now() / 1000) - 600 }),
      'no jti': token(event, { jti: undefined }),
      'another event': provider.logoutToken({}, { typ: 'provider-request+jwt' }),
      'a malformed id': token({ organization_id: '../acme' }),
      'a malformed group': token({ organization_id: 'provider-acme', group_id: '' }),
      'no token at all': 'nonsense',
    };
    for (const [what, value] of Object.entries(refused)) {
      const response = await ask(value);
      expect([what, response.status]).toEqual([what, 400]);
      expect(await response.text()).not.toContain('Main');
    }
    expect((await ask(token(event), 'logout_token')).status).toBe(400);
  });

  it('answers 503 rather than zero when the provider cannot say which Organization it is', async () => {
    service.organizationFor = async () => ({ ok: false, error: { code: 'provider_unavailable', status: 503, message: 'down' } });
    expect((await ask(token({ organization_id: 'provider-acme' }))).status).toBe(503);
    service.organizationFor = async () => { throw new Error('broken'); };
    expect((await ask(token({ organization_id: 'provider-acme' }))).status).toBe(503);
    service.organizationFor = async () => ({ ok: true, value: {} as never });
    expect((await ask(token({ organization_id: 'provider-acme' }))).status).toBe(503);
  });

  it('does not exist without a provider that supports it', async () => {
    const value = token({ organization_id: 'provider-acme' });
    delete service.organizationFor;
    expect((await ask(value)).status).toBe(404);
    setAccessProviderRuntime(null);
    expect((await ask(value)).status).toBe(404);
  });

  it('needs no portal Origin, unlike its neighbours', () => {
    const check = (pathname: string) => enforceCsrf({ request: new Request(`${ORIGIN}${pathname}`, { method: 'POST' }), url: new URL(pathname, ORIGIN) });
    expect(check('/api/access-provider/sites')).toBeNull();
    expect(check('/api/access-provider/sites/other')?.status).toBe(403);
  });
});

describe('where people are managed', () => {
  const at = (site?: { access_group?: string }) => accessProviderDescription({ userId: 'olga', orgId: 'acme', ...(site ? { site } : {}) }).then(value => value?.manage_url);

  it('opens the Organization, or the Site\'s group, when the provider names an address', async () => {
    const [team, client] = acme().groups;
    organizations = [acme({ manage_url: 'https://accounts.example.test/people?org=1', groups: [team!, { ...client!, manage_url: 'https://accounts.example.test/people?org=1&group=client' }] })];
    expect(await at()).toBe('https://accounts.example.test/people?org=1');
    expect(await at({ access_group: 'client' })).toBe('https://accounts.example.test/people?org=1&group=client');
    expect(await at({})).toBe('https://accounts.example.test/people?org=1');
    expect((await accessProviderDescription())?.manage_url).toBe('https://accounts.example.test/people');
    // A kept answer read by another isolate still carries them.
    expect(await at({ access_group: 'client' })).toContain('group=client');
  });

  it('keeps the general address without one, with one that is no web address, and when the provider cannot answer', async () => {
    expect(await at()).toBe('https://accounts.example.test/people');
    _resetExternalAccessForTests();
    organizations = [acme({ manage_url: 'javascript:alert(1)' })];
    expect(await at()).toBe('https://accounts.example.test/people');
    _resetExternalAccessForTests();
    service.access = async () => { throw new Error('down'); };
    expect(await at()).toBe('https://accounts.example.test/people');
  });
});

describe('the Organization\'s name', () => {
  const stored = async () => (await getStore().getDoc<Organization>(paths.org('acme')))!;
  const open = () => accessDecisions().organizations({ userId: `olga-${randomUUID().slice(0, 8)}` } as never);

  it('follows the provider\'s and changes nothing else', async () => {
    organizations = [acme({ name: '  Acme & Sons ' })];
    await open();
    expect(await stored()).toMatchObject({ name: 'Acme & Sons', slug: 'acme', plan: 'free' });
  });

  it('stays when the provider names none Core can store', async () => {
    for (const name of ['', '   ', 'x'.repeat(81), 'Ac\u0000me', 7 as unknown as string]) {
      organizations = [acme({ name })];
      await open();
      expect((await stored()).name).toBe('Acme');
    }
  });

  it('does not fail the request when it cannot be stored', async () => {
    organizations = [acme({ name: 'Renamed' })];
    vi.spyOn(store, 'updateDoc').mockRejectedValue(new Error('store down'));
    expect(await open()).toEqual([{ id: 'acme', name: 'Renamed', role: 'owner' }]);
    expect((await stored()).name).toBe('Acme');
  });
});
