// Choosing a new Site's access group and moving a Site to another one
// (lib/access-provider/site-groups.ts): built in (no provider, only the default
// group), with a provider deciding access (`enforce`) and with one bound only
// to link people (`link`); through the library, the REST API (and MCP, which
// calls it) and the portal's session routes.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { paths, type Site, type SiteMemberAuditEntry } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import {
  ACCESS_PROVIDER_API, ACCESS_PROVIDER_VERSION,
  type AccessGroup, type AccessOrganization, type AccessProviderDescription, type AccessProviderMethods, type AccessResult, type PersonAccess,
} from '../../lib/access-provider/contract';

const mocks = vi.hoisted(() => ({ session: vi.fn() }));
vi.mock('../../lib/auth', async (importOriginal) => ({ ...await importOriginal<typeof import('../../lib/auth')>(), getSession: mocks.session }));

import { getStore } from '../../lib/datastore';
import { withAccessRequest } from '../../lib/organization-access';
import { createApiKey, createPersonalConnection } from '../../lib/api-keys';
import { setAccessProviderRuntime } from '../../lib/access-provider';
import { _resetExternalAccessForTests } from '../../lib/access-provider/external';
import { authorizeSiteCreation, chooseSiteCreationGroup } from '../../lib/access-provider/site-creation';
import { canMoveSite, moveSiteAccessGroup, organizationAccessGroups, siteAccessGroupView } from '../../lib/access-provider/site-groups';
import { siteMemberSurface } from '../../lib/site-member-surface';
import { POST as apiCreateSite } from '../../pages/api/v1/sites/index';
import { GET as apiGroups } from '../../pages/api/v1/organization/access-groups';
import { GET as apiReadGroup, POST as apiMoveGroup } from '../../pages/api/v1/sites/[siteId]/access-group';
import { GET as readGroup, POST as moveGroup } from '../../pages/api/sites/[siteId]/access-group';
import { POST as createSite } from '../../pages/api/sites/create';

type Handler = (context: never) => Promise<Response> | Response;
const cookies = { get: () => undefined, set: vi.fn(), delete: vi.fn() };

const ALL = [
  'typeroll.site.read', 'typeroll.site.write', 'typeroll.site.design', 'typeroll.site.publish',
  'typeroll.site.dns', 'typeroll.site.forms', 'typeroll.site.admin', 'typeroll.site.create',
] as const;
const WRITE_CREATE = ['typeroll.site.read', 'typeroll.site.write', 'typeroll.site.create'] as const;
const group = (id: string, capabilities: readonly string[], extra: Partial<AccessGroup> = {}): AccessGroup =>
  ({ id, name: id === 'typeroll' ? 'Agency' : id, default: false, internal: true, capabilities: [...capabilities] as AccessGroup['capabilities'], ...extra });

/** u1's answer: an Organization role and groups in acme. */
let role: AccessOrganization['role'] = 'builder';
let groups: AccessGroup[] = [];
let failing = false;

const service: AccessProviderMethods = {
  describe: vi.fn(async (): Promise<AccessResult<AccessProviderDescription>> => ({ ok: true, value: { api: ACCESS_PROVIDER_API, version: ACCESS_PROVIDER_VERSION, name: 'Example Accounts', manage_url: null } })),
  signedIn: vi.fn(async () => ({ ok: true as const, value: { stored: true } })),
  access: vi.fn(async (): Promise<AccessResult<PersonAccess>> => failing
    ? { ok: false, error: { code: 'provider_unavailable', status: 503, message: 'down', retryable: true } }
    : { ok: true, value: { organizations: [{ id: 'acme', name: 'Acme', role, groups }] } }),
  members: vi.fn(async () => ({ ok: true as const, value: { members: [] } })),
  forget: vi.fn(async () => ({ ok: true as const, value: { forgotten: true } })),
};

function bind(as: AccessOrganization['role'], list: AccessGroup[]) {
  role = as;
  groups = list;
  _resetExternalAccessForTests();
  setAccessProviderRuntime(() => service);
}
function unbind() {
  _resetExternalAccessForTests();
  setAccessProviderRuntime(null);
}

/** The usual answer: admin and create in the default group and a client's group, create without admin in another, read in a fourth. */
const AGENCY = () => [
  group('typeroll', ALL, { default: true }),
  group('client-acme', ALL),
  group('client-other', WRITE_CREATE),
  group('partner', ['typeroll.site.read']),
];

async function call(handler: Handler, pathname: string, params: Record<string, string>, init: { method?: string; body?: unknown; token?: string } = {}): Promise<Response> {
  const headers: Record<string, string> = {};
  if (init.body !== undefined) headers['Content-Type'] = 'application/json';
  if (init.token) { headers.Authorization = `Bearer ${init.token}`; headers['Typeroll-Organization'] = 'acme'; }
  const request = new Request(`https://portal.test${pathname}`, {
    method: init.method ?? 'GET', headers, ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
  return withAccessRequest(request, async () => handler({ cookies, params, locals: { versionId: 'main' }, request, redirect: (to: string) => new Response(null, { status: 302, headers: { Location: to } }) } as never));
}
const outcome = async (response: Response) => {
  const body = await response.clone().json().catch(() => ({})) as { code?: string; details?: Record<string, unknown> };
  return { status: response.status, code: body.code, ...(body.details ? { details: body.details } : {}) };
};
const siteDoc = (id: string) => getStore().getDoc<Site>(paths.site('acme', id));
const moves = async (siteId: string) => (await getStore().listDocs<SiteMemberAuditEntry>(paths.siteMemberAudit('acme', siteId)))
  .filter(entry => entry.action === 'access_group_moved');
const person = { kind: 'person' as const, userId: 'u1', email: 'u1@example.test' };

beforeEach(async () => {
  vi.clearAllMocks();
  failing = false;
  makeTmpFixtures();
  await resetDatastore();
  const store = getStore();
  await store.setDoc(paths.org('acme'), { id: 'acme', name: 'Acme', slug: 'acme', plan: 'free' });
  await store.setDoc(`${paths.members('acme')}/u1`, { id: 'u1', email: 'u1@example.test', role: 'owner', firebase_uid: 'u1', joined_at: '2026-01-01T00:00:00Z' });
  await store.setDoc(paths.site('acme', 'main-site'), { name: 'Main site', slug: 'main-site' });
  await store.setDoc(paths.site('acme', 'client-site'), { name: 'Client site', slug: 'client-site', access_group: 'client-acme' });
  mocks.session.mockResolvedValue({ userId: 'u1', email: 'u1@example.test', orgId: 'acme' });
});
afterEach(() => {
  unbind();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('built in (no access provider)', () => {
  beforeEach(() => unbind());

  it('offers only the default group, and no other group at creation', async () => {
    expect(await organizationAccessGroups('u1', 'acme')).toEqual({
      managed_by: 'core', label: { singular: 'access group', plural: 'access groups' },
      groups: [{ id: null, name: 'Default', default: true, internal: true, can_create_sites: true, can_move_sites: true }],
    });
    const decided = await authorizeSiteCreation('u1', 'acme');
    expect(decided).toEqual({ ok: true, value: null });
    expect(await chooseSiteCreationGroup('u1', 'acme', undefined, null)).toEqual({ ok: true, value: null });
    expect(await chooseSiteCreationGroup('u1', 'acme', null, null)).toEqual({ ok: true, value: null });
    const refused = await chooseSiteCreationGroup('u1', 'acme', 'client-acme', null);
    expect(!refused.ok && await outcome(refused.response)).toMatchObject({ status: 404, code: 'access_group_unknown' });
    const invalid = await chooseSiteCreationGroup('u1', 'acme', '../x', null);
    expect(!invalid.ok && await outcome(invalid.response)).toMatchObject({ status: 400, code: 'invalid_access_group' });
    expect(service.access).not.toHaveBeenCalled();
  });

  it('moves a Site only back into the default group, and records it', async () => {
    await expect(moveSiteAccessGroup({ orgId: 'acme', siteId: 'main-site', target: 'client-acme', actor: person, via: 'portal' }))
      .rejects.toMatchObject({ status: 404, code: 'access_group_unknown' });
    expect(await moveSiteAccessGroup({ orgId: 'acme', siteId: 'main-site', target: null, actor: person, via: 'portal' })).toMatchObject({ moved: false });
    expect(await moves('main-site')).toEqual([]);

    // A group left from a provider that is no longer bound.
    const result = await moveSiteAccessGroup({ orgId: 'acme', siteId: 'client-site', target: null, actor: { kind: 'org_key', id: 'abc123abc123' }, via: 'api', reason: 'Provider removed' });
    expect(result).toMatchObject({ moved: true, from_group: 'client-acme', to_group: null, access_group: { id: null, default: true } });
    expect((await siteDoc('client-site'))?.access_group).toBeUndefined();
    expect((await siteDoc('client-site'))?.name).toBe('Client site');
    expect(await moves('client-site')).toEqual([expect.objectContaining({
      action: 'access_group_moved', from_group: 'client-acme', to_group: null, actor: { kind: 'org_key', id: 'abc123abc123' }, via: 'api', reason: 'Provider removed',
    })]);
  });

  it('shows the move in the view, and the session route moves with admin', async () => {
    const view = await siteAccessGroupView({ orgId: 'acme', site: { ...(await siteDoc('client-site'))!, id: 'client-site' }, userId: 'u1', siteAdmin: true });
    expect(view).toMatchObject({ managed_by: 'core', access_group: { id: 'client-acme' }, can_move: true, targets: [{ id: null }] });
    const moved = await call(moveGroup as Handler, '/api/sites/client-site/access-group', { siteId: 'client-site' }, { method: 'POST', body: { access_group: null } });
    expect(moved.status).toBe(200);
    const after = await (await call(readGroup as Handler, '/api/sites/client-site/access-group', { siteId: 'client-site' })).json();
    expect(after).toMatchObject({ managed_by: 'core', access_group: { id: null, default: true }, can_move: false, moves: [{ from_group: 'client-acme', to_group: null, via: 'portal' }] });
  });
});

describe('with a provider deciding access (enforce)', () => {
  it('lists the person\'s groups with what they may do, the default first', async () => {
    bind('builder', AGENCY());
    const listed = await organizationAccessGroups('u1', 'acme');
    expect(listed.managed_by).toBe('provider');
    expect(listed.groups.map(item => [item.id, item.default, item.can_create_sites, item.can_move_sites])).toEqual([
      ['typeroll', true, true, true],
      ['client-acme', false, true, true],
      ['client-other', false, true, false],
      ['partner', false, false, false],
    ]);
    // A key carries no person: the default group only.
    expect(await organizationAccessGroups(null, 'acme')).toEqual({ managed_by: 'provider', label: { singular: 'access group', plural: 'access groups' }, groups: [expect.objectContaining({ id: null, default: true, can_create_sites: true, can_move_sites: false })] });
  });

  it('creates in a chosen group only where the person may create Sites', async () => {
    bind('builder', AGENCY());
    const decided = await authorizeSiteCreation('u1', 'acme');
    expect(decided).toEqual({ ok: true, value: 'typeroll' });
    expect(await chooseSiteCreationGroup('u1', 'acme', undefined, 'typeroll')).toEqual({ ok: true, value: 'typeroll' });
    expect(await chooseSiteCreationGroup('u1', 'acme', 'client-other', 'typeroll')).toEqual({ ok: true, value: 'client-other' });
    expect(await chooseSiteCreationGroup('u1', 'acme', null, 'typeroll')).toEqual({ ok: true, value: 'typeroll' });
    const noCreate = await chooseSiteCreationGroup('u1', 'acme', 'partner', 'typeroll');
    expect(!noCreate.ok && await outcome(noCreate.response)).toMatchObject({ status: 403, code: 'site_create_not_allowed' });
    const unknown = await chooseSiteCreationGroup('u1', 'acme', 'someone-else', 'typeroll');
    expect(!unknown.ok && await outcome(unknown.response)).toMatchObject({ status: 404, code: 'access_group_unknown' });
    // An Organization API key: the default group, never a choice.
    expect(await chooseSiteCreationGroup(null, 'acme', null, null)).toEqual({ ok: true, value: null });
    const key = await chooseSiteCreationGroup(null, 'acme', 'client-acme', null);
    expect(!key.ok && await outcome(key.response)).toMatchObject({ status: 403, code: 'access_group_requires_person' });
  });

  it('refuses a choice in a group where the person is an external member', async () => {
    bind('builder', [group('typeroll', ALL, { default: true }), group('client-acme', ALL, { internal: false })]);
    const refused = await chooseSiteCreationGroup('u1', 'acme', 'client-acme', 'typeroll');
    expect(!refused.ok && await outcome(refused.response)).toMatchObject({ status: 403, code: 'site_create_not_allowed' });
  });

  it('creates a Site in the chosen group through the REST API and the portal', async () => {
    // Organization routes of a personal connection need an owner or administrator.
    bind('admin', AGENCY());
    const { token } = await createPersonalConnection('u1', 'agent');
    const created = await call(apiCreateSite as Handler, '/api/v1/sites', {}, { method: 'POST', token, body: { name: 'Acme client', id: 'acme-client', access_group: 'client-acme' } });
    expect(created.status).toBe(201);
    expect(((await created.json()) as { site: { access_group: string } }).site.access_group).toBe('client-acme');
    expect((await siteDoc('acme-client'))?.access_group).toBe('client-acme');

    const refused = await call(apiCreateSite as Handler, '/api/v1/sites', {}, { method: 'POST', token, body: { name: 'Partner', id: 'partner-site', access_group: 'partner' } });
    expect(await outcome(refused)).toMatchObject({ status: 403, code: 'site_create_not_allowed' });
    expect(await siteDoc('partner-site')).toBeNull();

    const portal = await call(createSite as Handler, '/api/sites/create', {}, { method: 'POST', body: { name: 'Other client', id: 'other-client', access_group: 'client-other' } });
    expect(portal.status).toBe(201);
    expect((await siteDoc('other-client'))?.access_group).toBe('client-other');

    const groupsResponse = await call(apiGroups as Handler, '/api/v1/organization/access-groups', {}, { token });
    expect(((await groupsResponse.json()) as { groups: Array<{ id: string }> }).groups.map(item => item.id)).toEqual(['typeroll', 'client-acme', 'client-other', 'partner']);
  });

  it('refuses an Organization API key that names a group', async () => {
    bind('admin', AGENCY());
    const { token } = await createApiKey({ orgId: 'acme', siteId: null, name: 'org', createdBy: 'u1@example.test', capabilities: [] });
    const refused = await call(apiCreateSite as Handler, '/api/v1/sites', {}, { method: 'POST', token, body: { name: 'Keyed', id: 'keyed', access_group: 'client-acme' } });
    expect(await outcome(refused)).toMatchObject({ status: 403, code: 'access_group_requires_person' });
    expect(await siteDoc('keyed')).toBeNull();
    const move = await call(apiMoveGroup as Handler, '/api/v1/sites/main-site/access-group', { siteId: 'main-site' }, { method: 'POST', token, body: { access_group: 'client-acme' } });
    expect(await outcome(move)).toMatchObject({ status: 403, code: 'access_group_requires_person' });
    expect((await siteDoc('main-site'))?.access_group).toBeUndefined();
  });

  it('moves a Site with admin in both groups, through the REST API, and records it', async () => {
    bind('builder', AGENCY());
    const { token } = await createPersonalConnection('u1', 'agent');
    const before = await (await call(apiReadGroup as Handler, '/api/v1/sites/main-site/access-group', { siteId: 'main-site' }, { token })).json() as { can_move: boolean; targets: Array<{ id: string }> };
    expect(before.can_move).toBe(true);
    expect(before.targets.map(item => item.id)).toEqual(['client-acme']);

    const moved = await call(apiMoveGroup as Handler, '/api/v1/sites/main-site/access-group', { siteId: 'main-site' }, { method: 'POST', token, body: { access_group: 'client-acme', reason: 'Client portal' } });
    expect(moved.status).toBe(200);
    expect(await moved.json()).toMatchObject({ moved: true, from_group: null, to_group: 'client-acme', access_group: { id: 'client-acme', name: 'client-acme', default: false } });
    expect((await siteDoc('main-site'))?.access_group).toBe('client-acme');
    expect(await moves('main-site')).toEqual([expect.objectContaining({
      from_group: null, to_group: 'client-acme', actor: { kind: 'org_member', id: 'u1', email: null }, via: 'api', reason: 'Client portal', target_user_id: null,
    })]);

    // Back to the default group: the field is cleared.
    const back = await call(apiMoveGroup as Handler, '/api/v1/sites/main-site/access-group', { siteId: 'main-site' }, { method: 'POST', token, body: { access_group: null } });
    expect(await back.json()).toMatchObject({ moved: true, from_group: 'client-acme', to_group: null, access_group: { id: null, name: 'Agency', default: true } });
    expect((await siteDoc('main-site'))?.access_group).toBeUndefined();
    // Moving into the group it is in changes nothing.
    const same = await call(apiMoveGroup as Handler, '/api/v1/sites/main-site/access-group', { siteId: 'main-site' }, { method: 'POST', token, body: { access_group: 'typeroll' } });
    expect(await same.json()).toMatchObject({ moved: false });
    expect(await moves('main-site')).toHaveLength(2);
  });

  it('refuses a move without admin in the new group or in the current one', async () => {
    bind('builder', AGENCY());
    await expect(moveSiteAccessGroup({ orgId: 'acme', siteId: 'main-site', target: 'client-other', actor: person, via: 'portal' }))
      .rejects.toMatchObject({ status: 403, code: 'access_group_move_not_allowed', details: { group: 'target', access_group: 'client-other' } });
    await expect(moveSiteAccessGroup({ orgId: 'acme', siteId: 'main-site', target: 'someone-else', actor: person, via: 'portal' }))
      .rejects.toMatchObject({ status: 404, code: 'access_group_unknown' });
    await getStore().setDoc(paths.site('acme', 'other-site'), { name: 'Other', slug: 'other-site', access_group: 'client-other' });
    await expect(moveSiteAccessGroup({ orgId: 'acme', siteId: 'other-site', target: 'typeroll', actor: person, via: 'portal' }))
      .rejects.toMatchObject({ status: 403, code: 'access_group_move_not_allowed', details: { group: 'current' } });
    await getStore().setDoc(paths.site('acme', 'hidden-site'), { name: 'Hidden', slug: 'hidden-site', access_group: 'not-mine' });
    await expect(moveSiteAccessGroup({ orgId: 'acme', siteId: 'hidden-site', target: 'typeroll', actor: person, via: 'portal' }))
      .rejects.toMatchObject({ status: 403, code: 'access_group_move_not_allowed', details: { group: 'current' } });
    expect((await siteDoc('main-site'))?.access_group).toBeUndefined();
    expect((await siteDoc('other-site'))?.access_group).toBe('client-other');
    expect(await moves('main-site')).toEqual([]);
  });

  it('lets the Organization\'s owner or administrator move between groups they belong to', async () => {
    bind('admin', [group('typeroll', ['typeroll.site.read'], { default: true }), group('client-acme', ['typeroll.site.read'])]);
    expect(await moveSiteAccessGroup({ orgId: 'acme', siteId: 'main-site', target: 'client-acme', actor: person, via: 'portal' })).toMatchObject({ moved: true });
  });

  it('asks the provider again at the time of the move instead of using a cached answer', async () => {
    bind('builder', AGENCY());
    // Cached: admin in client-acme.
    expect((await organizationAccessGroups('u1', 'acme')).groups.find(item => item.id === 'client-acme')?.can_move_sites).toBe(true);
    const calls = vi.mocked(service.access).mock.calls.length;
    groups = [group('typeroll', ALL, { default: true }), group('client-acme', WRITE_CREATE)];
    await expect(moveSiteAccessGroup({ orgId: 'acme', siteId: 'main-site', target: 'client-acme', actor: person, via: 'portal' }))
      .rejects.toMatchObject({ code: 'access_group_move_not_allowed', details: { group: 'target' } });
    expect(vi.mocked(service.access).mock.calls.length).toBe(calls + 1);
    // The fresh answer is kept for the next question.
    expect((await organizationAccessGroups('u1', 'acme')).groups.find(item => item.id === 'client-acme')?.can_move_sites).toBe(false);
  });

  it('fails closed when the provider cannot answer', async () => {
    bind('builder', AGENCY());
    await organizationAccessGroups('u1', 'acme');
    failing = true;
    await expect(moveSiteAccessGroup({ orgId: 'acme', siteId: 'main-site', target: 'client-acme', actor: person, via: 'portal' }))
      .rejects.toMatchObject({ code: 'access_provider_unavailable', status: 503 });
    expect((await siteDoc('main-site'))?.access_group).toBeUndefined();
    expect(await moves('main-site')).toEqual([]);
  });

  it('refuses a move when the Site moved meanwhile', async () => {
    bind('builder', AGENCY());
    const store = getStore();
    vi.spyOn(store, 'compareAndReplaceDoc').mockImplementationOnce(async () => {
      await store.setDoc(paths.site('acme', 'main-site'), { name: 'Main site', slug: 'main-site', access_group: 'partner' });
      return false;
    });
    await expect(moveSiteAccessGroup({ orgId: 'acme', siteId: 'main-site', target: 'client-acme', actor: person, via: 'portal' }))
      .rejects.toMatchObject({ status: 409, code: 'access_group_changed' });
    expect((await siteDoc('main-site'))?.access_group).toBe('partner');
  });

  it('moves through the portal with admin on the Site, and refuses an editor', async () => {
    bind('builder', AGENCY());
    const moved = await call(moveGroup as Handler, '/api/sites/main-site/access-group', { siteId: 'main-site' }, { method: 'POST', body: { access_group: 'client-acme' } });
    expect(await moved.json()).toMatchObject({ moved: true, to_group: 'client-acme' });
    expect(await moves('main-site')).toEqual([expect.objectContaining({ via: 'portal', actor: { kind: 'org_member', id: 'u1', email: 'u1@example.test' } })]);

    bind('editor', [group('typeroll', WRITE_CREATE, { default: true }), group('client-acme', ALL)]);
    await getStore().setDoc(paths.site('acme', 'plain-site'), { name: 'Plain', slug: 'plain-site' });
    const refused = await call(moveGroup as Handler, '/api/sites/plain-site/access-group', { siteId: 'plain-site' }, { method: 'POST', body: { access_group: 'client-acme' } });
    expect(refused.status).toBe(403);
    expect((await siteDoc('plain-site'))?.access_group).toBeUndefined();
  });

  it('keeps the access group away from site members', () => {
    expect(siteMemberSurface('/api/v1/sites/main-site/access-group', ['publish', 'dns', 'forms']).allowed).toBe(false);
    expect(siteMemberSurface('/api/sites/main-site/access-group', ['publish', 'dns', 'forms']).allowed).toBe(false);
  });
});

describe('with a provider bound only to link people (link)', () => {
  beforeEach(() => { vi.stubEnv('ACCESS_PROVIDER_MODE', 'link'); });

  it('asks the provider only when a group is chosen or a Site moves', async () => {
    bind('builder', AGENCY());
    expect(await authorizeSiteCreation('u1', 'acme')).toEqual({ ok: true, value: null });
    expect(await chooseSiteCreationGroup('u1', 'acme', undefined, null)).toEqual({ ok: true, value: null });
    expect(await chooseSiteCreationGroup('u1', 'acme', null, null)).toEqual({ ok: true, value: null });
    expect(service.access).not.toHaveBeenCalled();

    expect(await chooseSiteCreationGroup('u1', 'acme', 'client-acme', null)).toEqual({ ok: true, value: 'client-acme' });
    const refused = await chooseSiteCreationGroup('u1', 'acme', 'partner', null);
    expect(!refused.ok && await outcome(refused.response)).toMatchObject({ status: 403, code: 'site_create_not_allowed' });
    expect(service.access).toHaveBeenCalled();

    // Core still decides access to the Site (u1 is its owner); the groups come from the provider.
    const moved = await call(moveGroup as Handler, '/api/sites/main-site/access-group', { siteId: 'main-site' }, { method: 'POST', body: { access_group: 'client-acme' } });
    expect(await moved.json()).toMatchObject({ moved: true, from_group: null, to_group: 'client-acme' });
    await expect(moveSiteAccessGroup({ orgId: 'acme', siteId: 'main-site', target: 'client-other', actor: person, via: 'portal' }))
      .rejects.toMatchObject({ code: 'access_group_move_not_allowed', details: { group: 'target' } });
  });
});

describe('canMoveSite', () => {
  it('answers what the setting offers: rights in the Site’s group and in another one', async () => {
    const may = async (siteId: string, siteAdmin = true) => {
      const site = { ...(await siteDoc(siteId))!, id: siteId };
      const answer = await canMoveSite({ orgId: 'acme', site, userId: 'u1', siteAdmin });
      expect((await siteAccessGroupView({ orgId: 'acme', site, userId: 'u1', siteAdmin })).can_move).toBe(answer);
      return answer;
    };
    bind('builder', AGENCY());
    expect(await may('client-site')).toBe(true);
    expect(await may('client-site', false)).toBe(false);
    // Admin in one group only: nowhere to move it.
    bind('builder', [group('typeroll', ALL, { default: true }), group('client-other', WRITE_CREATE)]);
    expect(await may('main-site')).toBe(false);
    // An owner with the default group alone.
    bind('owner', [group('typeroll', ALL, { default: true })]);
    expect(await may('main-site')).toBe(false);
    bind('editor', [group('typeroll', WRITE_CREATE, { default: true }), group('client-acme', WRITE_CREATE)]);
    expect(await may('client-site')).toBe(false);
  });
});
