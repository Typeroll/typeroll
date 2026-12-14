// Site transfers with an external access provider (lib/access-provider): who
// may propose and accept comes from the provider's roles, the receiving
// Organization's people (who keeps access through a role instead of a site
// membership) from its people, and a provider that cannot answer stops the
// transfer where it is, to be continued, never decided from Core's own
// (switched-off) member records.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { APIRoute } from 'astro';
import { MAIN_VERSION_ID, paths, siteTransferPaths, type SiteTransfer } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import {
  ACCESS_PROVIDER_API, ACCESS_PROVIDER_VERSION,
  type AccessMember, type AccessOrganization, type AccessProviderMethods, type AccessResult, type PersonAccess,
} from '../../lib/access-provider/contract';

const SOURCE = 'source-org';
const TARGET = 'target-org';
const SITE = 'shop';
const ALL = ['typeroll.site.read', 'typeroll.site.write', 'typeroll.site.design', 'typeroll.site.publish', 'typeroll.site.dns', 'typeroll.site.forms', 'typeroll.site.admin', 'typeroll.site.create'] as const;

async function store() { return (await import('../../lib/datastore')).getStore(); }

/** Roles by person and Organization, as the provider answers them. */
const ROLES: Record<string, Record<string, AccessOrganization['role']>> = {
  owner: { [SOURCE]: 'owner' },
  admin: { [SOURCE]: 'admin' },
  tadmin: { [TARGET]: 'admin' },
  teditor: { [TARGET]: 'editor' },
  person: { [TARGET]: 'editor' },
};

const organization = (id: string, role: AccessOrganization['role']): AccessOrganization =>
  ({ id, name: id, role, groups: [{ id: 'everyone', name: 'Everyone', default: true, internal: true, capabilities: [...ALL] }] });

function fakeProvider() {
  let members: (orgId: string) => AccessResult<{ members: AccessMember[] }> = orgId => ({
    ok: true,
    value: { members: Object.entries(ROLES).filter(([, roles]) => roles[orgId]).map(([user_id, roles]) => ({ user_id, subject: `sub-${user_id}`, name: null, role: roles[orgId]! })) },
  });
  const service: AccessProviderMethods = {
    describe: async () => ({ ok: true, value: { api: ACCESS_PROVIDER_API, version: ACCESS_PROVIDER_VERSION, name: 'Example Accounts', manage_url: null } }),
    signedIn: async () => ({ ok: true, value: { stored: true } }),
    access: vi.fn(async ({ user_id }): Promise<AccessResult<PersonAccess>> => ({
      ok: true, value: { organizations: Object.entries(ROLES[user_id] ?? {}).map(([orgId, role]) => organization(orgId, role)) },
    })),
    members: vi.fn(async query => members(query.organization_id)),
    forget: async () => ({ ok: true, value: { forgotten: true } }),
  };
  return { service, setMembers: (next: typeof members) => { members = next; } };
}

async function bind(service: AccessProviderMethods | null) {
  const { setAccessProviderRuntime } = await import('../../lib/access-provider');
  const { _resetExternalAccessForTests } = await import('../../lib/access-provider/external');
  _resetExternalAccessForTests();
  setAccessProviderRuntime(service ? () => service : null);
}

async function seed() {
  const s = await store();
  await s.setDoc(paths.org(SOURCE), { name: 'Source agency' });
  await s.setDoc(paths.org(TARGET), { name: 'Customer AB' });
  // Core's own member records contradict the provider: they must decide nothing.
  await s.setDoc(`${paths.members(SOURCE)}/admin`, { role: 'owner', email: 'admin@source.test' });
  await s.setDoc(`${paths.members(TARGET)}/teditor`, { role: 'owner', email: 'editor@target.test' });
  await s.setDoc(`${paths.members(TARGET)}/stranger`, { role: 'owner', email: 'stranger@example.test' });
  for (const [id, email] of [['person', 'person@example.test'], ['stranger', 'stranger@example.test'], ['tadmin', 'admin@target.test']]) {
    await s.setDoc(`auth_user/${id}`, { email, emailVerified: true });
  }
  await s.setDoc(paths.site(SOURCE, SITE), { name: 'Shop', created_at: '2026-01-01T00:00:00Z', hosting_adapter: 'cloudflare', domain: 'shop.example.test' });
  await s.setDoc(paths.version(SOURCE, SITE, MAIN_VERSION_ID), { name: 'Main', kind: 'main', created_at: '2026-01-01' });
  await s.setDoc(paths.page(SOURCE, SITE, 'home'), { title: 'Home', slug: 'home', owner_org_id: SOURCE, site_id: SITE });
  for (const id of ['person', 'stranger']) {
    await s.setDoc(paths.siteMember(SOURCE, SITE, id), {
      user_id: id, site_id: SITE, owner_org_id: SOURCE, email: `${id}@example.test`, role: 'editor', capabilities: [], added_at: '2026-01-01', added_by: 'owner',
    });
  }
  await s.setDoc(paths.siteMemberInvite(SOURCE, SITE, 'inv-1'), {
    site_id: SITE, owner_org_id: SOURCE, email: 'later@example.test', role: 'viewer', capabilities: [], created_by: 'owner',
    created_at: '2026-01-01T00:00:00Z', expires_at: '2099-01-01T00:00:00Z', revoked_at: null, used_by: null, used_at: null, schema_version: 1,
  });
}

async function tokens() {
  const { createPersonalConnection } = await import('../../lib/api-keys');
  const out: Record<string, string> = {};
  for (const id of ['owner', 'admin', 'tadmin', 'teditor']) out[id] = (await createPersonalConnection(id, id)).token;
  return out;
}

type Reply = { status: number; json: any };

function request(method: string, url: string, token: string, org: string, body?: unknown) {
  return new Request(url, {
    method,
    headers: { authorization: `Bearer ${token}`, 'Typeroll-Organization': org, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function siteRoute(method: 'GET' | 'POST', token: string, options: { query?: Record<string, string>; body?: unknown } = {}): Promise<Reply> {
  const handler = (await import('../../pages/api/v1/sites/[siteId]/transfer'))[method] as APIRoute;
  const url = new URL(`https://portal.test/api/v1/sites/${SITE}/transfer`);
  for (const [key, value] of Object.entries(options.query ?? {})) url.searchParams.set(key, value);
  const response = await handler({ request: request(method, url.toString(), token, SOURCE, options.body), params: { siteId: SITE }, url, cookies: { get: () => undefined }, locals: {} } as never) as Response;
  return { status: response.status, json: await response.json().catch(() => null) };
}

async function action(name: string, token: string, transferId: string, body: unknown = {}, org = TARGET): Promise<Reply> {
  const { POST } = await import('../../pages/api/v1/organization/site-transfers/[transferId]/[action]');
  const url = `https://portal.test/api/v1/organization/site-transfers/${transferId}/${name}`;
  const response = await POST({ request: request('POST', url, token, org, body), params: { transferId, action: name } } as never) as Response;
  return { status: response.status, json: await response.json().catch(() => null) };
}

async function propose(token: string): Promise<Reply> {
  const inventory = await siteRoute('GET', token, { query: { target_organization_id: TARGET, submissions: 'follow' } });
  expect(inventory.status).toBe(200);
  return siteRoute('POST', token, { body: inventory.json.confirm.body });
}

async function stored(id: string): Promise<SiteTransfer> {
  return (await (await store()).getDoc<SiteTransfer>(siteTransferPaths.transfer(id)))!;
}

/** Continue while the transfer reports progress. */
async function finish(token: string, id: string, reply: Reply): Promise<Reply> {
  for (let i = 0; i < 200 && reply.status === 202; i++) reply = await action('continue', token, id);
  return reply;
}

beforeEach(async () => {
  makeTmpFixtures();
  await resetDatastore();
  process.env.FORMS_HMAC_SECRET = 'f'.repeat(48);
});
afterEach(async () => {
  await bind(null);
  vi.restoreAllMocks();
});

describe('site transfers with an external access provider', () => {
  it('lets the provider\'s owner propose and its owners and administrators of the target accept, whatever Core\'s records say', async () => {
    await seed();
    const { service } = fakeProvider();
    await bind(service);
    const t = await tokens();
    // Core's record says owner; the provider says administrator.
    const refused = await siteRoute('GET', t.admin!, { query: { target_organization_id: TARGET } });
    expect(refused).toMatchObject({ status: 403, json: { code: 'owner_authority_required' } });
    const created = await propose(t.owner!);
    expect(created.status).toBe(201);
    const id = created.json.transfer.id;
    // The inventory says what Core's site members and invitations are worth with a provider.
    const inventory = created.json.transfer.inventory;
    expect(inventory.moves.find((item: { kind: string }) => item.kind === 'site_members').message).toContain('access provider');
    expect(inventory.revoked.find((item: { kind: string }) => item.kind === 'pending_invites').message).toContain('not sent again');
    expect(inventory.needs_reconnect.map((item: { kind: string }) => item.kind)).toContain('access_group');
    // The incoming-transfer mail went to the target's administrator by the provider, not to Core's owner record.
    expect(service.members).toHaveBeenCalledWith({ organization_id: TARGET });
    expect(created.json.transfer.notification).toMatchObject({ sent: 1 });

    // Core's record says owner of the target; the provider says editor.
    const digest = created.json.transfer.digest;
    expect(await action('accept', t.teditor!, id, { confirm_digest: digest })).toMatchObject({ status: 403, json: { error: expect.stringContaining('owner or administrator') } });
    expect(await action('accept', t.owner!, id, { confirm_digest: digest }, SOURCE)).toMatchObject({ status: 404 });
    const done = await finish(t.tadmin!, id, await action('accept', t.tadmin!, id, { confirm_digest: digest }));
    expect(done).toMatchObject({ status: 200, json: { status: 'completed' } });
    expect((await stored(id)).accepted_by).toMatchObject({ kind: 'org_member', id: 'tadmin', role: 'admin' });
  });

  it('drops the site membership of someone who works in the target by the provider, keeps the rest, and sends no invites', async () => {
    await seed();
    const { service } = fakeProvider();
    await bind(service);
    const t = await tokens();
    const created = await propose(t.owner!);
    const id = created.json.transfer.id;
    const done = await finish(t.tadmin!, id, await action('accept', t.tadmin!, id, { confirm_digest: created.json.transfer.digest }));
    expect(done.json.status).toBe('completed');
    const s = await store();
    // `person` is an editor of the target by the provider; `stranger` only has a Core member record there.
    expect(await s.getDoc(paths.siteMember(TARGET, SITE, 'person'))).toBeNull();
    expect(await s.getDoc(paths.siteMember(TARGET, SITE, 'stranger'))).toMatchObject({ role: 'editor' });
    const transfer = await stored(id);
    expect(transfer.verification).toMatchObject({ status: 'passed', members: { source: 2, via_organization: 1 } });
    expect(transfer.execution!.notes.join(' ')).toContain('person@example.test is a member of the target Organization');
    expect(transfer.execution!.notes.join(' ')).toContain('1 pending site invite was not sent again');
    expect(service.members).toHaveBeenCalledWith({ organization_id: TARGET });
  });

  it('ends a share the site still has from before the provider was bound, past the commit, without refusing', async () => {
    await seed();
    const s = await store();
    const share = { site_id: SITE, owner_org_id: SOURCE, shared_with_org_id: 'partner-org', permission: 'admin', created_at: 1, created_by: 'owner', revoked_at: null };
    await s.setDoc(paths.share(SOURCE, SITE, 'share-1'), share);
    await s.setDoc(paths.sharesWithOrgEntry('partner-org', 'share-1'), share);
    const { service } = fakeProvider();
    await bind(service);
    const { accessDecisions } = await import('../../lib/access-provider');
    // Core's own people management is switched off: the API boundary refuses a revocation.
    expect(accessDecisions().managesMembership).toBe(false);
    const { revokeShare } = await import('../../lib/shares');
    await expect(revokeShare(SOURCE, SITE, 'share-1')).rejects.toMatchObject({ code: 'access_managed_externally' });
    const t = await tokens();
    const created = await propose(t.owner!);
    const id = created.json.transfer.id;
    const done = await finish(t.tadmin!, id, await action('accept', t.tadmin!, id, { confirm_digest: created.json.transfer.digest }));
    expect(done).toMatchObject({ status: 200, json: { status: 'completed' } });
    // The share no longer reaches the site anywhere: the recipient's index entry is gone and nothing moved to the target.
    expect(await s.getDoc(paths.sharesWithOrgEntry('partner-org', 'share-1'))).toBeNull();
    expect(await s.getDoc(paths.share(TARGET, SITE, 'share-1'))).toBeNull();
    expect((await stored(id)).execution!.done).toContain('revoke_access');
  });

  it('stops where it is when the provider cannot name the target\'s people, and goes on once it can', async () => {
    await seed();
    const { service, setMembers } = fakeProvider();
    await bind(service);
    const t = await tokens();
    setMembers(() => ({ ok: false, error: { code: 'provider_unavailable', status: 503, message: 'down' } }));
    const created = await propose(t.owner!);
    expect(created.status).toBe(201);
    // The proposal stands; only the mail could not be addressed.
    expect(created.json.transfer.notification).toEqual({ sent: 0, status: 'failed' });
    const id = created.json.transfer.id;
    const stopped = await finish(t.tadmin!, id, await action('accept', t.tadmin!, id, { confirm_digest: created.json.transfer.digest }));
    expect(stopped).toMatchObject({ status: 503, json: { code: 'access_provider_unavailable', details: { step: 'write_indexes', retryable: true } } });
    const waiting = await stored(id);
    expect(waiting.status).toBe('executing');
    expect(waiting.execution!.waiting).toMatchObject({ code: 'access_provider_unavailable' });
    expect(waiting.execution!.committed_at ?? null).toBeNull();
    // Nothing was removed from the source, and the site member was not decided from Core's records.
    const s = await store();
    expect(await s.getDoc(paths.site(SOURCE, SITE))).not.toBeNull();
    expect(await s.getDoc(paths.siteMember(TARGET, SITE, 'stranger'))).not.toBeNull();

    // The operator gets the same refusal as a result, not an exception.
    const { createOperatorApi } = await import('../../lib/operator-api');
    const operator = { id: 'ops-1', email: 'ops@typeroll.test' };
    expect(await createOperatorApi().continueSiteTransfer({ operator, transferId: id })).toMatchObject({ ok: false, status: 503, code: 'access_provider_unavailable' });

    setMembers(orgId => ({ ok: true, value: { members: orgId === TARGET ? [{ user_id: 'person', subject: 'sub-person', name: null, role: 'editor' }] : [] } }));
    const done = await finish(t.tadmin!, id, await action('continue', t.tadmin!, id));
    expect(done).toMatchObject({ status: 200, json: { status: 'completed' } });
    expect(await s.getDoc(paths.siteMember(TARGET, SITE, 'person'))).toBeNull();
    expect(await s.getDoc(paths.siteMember(TARGET, SITE, 'stranger'))).not.toBeNull();
  });

  it('refuses to propose or accept with 503 when the provider cannot say who the person is', async () => {
    await seed();
    const { service } = fakeProvider();
    await bind(service);
    const t = await tokens();
    const created = await propose(t.owner!);
    const { _resetExternalAccessForTests } = await import('../../lib/access-provider/external');
    _resetExternalAccessForTests();
    vi.mocked(service.access).mockResolvedValue({ ok: false, error: { code: 'provider_unavailable', status: 503, message: 'down' } });
    const { AccessProviderFailure } = await import('../../lib/access-provider');
    // The route guard asks first; its failure reaches the middleware, which answers 503 (lib/access-provider/errors.ts).
    await expect(action('accept', t.tadmin!, created.json.transfer.id, { confirm_digest: created.json.transfer.digest })).rejects.toBeInstanceOf(AccessProviderFailure);
    const { acceptSiteTransfer } = await import('../../lib/site-transfer/service');
    await expect(acceptSiteTransfer({
      transferId: created.json.transfer.id, orgId: TARGET, body: { confirm_digest: created.json.transfer.digest },
      actor: { kind: 'org_member', id: 'tadmin', email: null, role: 'admin', via: 'api' },
    })).rejects.toBeInstanceOf(AccessProviderFailure);
    expect((await stored(created.json.transfer.id)).status).toBe('pending');
  });
});
