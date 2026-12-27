// The identity and access interface (lib/access-provider): the capability
// mapping, an external provider bound as ACCESS_PROVIDER (fail closed, short
// cache), Core's own people management switched off, and the built-in
// decisions when nothing is bound.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { paths, type Site } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import {
  ACCESS_PROVIDER_API, ACCESS_PROVIDER_VERSION,
  type AccessGroup, type AccessMember, type AccessOrganization, type AccessProviderMethods, type AccessResult, type PersonAccess,
} from '../../lib/access-provider/contract';
import { externalSiteGrant, internalSiteGrant, knownCapabilities, permissionFromCapabilities } from '../../lib/access-provider/capabilities';
import type { Session } from '../../lib/auth';

const ALL = [
  'typeroll.site.read', 'typeroll.site.write', 'typeroll.site.design', 'typeroll.site.publish',
  'typeroll.site.dns', 'typeroll.site.forms', 'typeroll.site.admin', 'typeroll.site.create',
] as const;

const group = (id: string, capabilities: readonly string[], extra: Partial<AccessGroup> = {}): AccessGroup =>
  ({ id, name: id, default: false, internal: true, capabilities: [...capabilities] as AccessGroup['capabilities'], ...extra });

function fakeProvider(answer: (userId: string) => AccessResult<PersonAccess> | Promise<AccessResult<PersonAccess>>,
  people: (query: { organization_id: string; group_id?: string }) => AccessResult<{ members: AccessMember[] }> = () => ({ ok: true, value: { members: [] } })) {
  const calls: string[] = [];
  const service: AccessProviderMethods = {
    describe: async () => ({ ok: true, value: { api: ACCESS_PROVIDER_API, version: ACCESS_PROVIDER_VERSION, name: 'Example Accounts', manage_url: 'https://accounts.example.test/people' } }),
    signedIn: vi.fn(async () => ({ ok: true as const, value: { stored: true } })),
    access: vi.fn(async ({ user_id }) => { calls.push(user_id); return answer(user_id); }),
    members: vi.fn(async query => people(query)),
    forget: vi.fn(async () => ({ ok: true as const, value: { forgotten: true } })),
  };
  return { service, calls };
}

const organizations = (...list: AccessOrganization[]): AccessResult<PersonAccess> => ({ ok: true, value: { organizations: list } });

async function bind(service: AccessProviderMethods | null) {
  const { setAccessProviderRuntime } = await import('../../lib/access-provider');
  const { _resetExternalAccessForTests } = await import('../../lib/access-provider/external');
  _resetExternalAccessForTests();
  setAccessProviderRuntime(service ? () => service : null);
}

async function seed() {
  const { getStore } = await import('../../lib/datastore');
  const store = getStore();
  for (const id of ['acme', 'globex']) {
    await store.setDoc(paths.org(id), { id, name: id.toUpperCase(), slug: id, plan: 'free' });
  }
  // Core's own member record says owner: with a provider it must decide nothing.
  await store.setDoc(`${paths.members('acme')}/u1`, { id: 'u1', email: 'u1@example.test', role: 'owner', firebase_uid: 'u1', joined_at: '2026-01-01T00:00:00Z' });
  await store.setDoc(paths.site('acme', 'main-site'), { name: 'Main site', slug: 'main-site' });
  await store.setDoc(paths.site('acme', 'client-site'), { name: 'Client site', slug: 'client-site', access_group: 'client' });
  await store.setDoc(paths.site('globex', 'shop'), { name: 'Shop', slug: 'shop' });
}

const session = (userId: string, orgId: string | undefined): Session => ({ userId, email: `${userId}@example.test`, orgId });

beforeEach(async () => {
  makeTmpFixtures();
  await resetDatastore();
  await seed();
});
afterEach(async () => {
  await bind(null);
  vi.useRealTimers();
});

describe('capability mapping', () => {
  it('ignores unknown capabilities and keeps canonical order', () => {
    expect(knownCapabilities(['typeroll.site.write', 'typeroll.site.read', 'other.thing', 42])).toEqual(['typeroll.site.read', 'typeroll.site.write']);
    expect(knownCapabilities('typeroll.site.read')).toEqual([]);
  });

  it('takes the highest permission the capabilities grant', () => {
    expect(permissionFromCapabilities([])).toBeNull();
    expect(permissionFromCapabilities(['typeroll.site.publish'])).toBeNull();
    expect(permissionFromCapabilities(['typeroll.site.read'])).toBe('read');
    expect(permissionFromCapabilities(['typeroll.site.write'])).toBe('write');
    expect(permissionFromCapabilities(['typeroll.site.read', 'typeroll.site.admin'])).toBe('admin');
  });

  it('gives an internal member exactly the site capabilities granted, design with write', () => {
    expect(internalSiteGrant(['typeroll.site.read', 'typeroll.site.write', 'typeroll.site.forms'])).toEqual({ permission: 'write', design: false, capabilities: ['forms'] });
    expect(internalSiteGrant(['typeroll.site.write', 'typeroll.site.design'])).toEqual({ permission: 'write', design: true, capabilities: [] });
    expect(internalSiteGrant(['typeroll.site.read', 'typeroll.site.design'])).toEqual({ permission: 'read', design: false, capabilities: [] });
    expect(internalSiteGrant(['typeroll.site.admin'])).toEqual({ permission: 'admin', design: true, capabilities: [] });
    expect(internalSiteGrant([...ALL])).toEqual({ permission: 'admin', design: true, capabilities: ['publish', 'dns', 'forms'] });
    expect(internalSiteGrant(['typeroll.site.create'])).toBeNull();
  });

  it('gives an external member a site role, never admin', () => {
    expect(externalSiteGrant(['typeroll.site.read'])).toEqual({ role: 'viewer', permission: 'read', design: false, capabilities: [] });
    expect(externalSiteGrant(['typeroll.site.read', 'typeroll.site.write', 'typeroll.site.publish'])).toEqual({ role: 'editor', permission: 'write', design: false, capabilities: ['publish'] });
    expect(externalSiteGrant(['typeroll.site.write', 'typeroll.site.design'])).toMatchObject({ role: 'builder', permission: 'write', design: true });
    expect(externalSiteGrant(['typeroll.site.admin'])).toMatchObject({ role: 'editor', permission: 'write' });
  });
});

describe('built-in access (nothing bound)', () => {
  it('decides from Core\'s own members, as before', async () => {
    await bind(null);
    const { accessDecisions } = await import('../../lib/access-provider');
    const { resolveSiteContext } = await import('../../lib/access');
    expect(accessDecisions()).toMatchObject({ kind: 'built-in', managesMembership: true });
    const ctx = await resolveSiteContext(session('u1', 'acme'), 'client-site', undefined);
    expect(ctx).toMatchObject({ access: 'organization', permission: 'admin', is_owner: true, design: true });
    expect(ctx?.granted_capabilities).toBeUndefined();
    expect(await accessDecisions().siteCreation('u1', 'acme')).toEqual({ allowed: true, group: null });
  });
});

describe('a provider bound only to link people (ACCESS_PROVIDER_MODE=link)', () => {
  afterEach(() => { vi.unstubAllEnvs(); });

  it('reads the mode: enforce by default, link or enforce in any case, anything else throws', async () => {
    const { accessProviderMode } = await import('../../lib/access-provider');
    expect(accessProviderMode({})).toBe('enforce');
    expect(accessProviderMode({ ACCESS_PROVIDER_MODE: '' })).toBe('enforce');
    expect(accessProviderMode({ ACCESS_PROVIDER_MODE: ' Link ' })).toBe('link');
    expect(accessProviderMode({ ACCESS_PROVIDER_MODE: 'enforce' })).toBe('enforce');
    for (const value of ['enforced', 'off', 'on', 'link,enforce']) {
      expect(() => accessProviderMode({ ACCESS_PROVIDER_MODE: value }), value).toThrow(/ACCESS_PROVIDER_MODE/);
    }
  });

  it('keeps every decision, the management screens and the description built in, and never asks for access', async () => {
    vi.stubEnv('ACCESS_PROVIDER_MODE', 'link');
    const { service, calls } = fakeProvider(() => organizations({ id: 'globex', name: 'Globex', role: 'owner', groups: [] }));
    await bind(service);
    const index = await import('../../lib/access-provider');
    const { resolveSiteContext } = await import('../../lib/access');
    const { membershipManagedResponse } = await import('../../lib/access-provider/managed');
    expect(index.accessDecisions()).toMatchObject({ kind: 'built-in', managesMembership: true });
    expect(index.externalAccessActive()).toBe(false);
    expect(index.boundAccessProvider()).toBeNull();
    expect(index.linkedAccessProvider()).toBe(service);
    // Core's own owner record decides; the provider's answer (owner of globex) is not asked.
    expect(await resolveSiteContext(session('u1', 'acme'), 'client-site', undefined)).toMatchObject({ access: 'organization', permission: 'admin', is_owner: true });
    expect(await index.accessDecisions().organizationRole('u1', 'acme')).toBe('owner');
    expect(await index.accessDecisions().organizationRole('u1', 'globex')).toBeNull();
    expect(await index.accessDecisions().siteCreation('u1', 'acme')).toEqual({ allowed: true, group: null });
    expect(await index.apiKeyCapabilities('u1', 'acme', null)).toBeNull();
    expect(await index.accessProviderDescription()).toBeNull();
    expect(await membershipManagedResponse(new URL('https://portal.example.test/api/orgs/create'))).toBeNull();
    expect(await membershipManagedResponse(new URL('https://portal.example.test/app/settings/members'))).toBeNull();
    expect(calls).toEqual([]);
  });

  it('still asks the provider to forget a person before Core removes the link', async () => {
    vi.stubEnv('ACCESS_PROVIDER_MODE', 'link');
    const { service } = fakeProvider(() => organizations());
    await bind(service);
    const { forgetProviderPerson } = await import('../../lib/access-provider/sign-in');
    await forgetProviderPerson('accounts', { providerId: 'accounts', userId: 'u1' });
    expect(service.forget).toHaveBeenCalledWith({ user_id: 'u1' });
    vi.mocked(service.forget).mockResolvedValueOnce({ ok: false, error: { code: 'provider_unavailable', status: 503, message: 'down' } });
    await expect(forgetProviderPerson('accounts', { id: 'u1' })).rejects.toMatchObject({ body: { code: 'access_provider_unavailable' } });
  });

  it('fails every path on a misspelt mode instead of guessing', async () => {
    vi.stubEnv('ACCESS_PROVIDER_MODE', 'enforced');
    const { service } = fakeProvider(() => organizations());
    await bind(service);
    const index = await import('../../lib/access-provider');
    expect(() => index.accessDecisions()).toThrow(/ACCESS_PROVIDER_MODE/);
    expect(() => index.linkedAccessProvider()).toThrow(/ACCESS_PROVIDER_MODE/);
    // Nothing bound: the mode is not read.
    await bind(null);
    expect(index.accessDecisions().kind).toBe('built-in');
  });
});

describe('external access provider', () => {
  const acme = (groups: AccessGroup[], role: AccessOrganization['role'] = 'editor'): AccessOrganization => ({ id: 'acme', name: 'Acme', role, groups });

  it('decides a Site from the capabilities of its group, not from Core\'s member record', async () => {
    const { service } = fakeProvider(() => organizations(acme([
      group('default', ['typeroll.site.read', 'typeroll.site.write', 'typeroll.site.forms'], { default: true }),
      group('client', ['typeroll.site.read']),
    ])));
    await bind(service);
    const { resolveSiteContext } = await import('../../lib/access');
    const main = await resolveSiteContext(session('u1', 'acme'), 'main-site', undefined);
    expect(main).toMatchObject({ access: 'organization', permission: 'write', role: 'editor', design: false, granted_capabilities: ['forms'], is_owner: true });
    const client = await resolveSiteContext(session('u1', 'acme'), 'client-site', undefined);
    expect(client).toMatchObject({ permission: 'read', granted_capabilities: [] });
  });

  it('grants site capabilities exactly as given, also to an admin', async () => {
    const { service } = fakeProvider(() => organizations(acme([group('default', ['typeroll.site.admin'], { default: true })], 'admin')));
    await bind(service);
    const { resolveSiteContext } = await import('../../lib/access');
    const { siteCapabilities } = await import('../../lib/site-authority');
    const ctx = (await resolveSiteContext(session('u1', 'acme'), 'main-site', undefined))!;
    expect(ctx.permission).toBe('admin');
    expect(siteCapabilities({ permission: ctx.permission, granted_capabilities: ctx.granted_capabilities } as never).size).toBe(0);
  });

  it('hides Sites whose group the person is not in', async () => {
    const { service } = fakeProvider(() => organizations(acme([group('default', ['typeroll.site.read'], { default: true })])));
    await bind(service);
    const { resolveSiteContext } = await import('../../lib/access');
    const { accessDecisions } = await import('../../lib/access-provider');
    expect(await resolveSiteContext(session('u1', 'acme'), 'client-site', undefined)).toBeNull();
    const sites = [{ id: 'main-site', name: 'Main site' }, { id: 'client-site', name: 'Client site', access_group: 'client' }] as Array<Site & { id: string }>;
    expect((await accessDecisions().visibleOrganizationSites('u1', 'acme', sites)).map(site => site.id)).toEqual(['main-site']);
  });

  it('lists only Organizations that exist here and where the person has a role', async () => {
    const { service } = fakeProvider(() => organizations(
      acme([group('default', ['typeroll.site.read'], { default: true })], 'owner'),
      { id: 'globex', name: 'Globex', role: null, groups: [group('typeroll', ['typeroll.site.read'], { internal: false, default: true })] },
      { id: 'elsewhere', name: 'Never used Typeroll', role: 'owner', groups: [] },
      { id: '../bad', name: 'Bad', role: 'owner', groups: [] },
    ));
    await bind(service);
    const { accessDecisions } = await import('../../lib/access-provider');
    expect(await accessDecisions().organizations({ userId: 'u1' })).toEqual([{ id: 'acme', name: 'Acme', role: 'owner' }]);
    expect(await accessDecisions().organizationAccess('acme', 'u1')).toEqual({ permission: 'admin', role: 'owner' });
    expect(await accessDecisions().organizationAccess('globex', 'u1')).toEqual({ permission: 'read' });
  });

  it('treats an external member like a site member and strips admin and create', async () => {
    const { service } = fakeProvider(() => organizations({
      id: 'globex', name: 'Globex', role: null,
      groups: [group('typeroll', [...ALL], { internal: false, default: true })],
    }));
    await bind(service);
    const { resolveSiteContext } = await import('../../lib/access');
    const { accessDecisions } = await import('../../lib/access-provider');
    const ctx = await resolveSiteContext(session('u2', undefined), 'shop', undefined);
    expect(ctx).toMatchObject({ access: 'site_member', permission: 'write', design: true, is_owner: false, owner_org_id: 'globex' });
    expect(ctx?.site_member).toEqual({ role: 'builder', capabilities: ['publish', 'dns', 'forms'] });
    expect((await accessDecisions().memberSites('u2')).map(membership => [membership.ownerOrgId, membership.siteId])).toEqual([['globex', 'shop']]);
    expect(await accessDecisions().siteCreation('u2', 'globex')).toMatchObject({ allowed: false, code: 'site_create_not_allowed' });
  });

  it('allows Site creation in a group that grants create, the default first', async () => {
    const { service } = fakeProvider(() => organizations(acme([
      group('other', ['typeroll.site.read', 'typeroll.site.create']),
      group('default', ['typeroll.site.read', 'typeroll.site.create'], { default: true }),
    ])));
    await bind(service);
    const { accessDecisions } = await import('../../lib/access-provider');
    const { authorizeSiteCreation } = await import('../../lib/access-provider/site-creation');
    expect(await accessDecisions().siteCreation('u1', 'acme')).toEqual({ allowed: true, group: 'default' });
    expect(await authorizeSiteCreation('u1', 'acme')).toEqual({ ok: true, value: 'default' });
    // An Organization API key: the default group.
    expect(await accessDecisions().siteCreation(null, 'acme')).toEqual({ allowed: true, group: null });
  });

  it('refuses Site creation without create', async () => {
    const { service } = fakeProvider(() => organizations(acme([group('default', ['typeroll.site.admin'], { default: true })], 'owner')));
    await bind(service);
    const { authorizeSiteCreation } = await import('../../lib/access-provider/site-creation');
    const refused = await authorizeSiteCreation('u1', 'acme');
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.response.status).toBe(403);
  });

  it('records the group on a new Site and refuses a creation nobody authorized', async () => {
    const { service } = fakeProvider(() => organizations(acme([group('default', [...ALL], { default: true })], 'owner')));
    await bind(service);
    const { reserveSite } = await import('../../lib/site-create');
    await expect(reserveSite('acme', 'Unchecked')).rejects.toThrow(/not authorized/);
    const { site } = await reserveSite('acme', 'Checked', { accessGroup: 'client' });
    expect(site.access_group).toBe('client');
    const { site: plain } = await reserveSite('acme', 'Default', { accessGroup: null });
    expect(plain.access_group).toBeUndefined();
  });

  it('fails closed when the provider cannot answer, never falling back to Core\'s members', async () => {
    const { service } = fakeProvider(() => { throw new Error('connection reset'); });
    await bind(service);
    const { resolveSiteContext } = await import('../../lib/access');
    const { AccessProviderFailure } = await import('../../lib/access-provider');
    const error = await resolveSiteContext(session('u1', 'acme'), 'main-site', undefined).catch(failure => failure);
    expect(error).toBeInstanceOf(AccessProviderFailure);
    expect(error).toMatchObject({ code: 'access_provider_unavailable', status: 503 });
  });

  it('asks the person to sign in again when the provider has no usable sign-in', async () => {
    const { service } = fakeProvider(() => ({ ok: false, error: { code: 'sign_in_required', status: 401, message: 'no tokens' } }));
    await bind(service);
    const { accessDecisions } = await import('../../lib/access-provider');
    await expect(accessDecisions().organizations({ userId: 'u1' })).rejects.toMatchObject({ code: 'access_sign_in_required', status: 401 });
  });

  it('treats a malformed answer as a failure', async () => {
    const { service } = fakeProvider(() => ({ ok: true, value: { organizations: 'all' } } as never));
    await bind(service);
    const { accessDecisions } = await import('../../lib/access-provider');
    await expect(accessDecisions().organizations({ userId: 'u1' })).rejects.toMatchObject({ code: 'access_provider_unavailable' });
  });

  it('reuses an answer for 30 seconds and never caches a failure', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-14T10:00:00Z'));
    let fail = true;
    const { service, calls } = fakeProvider(() => {
      if (fail) return { ok: false, error: { code: 'provider_unavailable', status: 503, message: 'down', retryable: true } };
      return organizations(acme([group('default', ['typeroll.site.read'], { default: true })]));
    });
    await bind(service);
    const { accessDecisions } = await import('../../lib/access-provider');
    await expect(accessDecisions().organizations({ userId: 'u1' })).rejects.toMatchObject({ code: 'access_provider_unavailable' });
    fail = false;
    await Promise.all([accessDecisions().organizations({ userId: 'u1' }), accessDecisions().organizationRole('u1', 'acme')]);
    await accessDecisions().organizations({ userId: 'u1' });
    expect(calls).toEqual(['u1', 'u1']);
    vi.setSystemTime(new Date('2026-12-14T10:00:31Z'));
    await accessDecisions().organizations({ userId: 'u1' });
    expect(calls).toEqual(['u1', 'u1', 'u1']);
  });

  it('refuses a personal connection for someone the provider gives nothing', async () => {
    const { service } = fakeProvider(userId => userId === 'u1'
      ? organizations(acme([group('default', ['typeroll.site.read'], { default: true })]))
      : organizations());
    await bind(service);
    const { mayCreatePersonalConnection } = await import('../../lib/personal-site-access');
    expect(await mayCreatePersonalConnection('u1')).toBe(true);
    expect(await mayCreatePersonalConnection('nobody')).toBe(false);
  });
});

describe('Core\'s own people management with a provider', () => {
  async function withProvider() {
    const { service } = fakeProvider(() => organizations());
    await bind(service);
  }

  it('answers its API routes with where people are managed, and leaves its pages to say so themselves', async () => {
    await withProvider();
    const { membershipManagedResponse } = await import('../../lib/access-provider/managed');
    for (const path of [
      '/api/orgs/create', '/api/orgs/invite', '/api/orgs/acme/members', '/api/orgs/acme/site-members/x',
      '/api/site-invites/accept', '/api/sites/main-site/members', '/api/sites/main-site/shares/1',
      '/api/v1/organization/invites', '/api/v1/organization/members/u1', '/api/v1/sites/main-site/shares',
      '/api/v1/account/organizations', '/api/v1/account/organization-invitations', '/api/v1/account/site-invitations',
    ]) {
      const response = await membershipManagedResponse(new URL(`https://portal.example.test${path}`));
      expect(response?.status, path).toBe(409);
      expect(await response!.json(), path).toEqual({
        error: 'Members, invitations and roles are managed in Example Accounts.',
        code: 'access_managed_externally', manage_url: 'https://accounts.example.test/people',
      });
    }
    for (const path of [
      '/api/sites/main-site/pages', '/api/v1/sites', '/api/v1/account', '/api/v1/account/devices', '/api/v1/account/sessions/x', '/app/settings', '/app/sites/main-site',
      '/onboarding', '/join/organization', '/join/site', '/app/settings/members', '/app/settings/people', '/app/sites/main-site/settings/people',
    ]) {
      expect(await membershipManagedResponse(new URL(`https://portal.example.test${path}`)), path).toBeNull();
    }
  });

  it('is untouched without a provider', async () => {
    await bind(null);
    const { membershipManagedResponse } = await import('../../lib/access-provider/managed');
    expect(await membershipManagedResponse(new URL('https://portal.example.test/api/orgs/acme/members'))).toBeNull();
  });

  it('refuses the writes themselves, whoever calls them', async () => {
    await withProvider();
    const { createInvite } = await import('../../lib/invite');
    const { removeMember } = await import('../../lib/members');
    await expect(createInvite({ orgId: 'acme', ttlDays: 7, createdBy: { id: 'u1' } })).rejects.toMatchObject({ code: 'access_managed_externally', status: 409 });
    await expect(removeMember('acme', { id: 'u1' } as never, 'u1')).rejects.toMatchObject({ code: 'access_managed_externally' });
  });
});

describe('people for display and email', () => {
  const member = (user_id: string | null, role: AccessMember['role'], extra: Partial<AccessMember> = {}): AccessMember =>
    ({ user_id, subject: `sub-${user_id}`, name: null, role, ...extra });
  async function accounts() {
    const { getStore } = await import('../../lib/datastore');
    const store = getStore();
    await store.setDoc('auth_user/p-owner', { email: 'owner@example.test', name: 'Olive Owner', emailVerified: true });
    await store.setDoc('auth_user/p-admin', { email: 'admin@example.test', name: 'Ada Admin', emailVerified: false });
    await store.setDoc('auth_user/p-gone', { email: 'gone@example.test', emailVerified: true, disabled: true });
    await store.setDoc('auth_user/p-client', { email: 'client@example.test', emailVerified: true });
    await store.setDoc('auth_user/p-editor', { email: 'editor@example.test', emailVerified: true });
  }

  it('lists the provider\'s people with Core\'s own account emails, and leaves out who is not here', async () => {
    await accounts();
    const { service } = fakeProvider(() => organizations(), ({ group_id }) => ({ ok: true, value: { members: group_id ? [
      member('p-client', null, { group: { internal: false, capabilities: ['typeroll.site.read', 'typeroll.site.dns', 'typeroll.site.admin', 'typeroll.site.create'] } }),
      member('p-editor', 'editor', { group: { internal: true, capabilities: ['typeroll.site.read', 'typeroll.site.create'] } }),
    ] : [
      member('p-owner', 'owner', { email: 'spoofed@example.test' } as never),
      member('p-admin', 'admin', { name: 'Shown Name' }),
      member('p-gone', 'admin'),
      member('p-missing', 'owner'),
      member(null, 'owner'),
      member('p-client', null),
    ] } }));
    await bind(service);
    const { accessDecisions } = await import('../../lib/access-provider');
    expect(await accessDecisions().organizationPeople('acme', { actingUserId: 'p-owner' })).toEqual([
      { user_id: 'p-owner', email: 'owner@example.test', display_name: 'Olive Owner', role: 'owner', joined_at: null },
      // An unconfirmed address is never mailed.
      { user_id: 'p-admin', email: null, display_name: 'Shown Name', role: 'admin', joined_at: null },
    ]);
    expect(service.members).toHaveBeenCalledWith({ organization_id: 'acme', acting_user_id: 'p-owner' });
    expect(await accessDecisions().organizationPeople('acme', { group: 'client' })).toEqual([
      // An external member never holds `admin` or `create`, here as for access.
      { user_id: 'p-client', email: 'client@example.test', display_name: null, role: null, joined_at: null, group: { internal: false, capabilities: ['typeroll.site.read', 'typeroll.site.dns'] } },
      { user_id: 'p-editor', email: 'editor@example.test', display_name: null, role: 'editor', joined_at: null, group: { internal: true, capabilities: ['typeroll.site.read', 'typeroll.site.create'] } },
    ]);
  });

  it('fails closed and never falls back to Core\'s member records', async () => {
    const { service } = fakeProvider(() => organizations(), () => ({ ok: false, error: { code: 'provider_unavailable', status: 503, message: 'down' } }));
    await bind(service);
    const { accessDecisions, AccessProviderFailure } = await import('../../lib/access-provider');
    await expect(accessDecisions().organizationPeople('acme')).rejects.toBeInstanceOf(AccessProviderFailure);
  });

  it('routes notices, transfer mail, the DNS list, the email API owner and key attribution through the provider', async () => {
    await accounts();
    const { service } = fakeProvider(() => organizations(), ({ group_id }) => ({ ok: true, value: { members: group_id === undefined
      ? [member('p-owner', 'owner'), member('p-editor', 'editor')]
      : [member('p-client', null, { group: { internal: false, capabilities: ['typeroll.site.read', 'typeroll.site.dns'] } }),
        member('p-owner', 'owner', { group: { internal: true, capabilities: ['typeroll.site.admin', 'typeroll.site.dns'] } }),
        member('p-editor', 'editor', { group: { internal: true, capabilities: ['typeroll.site.read'] } })] } }));
    await bind(service);
    const { listSiteDnsAccess } = await import('../../lib/publishing/site-dns/service');
    // Core's own member u1 (an owner record) is not listed: the provider decides, from who holds dns in the group.
    expect(await listSiteDnsAccess({ orgId: 'acme', siteId: 'client-site' })).toEqual([
      { user_id: 'p-client', email: 'client@example.test', display_name: null, level: 'edit', source: 'site_member', role: 'external', since: null },
      { user_id: 'p-owner', email: 'owner@example.test', display_name: 'Olive Owner', level: 'manage', source: 'organization_role', role: 'owner', since: null },
    ]);
    expect(service.members).toHaveBeenCalledWith({ organization_id: 'acme', group_id: 'client' });
    const { apiKeyCreatedOutsideOwner } = await import('../../lib/api-keys');
    const { getStore } = await import('../../lib/datastore');
    await getStore().setDoc(paths.apiKey('acme', 'main-site', 'k1'), { created_by: 'owner@example.test', key_hash: 'x', prefix: 'k1' });
    await getStore().setDoc(paths.apiKey('acme', 'main-site', 'k2'), { created_by: 'u1@example.test', key_hash: 'y', prefix: 'k2' });
    expect(await apiKeyCreatedOutsideOwner('acme', 'main-site', 'k1')).toBe(false);
    expect(await apiKeyCreatedOutsideOwner('acme', 'main-site', 'k2')).toBe(true);
  });
});

describe('forgetting a person', () => {
  it('asks the provider and drops the cached answer; a failure stops the removal', async () => {
    const { service, calls } = fakeProvider(() => organizations({ id: 'acme', name: 'Acme', role: 'owner', groups: [] }));
    await bind(service);
    const { accessDecisions, AccessProviderFailure } = await import('../../lib/access-provider');
    await accessDecisions().organizations({ userId: 'u1' });
    await accessDecisions().forget('u1');
    expect(service.forget).toHaveBeenCalledWith({ user_id: 'u1' });
    await accessDecisions().organizations({ userId: 'u1' });
    expect(calls).toEqual(['u1', 'u1']);
    vi.mocked(service.forget).mockResolvedValueOnce({ ok: false, error: { code: 'provider_unavailable', status: 503, message: 'down' } });
    await expect(accessDecisions().forget('u1')).rejects.toBeInstanceOf(AccessProviderFailure);
    const { forgetProviderPerson } = await import('../../lib/access-provider/sign-in');
    vi.mocked(service.forget).mockRejectedValueOnce(new Error('unreachable'));
    await expect(forgetProviderPerson('accounts', { providerId: 'accounts', userId: 'u1' })).rejects.toMatchObject({ body: { code: 'access_provider_unavailable' } });
    // Another provider's account, or no provider bound, asks nothing.
    vi.mocked(service.forget).mockClear();
    await forgetProviderPerson('accounts', { providerId: 'github', userId: 'u1' });
    expect(service.forget).not.toHaveBeenCalled();
    await forgetProviderPerson('accounts', { id: 'u1' });
    expect(service.forget).toHaveBeenCalledWith({ user_id: 'u1' });
  });

  it('reads the description only from a successful answer', async () => {
    const { service } = fakeProvider(() => organizations());
    service.describe = async () => ({ ok: false, error: { code: 'provider_unavailable', status: 503, message: 'down' } });
    await bind(service);
    const { accessProviderDescription } = await import('../../lib/access-provider');
    expect(await accessProviderDescription()).toBeNull();
  });

  it('keeps only an https: management address, for every page and response that links to it', async () => {
    const { accessProviderDescription } = await import('../../lib/access-provider');
    const { managedResponse } = await import('../../lib/access-provider/managed');
    for (const [manage_url, expected] of [
      ['javascript:alert(1)', null], ['JAVASCRIPT:alert(1)', null], ['data:text/html,<script>1</script>', null],
      ['http://accounts.example.test/people', null], ['//accounts.example.test/people', null], ['https://', null],
      ['https://accounts.example.test/people', 'https://accounts.example.test/people'],
    ] as const) {
      const { service } = fakeProvider(() => organizations());
      service.describe = async () => ({ ok: true, value: { api: ACCESS_PROVIDER_API, version: ACCESS_PROVIDER_VERSION, name: 'Example Accounts', manage_url } });
      await bind(service);
      expect((await accessProviderDescription())?.manage_url).toBe(expected);
      const page = await (await managedResponse(new URL('https://portal.example.test/app/settings/members'))).text();
      expect(page.includes('Open Example Accounts')).toBe(expected !== null);
      expect(page).not.toContain('javascript:');
    }
  });
});

describe('failure responses', () => {
  it('answers API routes with JSON and pages with a sign-in redirect or a retry page', async () => {
    const { AccessProviderFailure, accessProviderFailureResponse } = await import('../../lib/access-provider');
    const api = accessProviderFailureResponse(AccessProviderFailure.unavailable(), new URL('https://portal.example.test/api/v1/sites'));
    expect(api.status).toBe(503);
    expect(api.headers.get('Retry-After')).toBe('5');
    expect(await api.json()).toMatchObject({ code: 'access_provider_unavailable' });
    const signIn = accessProviderFailureResponse(AccessProviderFailure.signInRequired(), new URL('https://portal.example.test/app/sites/x?tab=1'));
    expect(signIn.status).toBe(303);
    expect(signIn.headers.get('Location')).toBe('/login?error=access_sign_in_required&next=%2Fapp%2Fsites%2Fx%3Ftab%3D1');
    const page = accessProviderFailureResponse(AccessProviderFailure.unavailable(), new URL('https://portal.example.test/app'));
    expect(page.status).toBe(503);
    expect(page.headers.get('Cache-Control')).toBe('no-store');
    expect(await page.text()).toContain('Try again in a moment');
  });
});

describe('logSlowAccessProviderCall', () => {
  it('logs a provider call of a second or more, with its duration only', async () => {
    const { logSlowAccessProviderCall } = await import('../../lib/access-provider/external');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    logSlowAccessProviderCall('access', 1_000, 1_999);
    expect(warn).not.toHaveBeenCalled();
    logSlowAccessProviderCall('signed_in', 1_000, 21_000);
    expect(warn).toHaveBeenCalledWith(JSON.stringify({ event: 'access_provider_slow', method: 'signed_in', ms: 20_000 }));
    warn.mockRestore();
  });
});
