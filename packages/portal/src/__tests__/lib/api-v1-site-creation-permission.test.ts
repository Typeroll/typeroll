// Creating a Site through the REST API follows the portal's rule
// (authorizeSiteCreation): a personal connection of any member passes the
// root guard for the creation routes only, and the same decision the New
// site page uses admits or refuses. Every other root route keeps needing an
// owner or administrator.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { paths, type Site } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import {
  ACCESS_PROVIDER_API, ACCESS_PROVIDER_VERSION,
  type AccessGroup, type AccessOrganization, type AccessProviderDescription, type AccessProviderMethods, type AccessResult, type PersonAccess,
} from '../../lib/access-provider/contract';

const mocks = vi.hoisted(() => ({ session: vi.fn() }));
vi.mock('../../lib/auth', async (importOriginal) => ({ ...await importOriginal<typeof import('../../lib/auth')>(), getSession: mocks.session }));

import { getStore } from '../../lib/datastore';
import { withAccessRequest } from '../../lib/organization-access';
import { createPersonalConnection } from '../../lib/api-keys';
import { requireAnyApiKey } from '../../lib/api-auth';
import { setAccessProviderRuntime } from '../../lib/access-provider';
import { _resetExternalAccessForTests } from '../../lib/access-provider/external';
import { POST as apiCreateSite } from '../../pages/api/v1/sites/index';
import { GET as apiGroups } from '../../pages/api/v1/organization/access-groups';
import { POST as portalCreateSite } from '../../pages/api/sites/create';

type Handler = (context: never) => Promise<Response> | Response;
const cookies = { get: () => undefined, set: vi.fn(), delete: vi.fn() };

const ADMIN_CREATE = [
  'typeroll.site.read', 'typeroll.site.write', 'typeroll.site.design', 'typeroll.site.publish', 'typeroll.site.admin', 'typeroll.site.create',
] as const;
const EDIT = ['typeroll.site.read', 'typeroll.site.write', 'typeroll.site.publish'] as const;
const group = (id: string, capabilities: readonly string[], extra: Partial<AccessGroup> = {}): AccessGroup =>
  ({ id, name: id, default: false, internal: true, capabilities: [...capabilities] as AccessGroup['capabilities'], ...extra });

/** u1's answer in acme. No answer names the Organization `other`. */
let role: AccessOrganization['role'] | null = 'editor';
let groups: AccessGroup[] = [];

const service: AccessProviderMethods = {
  describe: vi.fn(async (): Promise<AccessResult<AccessProviderDescription>> => ({ ok: true, value: { api: ACCESS_PROVIDER_API, version: ACCESS_PROVIDER_VERSION, name: 'Example Accounts', manage_url: null } })),
  signedIn: vi.fn(async () => ({ ok: true as const, value: { stored: true } })),
  access: vi.fn(async (): Promise<AccessResult<PersonAccess>> => ({ ok: true, value: { organizations: [{ id: 'acme', name: 'Acme', role: role as AccessOrganization['role'], groups }] } })),
  members: vi.fn(async () => ({ ok: true as const, value: { members: [] } })),
  forget: vi.fn(async () => ({ ok: true as const, value: { forgotten: true } })),
};

function bind(as: AccessOrganization['role'] | null, list: AccessGroup[]) {
  role = as;
  groups = list;
  _resetExternalAccessForTests();
  setAccessProviderRuntime(() => service);
}
function unbind() {
  _resetExternalAccessForTests();
  setAccessProviderRuntime(null);
}

function apiRequest(pathname: string, init: { method?: string; body?: unknown; token: string; organization?: string }): Request {
  return new Request(`https://portal.test${pathname}`, {
    method: init.method ?? 'GET',
    headers: {
      Authorization: `Bearer ${init.token}`, 'Typeroll-Organization': init.organization ?? 'acme',
      ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
}
async function call(handler: Handler, pathname: string, init: { method?: string; body?: unknown; token?: string; organization?: string } = {}): Promise<Response> {
  const request = init.token
    ? apiRequest(pathname, init as { token: string })
    : new Request(`https://portal.test${pathname}`, { method: init.method ?? 'GET', headers: { 'Content-Type': 'application/json' }, ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}) });
  return withAccessRequest(request, async () => handler({ cookies, params: {}, locals: { versionId: 'main' }, request, redirect: (to: string) => new Response(null, { status: 302, headers: { Location: to } }) } as never));
}
const outcome = async (response: Response) => {
  const body = await response.clone().json().catch(() => ({})) as { code?: string };
  return { status: response.status, code: body.code };
};
const create = (token: string, body: Record<string, unknown>, organization?: string) =>
  call(apiCreateSite as Handler, '/api/v1/sites', { method: 'POST', token, body, organization });
const siteDoc = (id: string, org = 'acme') => getStore().getDoc<Site>(paths.site(org, id));
/** The root guard alone, for routes that must stay with owners and administrators. */
const rootGuard = async (token: string, method: string, pathname: string) => {
  const guard = await requireAnyApiKey(apiRequest(pathname, { method, token }));
  return guard.ok ? 200 : guard.response.status;
};

beforeEach(async () => {
  vi.clearAllMocks();
  makeTmpFixtures();
  await resetDatastore();
  const store = getStore();
  await store.setDoc(paths.org('acme'), { id: 'acme', name: 'Acme', slug: 'acme', plan: 'free' });
  await store.setDoc(paths.org('other'), { id: 'other', name: 'Other', slug: 'other', plan: 'free' });
  await store.setDoc(`${paths.members('acme')}/u1`, { id: 'u1', email: 'u1@example.test', role: 'editor', firebase_uid: 'u1', joined_at: '2026-01-01T00:00:00Z' });
  await store.setDoc(`${paths.members('other')}/u2`, { id: 'u2', email: 'u2@example.test', role: 'owner', firebase_uid: 'u2', joined_at: '2026-01-01T00:00:00Z' });
  await store.setDoc(paths.site('acme', 'ws-a-site'), { name: 'A site', slug: 'ws-a-site', access_group: 'ws-a' });
  await store.setDoc(paths.site('acme', 'ws-b-site'), { name: 'B site', slug: 'ws-b-site', access_group: 'ws-b' });
  mocks.session.mockResolvedValue({ userId: 'u1', email: 'u1@example.test', orgId: 'acme' });
});
afterEach(() => {
  unbind();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('with an access provider', () => {
  it('lets a workspace administrator who is not an Organization administrator create a Site, as the portal does', async () => {
    bind('editor', [group('default', EDIT, { default: true }), group('ws-a', ADMIN_CREATE)]);
    const { token } = await createPersonalConnection('u1', 'app', 'api_token');

    const created = await create(token, { name: 'From the app', id: 'from-app' });
    expect(created.status).toBe(201);
    expect((await siteDoc('from-app'))?.access_group).toBe('ws-a');
    const chosen = await create(token, { name: 'Chosen', id: 'chosen', access_group: 'ws-a' });
    expect(chosen.status).toBe(201);

    // The portal answers the same person the same way.
    const portal = await call(portalCreateSite as Handler, '/api/sites/create', { method: 'POST', body: { name: 'Portal', id: 'portal-site' } });
    expect(portal.status).toBe(201);
    expect((await siteDoc('portal-site'))?.access_group).toBe('ws-a');

    const listed = await call(apiGroups as Handler, '/api/v1/organization/access-groups', { token });
    expect(listed.status).toBe(200);
    expect(((await listed.json()) as { groups: Array<{ id: string; can_create_sites: boolean }> }).groups.map(item => [item.id, item.can_create_sites]))
      .toEqual([['default', false], ['ws-a', true]]);
  });

  it('refuses a group the person may not create in, and a workspace that is not theirs', async () => {
    bind('editor', [group('default', EDIT, { default: true }), group('ws-a', ADMIN_CREATE)]);
    const { token } = await createPersonalConnection('u1', 'app', 'api_token');
    expect(await outcome(await create(token, { name: 'No', id: 'no-default', access_group: 'default' }))).toEqual({ status: 403, code: 'site_create_not_allowed' });
    expect(await outcome(await create(token, { name: 'No', id: 'no-ws-b', access_group: 'ws-b' }))).toEqual({ status: 404, code: 'access_group_unknown' });
    expect(await siteDoc('no-default')).toBeNull();
    expect(await siteDoc('no-ws-b')).toBeNull();
  });

  it('refuses an editor without typeroll.site.create, on both routes and in the portal', async () => {
    bind('editor', [group('default', EDIT, { default: true }), group('ws-a', EDIT)]);
    const { token } = await createPersonalConnection('u1', 'app', 'api_token');
    expect(await outcome(await create(token, { name: 'No', id: 'refused' }))).toEqual({ status: 403, code: 'site_create_not_allowed' });
    expect(await siteDoc('refused')).toBeNull();
    expect(await outcome(await call(apiGroups as Handler, '/api/v1/organization/access-groups', { token }))).toEqual({ status: 403, code: 'site_create_not_allowed' });
    const portal = await call(portalCreateSite as Handler, '/api/sites/create', { method: 'POST', body: { name: 'Portal', id: 'portal-refused' } });
    expect(await outcome(portal)).toEqual({ status: 403, code: 'site_create_not_allowed' });
  });

  it('refuses a person without a role in the Organization, whatever their group says', async () => {
    bind(null, [group('ws-a', ADMIN_CREATE, { default: true })]);
    const { token } = await createPersonalConnection('u1', 'app', 'api_token');
    expect((await create(token, { name: 'No', id: 'refused' })).status).toBe(403);
    expect((await call(apiGroups as Handler, '/api/v1/organization/access-groups', { token })).status).toBe(403);
    expect(await siteDoc('refused')).toBeNull();
  });

  it('refuses another Organization', async () => {
    bind('editor', [group('ws-a', ADMIN_CREATE, { default: true })]);
    const { token } = await createPersonalConnection('u1', 'app', 'api_token');
    expect((await create(token, { name: 'No', id: 'refused' }, 'other')).status).toBe(403);
    expect((await call(apiGroups as Handler, '/api/v1/organization/access-groups', { token, organization: 'other' })).status).toBe(403);
    expect(await siteDoc('refused', 'other')).toBeNull();
  });

  it('refuses a read-only token and a token limited to another Organization', async () => {
    bind('editor', [group('ws-a', ADMIN_CREATE, { default: true })]);
    const readOnly = await createPersonalConnection('u1', 'reader', 'api_token', { read_only: true });
    expect(await outcome(await create(readOnly.token, { name: 'No', id: 'refused' }))).toEqual({ status: 403, code: 'token_read_only' });
    const limited = await createPersonalConnection('u1', 'limited', 'api_token', { allowed_org_ids: ['other'] });
    expect(await outcome(await create(limited.token, { name: 'No', id: 'refused' }))).toEqual({ status: 403, code: 'token_organization_not_allowed' });
    expect(await siteDoc('refused')).toBeNull();
  });

  it('copies only a Site the person may open, and uses the collection only with design rights', async () => {
    bind('editor', [group('default', EDIT, { default: true }), group('ws-a', ADMIN_CREATE)]);
    const { token } = await createPersonalConnection('u1', 'app', 'api_token');
    // ws-b is not among the person's groups: its Site reads as missing, as in the portal.
    expect(await outcome(await create(token, { name: 'Copy', id: 'copy-b', from: { site_id: 'ws-b-site' } }))).toEqual({ status: 404, code: 'site_source_not_found' });
    expect(await outcome(await create(token, { name: 'Copy', id: 'copy-c', from: { collection_entry: 'starter' } }))).toEqual({ status: 404, code: 'site_source_not_found' });
    expect(await siteDoc('copy-b')).toBeNull();
    expect(await siteDoc('copy-c')).toBeNull();
    // A Site of their own workspace is a source.
    expect((await create(token, { name: 'Copy', id: 'copy-a', from: { site_id: 'ws-a-site' } })).status).toBe(201);
  });

  it('keeps every other Organization route with owners and administrators', async () => {
    bind('editor', [group('ws-a', ADMIN_CREATE, { default: true })]);
    const { token } = await createPersonalConnection('u1', 'app', 'api_token');
    expect(await rootGuard(token, 'POST', '/api/v1/sites')).toBe(200);
    expect(await rootGuard(token, 'GET', '/api/v1/organization/access-groups')).toBe(200);
    for (const [method, pathname] of [
      ['GET', '/api/v1/organization/members'], ['POST', '/api/v1/organization/invites'], ['GET', '/api/v1/organization/api-keys'],
      ['POST', '/api/v1/organization/access-groups'], ['DELETE', '/api/v1/sites'], ['GET', '/api/v1/organization/dns'],
      ['GET', '/api/v1/organization/site-members'], ['POST', '/api/v1/organization/shared-sites'],
    ] as const) {
      expect([method, pathname, await rootGuard(token, method, pathname)]).toEqual([method, pathname, 403]);
    }
  });

  it('tells an owner or administrator from another member on the context', async () => {
    bind('editor', [group('ws-a', ADMIN_CREATE, { default: true })]);
    const { token } = await createPersonalConnection('u1', 'app', 'api_token');
    const member = await requireAnyApiKey(apiRequest('/api/v1/sites', { method: 'POST', token }));
    expect(member.ok && [member.value.organizationAdmin, member.value.permission]).toEqual([false, 'write']);
    bind('admin', [group('ws-a', ADMIN_CREATE, { default: true })]);
    const admin = await requireAnyApiKey(apiRequest('/api/v1/sites', { method: 'POST', token }));
    expect(admin.ok && [admin.value.organizationAdmin, admin.value.permission]).toEqual([true, 'admin']);
  });
});

describe('built in (no access provider)', () => {
  beforeEach(() => unbind());

  it('lets a member create a Site, as the portal does, and nobody outside the Organization', async () => {
    await getStore().updateDoc(paths.org('acme'), { roles_enforced: true });
    const { token } = await createPersonalConnection('u1', 'app', 'api_token');
    expect((await create(token, { name: 'Mine', id: 'mine' })).status).toBe(201);
    const portal = await call(portalCreateSite as Handler, '/api/sites/create', { method: 'POST', body: { name: 'Portal', id: 'portal-site' } });
    expect(portal.status).toBe(201);
    const listed = await call(apiGroups as Handler, '/api/v1/organization/access-groups', { token });
    expect(await listed.json()).toMatchObject({ managed_by: 'core', groups: [{ id: null, default: true, can_create_sites: true, can_move_sites: false }] });
    expect(await rootGuard(token, 'GET', '/api/v1/organization/members')).toBe(403);

    expect((await create(token, { name: 'No', id: 'refused' }, 'other')).status).toBe(403);
    const stranger = await createPersonalConnection('u3', 'app', 'api_token');
    expect((await create(stranger.token, { name: 'No', id: 'refused' })).status).toBe(403);
    expect((await call(apiGroups as Handler, '/api/v1/organization/access-groups', { token: stranger.token })).status).toBe(403);
    expect(await siteDoc('refused')).toBeNull();
    expect(await siteDoc('refused', 'other')).toBeNull();
  });
});
