// GET /api/v1/sites: what each Site says the caller may do (`can`), its
// access group, `pending_changes` and where the caller may create a Site.
//
// The heart of it is one comparison: for every kind of caller, each `can`
// answer is checked against the route it stands for. A list that says yes
// where the route says no (or the reverse) fails here.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ARCHIVED_SITE_MESSAGE, MAIN_VERSION_ID, paths, type SiteShare } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import {
  ACCESS_PROVIDER_API, ACCESS_PROVIDER_VERSION,
  type AccessGroup, type AccessOrganization, type AccessProviderDescription, type AccessProviderMethods, type AccessResult, type PersonAccess,
} from '../../lib/access-provider/contract';

import { getStore } from '../../lib/datastore';
import { withAccessRequest } from '../../lib/organization-access';
import { createApiKey, createPersonalConnection } from '../../lib/api-keys';
import { requireApiKey } from '../../lib/api-auth';
import { setAccessProviderRuntime } from '../../lib/access-provider';
import { _resetExternalAccessForTests } from '../../lib/access-provider/external';
import { setContentTypes } from '../../lib/site-content-access';
import { setChatRuntime } from '../../lib/chat/runtime';
import { encryptSecret } from '../../lib/secret-crypto';
import { writeShare } from '../../lib/shares';
import { rememberOrganization } from '../../lib/organization-session';
import { GET as listSites, POST as createSite } from '../../pages/api/v1/sites/index';
import { POST as deploy } from '../../pages/api/v1/sites/[siteId]/deploy';
import { POST as uploadUrl } from '../../pages/api/v1/sites/[siteId]/media/upload-url';
import { POST as openFilm } from '../../pages/api/v1/sites/[siteId]/media/films/index';
import { POST as startConversation } from '../../pages/api/v1/sites/[siteId]/chat/conversations/index';
import { ADMIN_USER, EDITOR_USER, OWNER, OWNER_USER, SIBLING, SITE, addSiteMember, seedOwner, seedSite } from './site-members-fixtures';

type Handler = (context: never) => Promise<Response> | Response;
type Can = { write: boolean; publish: boolean; media: boolean; assistant: boolean; films: boolean };
interface Listed {
  id: string; organization_id: string; permission: string; access?: string; content_types?: string[]; can: Can;
  access_group: { id: string | null; name: string | null; default: boolean } | null;
  pending_changes: { state: string; count: null; last_publication: { id: string; content_cutoff: string | null } | null };
}
interface Listing { organizations: Array<{ id: string; can_create_sites: boolean; access_group_label?: { singular: string; plural: string }; role?: string }>; sites: Listed[] }

const VIEWER = { userId: 'viewer-user', email: 'viewer@client.example' };
const PUBLISHER = { userId: 'publisher-user', email: 'publisher@client.example' };
const OTHER = 'other-org';

function request(pathname: string, token: string, init: { method?: string; body?: unknown; organization?: string } = {}): Request {
  return new Request(`https://portal.test${pathname}`, {
    method: init.method ?? 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
      ...(init.organization ? { 'Typeroll-Organization': init.organization } : {}),
      ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
}
const run = (handler: Handler, req: Request, params: Record<string, string> = {}) =>
  withAccessRequest(req, async () => handler({ request: req, params, cookies: { get: () => undefined }, locals: {} } as never));

async function listing(token: string): Promise<Listing> {
  const response = await run(listSites as Handler, request('/api/v1/sites', token));
  expect(response.status).toBe(200);
  return await response.json() as Listing;
}

/** What the routes themselves answer this caller on one Site. */
async function routes(token: string, site: Listed, personal: boolean): Promise<Can> {
  const organization = personal ? site.organization_id : undefined;
  const at = (rest: string, body?: unknown) => request(`/api/v1/sites/${site.id}${rest}`, token, { method: 'POST', body: body ?? {}, organization });
  const refused = async (response: Response) => {
    if (response.status === 403) return true;
    const body = await response.clone().json().catch(() => ({})) as { error?: string; code?: string };
    return body.error === ARCHIVED_SITE_MESSAGE || body.code === 'site_transfer_in_progress';
  };
  // A write no content limit opens (content-limit.ts): the general write permission.
  const write = await withAccessRequest(at('/redirects'), () => requireApiKey(at('/redirects'), site.id));
  const published = await run(deploy as Handler, at('/deploy', { dry_run: true }), { siteId: site.id });
  const uploaded = await run(uploadUrl as Handler, at('/media/upload-url'), { siteId: site.id });
  const conversation = await run(startConversation as Handler, at('/chat/conversations'), { siteId: site.id });
  const film = await run(openFilm as Handler, at('/media/films', { filename: 'film.mov', content_type: 'video/quicktime', size: 1 }), { siteId: site.id });
  return {
    write: write.ok,
    publish: !await refused(published),
    media: !await refused(uploaded),
    assistant: conversation.status === 201,
    // No Site here has an app that takes films: an administrator is told so (409), anyone else is refused.
    films: film.status === 201,
  };
}

/** Every listed Site answers `can` as its routes do. Returns the answers by Site id. */
async function agrees(token: string, personal: boolean): Promise<Record<string, Can>> {
  const { sites } = await listing(token);
  const answers: Record<string, Can> = {};
  for (const site of sites) {
    expect({ site: site.id, can: site.can }).toEqual({ site: site.id, can: await routes(token, site, personal) });
    answers[site.id] = site.can;
  }
  return answers;
}

const personalToken = async (userId: string, limits: Parameters<typeof createPersonalConnection>[3] = {}) =>
  (await createPersonalConnection(userId, 'app', 'api_token', limits)).token;

beforeEach(async () => {
  makeTmpFixtures();
  await resetDatastore();
  vi.stubEnv('INTEGRATIONS_SECRET_KEY', 'synthetic-secret-key-used-only-for-tests');
  await seedOwner();
  for (const person of [OWNER_USER, ADMIN_USER, EDITOR_USER]) await rememberOrganization(person.userId, OWNER);
  await getStore().setDoc(paths.organizationAiSettings(OWNER), { encrypted_api_key: encryptSecret('synthetic-key'), site_access: { mode: 'selected', site_ids: [SITE] } });
  setChatRuntime(() => ({ conversation: () => { throw new Error('not used'); } }));
});
afterEach(() => {
  setChatRuntime(null);
  _resetExternalAccessForTests();
  setAccessProviderRuntime(null);
  vi.unstubAllEnvs();
});

describe('can: the list answers what the routes answer', () => {
  it('for an owner, an administrator and an editor of the Organization', async () => {
    const all = { write: true, publish: true, media: true, assistant: true, films: false };
    // The assistant is switched on for one Site only.
    expect(await agrees(await personalToken(OWNER_USER.userId), true)).toEqual({ [SITE]: all, [SIBLING]: { ...all, assistant: false } });
    expect(await agrees(await personalToken(ADMIN_USER.userId), true)).toEqual({ [SITE]: all, [SIBLING]: { ...all, assistant: false } });
    // An editor writes and uploads; publishing needs admin permission.
    expect(await agrees(await personalToken(EDITOR_USER.userId), true)).toEqual({
      [SITE]: { write: true, publish: false, media: true, assistant: true, films: false },
      [SIBLING]: { write: true, publish: false, media: true, assistant: false, films: false },
    });
  });

  it('for site members: a viewer, and an editor who was given publish', async () => {
    await addSiteMember(VIEWER, 'viewer');
    await addSiteMember(PUBLISHER, 'editor', ['publish']);
    expect(await agrees(await personalToken(VIEWER.userId), true)).toEqual({ [SITE]: { write: false, publish: false, media: false, assistant: false, films: false } });
    // The assistant spends the Organization's key: closed to site members.
    expect(await agrees(await personalToken(PUBLISHER.userId), true)).toEqual({ [SITE]: { write: true, publish: true, media: true, assistant: false, films: false } });
  });

  it('for a read-only token, an archived Site and a Site being transferred', async () => {
    const none = { write: false, publish: false, media: false, assistant: false, films: false };
    expect(await agrees(await personalToken(OWNER_USER.userId, { read_only: true }), true)).toEqual({ [SITE]: none, [SIBLING]: none });
    await getStore().updateDoc(paths.site(OWNER, SITE), { lifecycle: { status: 'archived', archived_at: '2026-06-01T00:00:00.000Z', archived_by: 'owner' } });
    await getStore().updateDoc(paths.site(OWNER, SIBLING), { transfer: { id: 't1', status: 'executing' } });
    expect(await agrees(await personalToken(OWNER_USER.userId), true)).toEqual({ [SITE]: none, [SIBLING]: none });
  });

  it('for Organization and Site API keys, and a Site shared in for reading', async () => {
    await getStore().setDoc(paths.org(OTHER), { name: 'Other' });
    await seedSite(OTHER, 'shared-site', 'Shared');
    await writeShare({ id: 'share-1', site_id: 'shared-site', owner_org_id: OTHER, shared_with_org_id: OWNER, permission: 'read', created_at: Date.now(), created_by: 'owner@other.example' } satisfies SiteShare);
    const key = { write: true, publish: true, media: true, assistant: false, films: false };
    const org = await createApiKey({ orgId: OWNER, siteId: null, name: 'org', createdBy: 'owner@owner.example' });
    expect(await agrees(org.token, false)).toEqual({ [SITE]: key, [SIBLING]: key, 'shared-site': { write: false, publish: false, media: false, assistant: false, films: false } });
    const site = await createApiKey({ orgId: OWNER, siteId: SITE, name: 'site', createdBy: 'owner@owner.example' });
    expect(await agrees(site.token, false)).toEqual({ [SITE]: key });
  });
});

describe('with an access provider', () => {
  let role: AccessOrganization['role'] = 'editor';
  let groups: AccessGroup[] = [];
  const group = (id: string, name: string, capabilities: string[], extra: Partial<AccessGroup> = {}): AccessGroup =>
    ({ id, name, default: false, internal: true, capabilities: capabilities as AccessGroup['capabilities'], ...extra });
  const service: AccessProviderMethods = {
    describe: vi.fn(async (): Promise<AccessResult<AccessProviderDescription>> => ({ ok: true, value: { api: ACCESS_PROVIDER_API, version: ACCESS_PROVIDER_VERSION, name: 'Example Accounts', manage_url: null, group_label: { singular: 'workspace', plural: 'workspaces' } } })),
    signedIn: vi.fn(async () => ({ ok: true as const, value: { stored: true } })),
    access: vi.fn(async (): Promise<AccessResult<PersonAccess>> => ({ ok: true, value: { organizations: [{ id: OWNER, name: 'Owner Org', role, groups }] } })),
    members: vi.fn(async () => ({ ok: true as const, value: { members: [] } })),
    forget: vi.fn(async () => ({ ok: true as const, value: { forgotten: true } })),
  };
  const bind = (as: AccessOrganization['role'], list: AccessGroup[]) => {
    role = as; groups = list;
    _resetExternalAccessForTests();
    setAccessProviderRuntime(() => service);
  };

  beforeEach(async () => {
    await getStore().updateDoc(paths.site(OWNER, SITE), { access_group: 'ws-a' });
    await getStore().updateDoc(paths.site(OWNER, SIBLING), { access_group: 'ws-b' });
  });

  it('follows the capabilities of each workspace, and names it', async () => {
    bind('editor', [
      group('ws-a', 'Workspace A', ['typeroll.site.read', 'typeroll.site.write', 'typeroll.site.publish', 'typeroll.site.create']),
      group('ws-b', 'Workspace B', ['typeroll.site.read', 'typeroll.site.write']),
    ]);
    const token = await personalToken(EDITOR_USER.userId);
    expect(await agrees(token, true)).toEqual({
      [SITE]: { write: true, publish: true, media: true, assistant: true, films: false },
      [SIBLING]: { write: true, publish: false, media: true, assistant: false, films: false },
    });
    const { sites, organizations } = await listing(token);
    expect(sites.map(site => [site.id, site.access_group])).toEqual([
      [SITE, { id: 'ws-a', name: 'Workspace A', default: false }],
      [SIBLING, { id: 'ws-b', name: 'Workspace B', default: false }],
    ]);
    expect(organizations).toEqual([{ id: OWNER, name: 'Owner Org', role: 'editor', can_create_sites: true, access_group_label: { singular: 'workspace', plural: 'workspaces' } }]);
  });

  it('lists only the Sites of the person\'s workspaces, and no Site creation without the right', async () => {
    bind('editor', [group('ws-b', 'Workspace B', ['typeroll.site.read'], { default: true })]);
    const token = await personalToken(EDITOR_USER.userId);
    expect(await agrees(token, true)).toEqual({ [SIBLING]: { write: false, publish: false, media: false, assistant: false, films: false } });
    const { organizations } = await listing(token);
    expect(organizations.map(entry => [entry.id, entry.can_create_sites])).toEqual([[OWNER, false]]);
    const refused = await run(createSite as Handler, request('/api/v1/sites', token, { method: 'POST', body: { name: 'No', id: 'refused' }, organization: OWNER }));
    expect(refused.status).toBe(403);
  });

  it('for a person limited to some content types who was given publish', async () => {
    bind('editor', [group('ws-a', 'Workspace A', ['typeroll.site.content', 'typeroll.site.publish'], { default: true })]);
    await setContentTypes({ orgId: OWNER, siteId: SITE, userId: EDITOR_USER.userId, email: null, contentTypes: ['news'], by: 'owner' });
    const token = await personalToken(EDITOR_USER.userId);
    // Not the general write: only pages of their content types. Uploads are open to them.
    expect(await agrees(token, true)).toEqual({ [SITE]: { write: false, publish: true, media: true, assistant: false, films: false } });
    expect((await listing(token)).sites[0]).toMatchObject({ permission: 'read', content_types: ['news'] });
    // With none chosen yet nothing is open.
    await setContentTypes({ orgId: OWNER, siteId: SITE, userId: EDITOR_USER.userId, email: null, contentTypes: [], by: 'owner' });
    expect(await agrees(token, true)).toEqual({ [SITE]: { write: false, publish: false, media: false, assistant: false, films: false } });
  });

  it('gives a key the id of the access group and no name: it carries no person to ask', async () => {
    bind('admin', [group('ws-a', 'Workspace A', ['typeroll.site.read'])]);
    const { token } = await createApiKey({ orgId: OWNER, siteId: null, name: 'org', createdBy: 'owner@owner.example', capabilities: ['publish'] });
    const { sites, organizations } = await listing(token);
    expect(sites.map(site => [site.id, site.access_group])).toEqual([
      [SITE, { id: 'ws-a', name: null, default: false }], [SIBLING, { id: 'ws-b', name: null, default: false }],
    ]);
    expect(organizations).toEqual([{ id: OWNER, can_create_sites: true, access_group_label: { singular: 'workspace', plural: 'workspaces' } }]);
    await agrees(token, false);
  });
});

describe('organizations: where the caller may create a Site', () => {
  it('answers what POST /api/v1/sites answers', async () => {
    const created = async (token: string, organization?: string) =>
      (await run(createSite as Handler, request('/api/v1/sites', token, { method: 'POST', body: { name: 'New', id: `new-${Math.random().toString(36).slice(2, 8)}` }, organization }))).status === 201;
    const owner = await personalToken(OWNER_USER.userId);
    expect((await listing(owner)).organizations).toEqual([{ id: OWNER, name: 'Owner Org', role: 'owner', can_create_sites: true }]);
    expect(await created(owner, OWNER)).toBe(true);

    const readOnly = await personalToken(OWNER_USER.userId, { read_only: true });
    expect((await listing(readOnly)).organizations.map(entry => entry.can_create_sites)).toEqual([false]);
    expect(await created(readOnly, OWNER)).toBe(false);

    // A site member has no role in the Organization: it is not listed, and creating is refused.
    await addSiteMember(VIEWER, 'viewer');
    const member = await personalToken(VIEWER.userId);
    expect((await listing(member)).organizations).toEqual([]);
    expect(await created(member, OWNER)).toBe(false);

    const org = await createApiKey({ orgId: OWNER, siteId: null, name: 'org', createdBy: 'owner@owner.example' });
    expect((await listing(org.token)).organizations).toEqual([{ id: OWNER, can_create_sites: true }]);
    expect(await created(org.token)).toBe(true);
    const site = await createApiKey({ orgId: OWNER, siteId: SITE, name: 'site', createdBy: 'owner@owner.example' });
    expect((await listing(site.token)).organizations).toEqual([{ id: OWNER, can_create_sites: false }]);
    expect(await created(site.token)).toBe(false);
  });
});

describe('pending_changes and access_group without a provider', () => {
  it('tells a Site that was never published from one whose count must be asked for', async () => {
    await getStore().setDoc(`${paths.site(OWNER, SITE)}/publishing_targets/${MAIN_VERSION_ID}`, {
      last_publication: { publication_id: 'pub-1', content_cutoff: '2026-05-30T10:00:00.000Z', snapshot_job_id: 'job-1' },
    });
    const { sites } = await listing(await personalToken(OWNER_USER.userId));
    expect(sites.map(site => [site.id, site.pending_changes, site.access_group])).toEqual([
      [SITE, { state: 'unknown', count: null, last_publication: { id: 'pub-1', content_cutoff: '2026-05-30T10:00:00.000Z' } }, null],
      [SIBLING, { state: 'never_published', count: null, last_publication: null }, null],
    ]);
  });
});
