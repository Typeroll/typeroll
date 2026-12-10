// Site members through the public API (and MCP, which calls it): personal
// connection tokens of site members, what they may write, who may manage the
// site's people through /api/v1, publishing, and the shares-listing fix.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { paths, type SiteMemberAuditEntry } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';

const mocks = vi.hoisted(() => ({ session: vi.fn() }));
vi.mock('../../lib/auth', async (importOriginal) => ({ ...await importOriginal<typeof import('../../lib/auth')>(), getSession: mocks.session }));

import { getStore } from '../../lib/datastore';
import { createApiKey, createPersonalConnection } from '../../lib/api-keys';
import { isApiSiteOwner, requireApiCollection, requireApiKey } from '../../lib/api-auth';
import { withAccessRequest } from '../../lib/organization-access';
import { rememberOrganization } from '../../lib/organization-session';
import { personalSites, resolvePersonalSite } from '../../lib/personal-site-access';
import { apiSiteAuthority, requireApiSiteCapability, siteCapabilities } from '../../lib/site-authority';
import { writeShare } from '../../lib/shares';
import { GET as listSites } from '../../pages/api/v1/sites/index';
import { GET as v1Members } from '../../pages/api/v1/sites/[siteId]/members/index';
import { PATCH as v1PatchMember, DELETE as v1DeleteMember } from '../../pages/api/v1/sites/[siteId]/members/[userId]';
import { GET as v1Audit } from '../../pages/api/v1/sites/[siteId]/members/audit';
import { POST as v1Invite } from '../../pages/api/v1/sites/[siteId]/members/invites/index';
import { GET as v1OrgSiteMembers } from '../../pages/api/v1/organization/site-members';
import { POST as v1Deploy } from '../../pages/api/v1/sites/[siteId]/deploy';
import { GET as v1Shares } from '../../pages/api/v1/sites/[siteId]/shares/index';
import { GET as sessionShares } from '../../pages/api/sites/[siteId]/shares/index';
import { OWNER, OWNER_USER, SIBLING, SITE, addSiteMember, seedOwner } from './site-members-fixtures';

type Handler = (context: never) => Promise<Response> | Response;
const VIEWER = { userId: 'guest-user', email: 'guest@guest.example' };
const EDITOR = { userId: 'other-user', email: 'other@guest.example' };
const PUBLISHER = { userId: 'pub-user', email: 'pub@guest.example' };

let viewerToken: string;
let readOnlyToken: string;
let editorToken: string;
let publisherToken: string;

function v1(pathname: string, token: string, init: { method?: string; body?: unknown; org?: string | null } = {}): Request {
  const headers: Record<string, string> = { authorization: `Bearer ${token}` };
  if (init.org !== null) headers['Typeroll-Organization'] = init.org ?? OWNER;
  if (init.body !== undefined) headers['Content-Type'] = 'application/json';
  return new Request(`https://portal.test${pathname}`, { method: init.method ?? 'GET', headers, ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}) });
}
const run = (handler: Handler, request: Request, params: Record<string, string> = {}) =>
  withAccessRequest(request, async () => handler({ request, params, cookies: { get: () => undefined }, locals: { versionId: 'main' } } as never));
const refusal = async (response: Response) => {
  const body = await response.clone().json().catch(() => ({})) as { code?: string; error?: string | { code?: string } };
  return { status: response.status, code: body.code ?? (typeof body.error === 'object' ? body.error?.code : undefined) };
};
const auditEntries = () => getStore().listDocs<SiteMemberAuditEntry>(paths.siteMemberAudit(OWNER, SITE));

beforeEach(async () => {
  vi.clearAllMocks();
  makeTmpFixtures();
  await resetDatastore();
  await seedOwner();
  await addSiteMember(VIEWER, 'viewer');
  await addSiteMember(EDITOR, 'editor', ['publish', 'forms']);
  await addSiteMember(PUBLISHER, 'viewer', ['publish']);
  viewerToken = (await createPersonalConnection(VIEWER.userId, 'Agent')).token;
  readOnlyToken = (await createPersonalConnection(VIEWER.userId, 'Read only', 'api_token', { read_only: true })).token;
  editorToken = (await createPersonalConnection(EDITOR.userId, 'Agent')).token;
  publisherToken = (await createPersonalConnection(PUBLISHER.userId, 'Agent')).token;
});
afterEach(() => { vi.restoreAllMocks(); });

describe('a site member’s personal connection', () => {
  it('reaches the invited site as a site member, never as the owner', async () => {
    const guard = await requireApiKey(v1(`/api/v1/sites/${SITE}/pages`, viewerToken), SITE);
    expect(guard.ok).toBe(true);
    if (!guard.ok) return;
    expect(guard.value).toMatchObject({
      orgId: OWNER, tokenOrgId: '', access: 'site_member', permission: 'read', design: false,
      siteMember: { role: 'viewer', capabilities: [] }, personalUserId: VIEWER.userId,
    });
    expect(await isApiSiteOwner(guard.value)).toBe(false);
    expect(requireApiCollection(guard.value).ok).toBe(false);
    expect([...siteCapabilities(apiSiteAuthority(guard.value))]).toEqual([]);
    expect(requireApiSiteCapability(guard.value, 'publish').ok).toBe(false);
  });

  it('needs Typeroll-Organization, and reaches no other site of the organization', async () => {
    const missing = await requireApiKey(v1(`/api/v1/sites/${SITE}/pages`, viewerToken, { org: null }), SITE);
    expect(!missing.ok && missing.response.status).toBe(400);
    const sibling = await requireApiKey(v1(`/api/v1/sites/${SIBLING}/pages`, viewerToken), SIBLING);
    expect(!sibling.ok && sibling.response.status).toBe(404);
    const wrongOrg = await requireApiKey(v1(`/api/v1/sites/${SITE}/pages`, viewerToken, { org: 'other-org' }), SITE);
    expect(wrongOrg.ok).toBe(false);
  });

  it('cannot write as a viewer; an editor writes; organization surfaces stay closed', async () => {
    const write = await requireApiKey(v1(`/api/v1/sites/${SITE}/pages`, viewerToken, { method: 'POST', body: {} }), SITE);
    expect(!write.ok && write.response.status).toBe(403);
    const editorWrite = await requireApiKey(v1(`/api/v1/sites/${SITE}/pages`, editorToken, { method: 'POST', body: {} }), SITE);
    expect(editorWrite.ok && editorWrite.value.permission).toBe('write');
    for (const rest of ['shares', 'api-keys', 'workflows', 'chat', 'apps', 'extensions', 'integrations', 'export', 'members/audit']) {
      const closed = await requireApiKey(v1(`/api/v1/sites/${SITE}/${rest}`, editorToken), SITE);
      expect(!closed.ok && await refusal(closed.response), rest).toEqual({ status: 403, code: 'site_member_not_allowed' });
    }
    const forms = await requireApiKey(v1(`/api/v1/sites/${SITE}/forms/contact/submissions`, viewerToken), SITE);
    expect(!forms.ok && await refusal(forms.response)).toEqual({ status: 403, code: 'capability_required' });
    expect((await requireApiKey(v1(`/api/v1/sites/${SITE}/forms/contact/submissions`, editorToken), SITE)).ok).toBe(true);
  });

  // Astro routes the decoded path; the guard must refuse it the same way.
  it('refuses a closed v1 route reached through a percent-encoded path', async () => {
    const guard = await requireApiKey(v1(`/api/v1/sites/${SITE}/%73hares`, editorToken), SITE);
    expect(guard.ok).toBe(false);
  });

  it('GET /api/v1/sites lists the site with access, role and capabilities', async () => {
    const response = await run(listSites as Handler, v1('/api/v1/sites', editorToken, { org: null }));
    expect(response.status).toBe(200);
    const body = await response.json() as { sites: Array<Record<string, unknown>> };
    expect(body.sites).toEqual([expect.objectContaining({
      id: SITE, organization_id: OWNER, permission: 'write', access: 'site_member', site_role: 'editor', capabilities: ['publish', 'forms'],
    })]);
    expect(await personalSites(EDITOR.userId)).toEqual([expect.objectContaining({ siteId: SITE, accessOrgId: '', access: 'site_member' })]);
    // A token limited to other organizations does not list it.
    expect(await personalSites(EDITOR.userId, ['other-org'])).toEqual([]);
  });

  it('hosted MCP selection: the same grant becomes the capabilities list', async () => {
    const selected = await resolvePersonalSite(EDITOR.userId, OWNER, SITE);
    expect(selected).toMatchObject({ access: 'site_member', accessOrgId: '', permission: 'write', siteMember: { role: 'editor', capabilities: ['publish', 'forms'] }, design: false });
    expect([...siteCapabilities({ access: selected!.access, permission: selected!.permission, site_member: selected!.siteMember ?? null })]).toEqual(['publish', 'forms']);
    expect(await resolvePersonalSite(EDITOR.userId, OWNER, SIBLING)).toBeNull();
    expect(await resolvePersonalSite(EDITOR.userId, OWNER, SITE, ['other-org'])).toBeNull();
  });
});

describe('site people through /api/v1', () => {
  const member = (userId: string) => `/api/v1/sites/${SITE}/members/${userId}`;

  it('a viewer may leave, but not change or remove anyone; a read-only token cannot even leave', async () => {
    expect(await refusal(await run(v1DeleteMember as Handler, v1(member(VIEWER.userId), readOnlyToken, { method: 'DELETE' }), { siteId: SITE, userId: VIEWER.userId })))
      .toMatchObject({ status: 403 });
    expect(await refusal(await run(v1DeleteMember as Handler, v1(member(EDITOR.userId), viewerToken, { method: 'DELETE' }), { siteId: SITE, userId: EDITOR.userId })))
      .toEqual({ status: 403, code: 'site_member_permission' });
    expect((await run(v1PatchMember as Handler, v1(member(VIEWER.userId), viewerToken, { method: 'PATCH', body: { role: 'builder' } }), { siteId: SITE, userId: VIEWER.userId })).status)
      .toBe(403);
    expect(await refusal(await run(v1PatchMember as Handler, v1(member(EDITOR.userId), editorToken, { method: 'PATCH', body: { capabilities: ['dns'] } }), { siteId: SITE, userId: EDITOR.userId })))
      .toEqual({ status: 403, code: 'site_member_permission' });
    const left = await run(v1DeleteMember as Handler, v1(member(VIEWER.userId), viewerToken, { method: 'DELETE' }), { siteId: SITE, userId: VIEWER.userId });
    expect(left.status).toBe(200);
    expect((await auditEntries()).find(entry => entry.action === 'member_left')).toMatchObject({ via: 'api', actor: { kind: 'site_member', id: VIEWER.userId } });
    // The next request has no access.
    const after = await requireApiKey(v1(`/api/v1/sites/${SITE}/pages`, viewerToken), SITE);
    expect(!after.ok && after.response.status).toBe(404);
  });

  it('a site member can neither list nor invite people', async () => {
    expect(await refusal(await run(v1Members as Handler, v1(`/api/v1/sites/${SITE}/members`, editorToken), { siteId: SITE })))
      .toEqual({ status: 403, code: 'site_member_permission' });
    expect(await refusal(await run(v1Invite as Handler, v1(`/api/v1/sites/${SITE}/members/invites`, editorToken, { method: 'POST', body: { email: 'x@guest.example', send_email: false } }), { siteId: SITE })))
      .toEqual({ status: 403, code: 'site_member_permission' });
    expect((await run(v1Audit as Handler, v1(`/api/v1/sites/${SITE}/members/audit`, editorToken), { siteId: SITE })).status).toBe(403);
    expect((await run(v1OrgSiteMembers as Handler, v1('/api/v1/organization/site-members', editorToken))).status).toBe(403);
  });

  it('a site API key cannot manage people; an organization API key invites as org_key', async () => {
    const siteKey = (await createApiKey({ orgId: OWNER, siteId: SITE, name: 'site', createdBy: OWNER_USER.email })).token;
    expect(await refusal(await run(v1Invite as Handler, v1(`/api/v1/sites/${SITE}/members/invites`, siteKey, { method: 'POST', body: { email: 'x@guest.example', send_email: false } }), { siteId: SITE })))
      .toEqual({ status: 403, code: 'site_member_permission' });
    expect((await run(v1Members as Handler, v1(`/api/v1/sites/${SITE}/members`, siteKey), { siteId: SITE })).status).toBe(403);

    const { token: orgKey, key: { id: prefix } } = await createApiKey({ orgId: OWNER, siteId: null, name: 'org', createdBy: OWNER_USER.email });
    const created = await run(v1Invite as Handler, v1(`/api/v1/sites/${SITE}/members/invites`, orgKey, { method: 'POST', body: { email: 'new@guest.example', role: 'viewer', send_email: false } }), { siteId: SITE });
    expect(created.status).toBe(201);
    expect(await created.json()).toMatchObject({ mail: 'not_sent', invite: { email: 'new@guest.example', role: 'viewer', state: 'active' } });
    expect((await auditEntries()).find(entry => entry.action === 'invite_created' && entry.target_email === 'new@guest.example'))
      .toMatchObject({ via: 'api', actor: { kind: 'org_key', id: `api_key:${prefix}` } });
    const listed = await run(v1Members as Handler, v1(`/api/v1/sites/${SITE}/members`, orgKey), { siteId: SITE });
    expect(listed.status).toBe(200);
    expect(listed.headers.get('Cache-Control')).toBe('no-store');
    expect(((await listed.json()) as { members: unknown[] }).members).toHaveLength(3);
    const overview = await run(v1OrgSiteMembers as Handler, v1('/api/v1/organization/site-members', orgKey, { org: null }));
    expect(overview.status).toBe(200);
  });

  it('a personal connection of an organization owner acts as org_member', async () => {
    await rememberOrganization(OWNER_USER.userId, OWNER);
    const { token } = await createPersonalConnection(OWNER_USER.userId, 'Owner agent');
    const updated = await run(v1PatchMember as Handler, v1(member(EDITOR.userId), token, { method: 'PATCH', body: { role: 'builder' } }), { siteId: SITE, userId: EDITOR.userId });
    expect(updated.status).toBe(200);
    expect((await auditEntries()).find(entry => entry.action === 'member_updated'))
      .toMatchObject({ via: 'api', actor: { kind: 'org_member', id: OWNER_USER.userId }, after: { role: 'builder' } });
  });
});

describe('publishing through /api/v1', () => {
  const deploy = (token: string) => run(v1Deploy as Handler, v1(`/api/v1/sites/${SITE}/deploy`, token, { method: 'POST', body: {} }), { siteId: SITE });

  it('refuses a viewer without publish with capability_required, as the portal does', async () => {
    const response = await deploy(viewerToken);
    expect(await refusal(response)).toEqual({ status: 403, code: 'capability_required' });
    expect(await response.json()).toMatchObject({ capability: 'publish', details: { capability: 'publish' } });
  });

  it('refuses an editor without publish with capability_required', async () => {
    const plain = { userId: 'plain-user', email: 'plain@guest.example' };
    await addSiteMember(plain, 'editor', ['forms']);
    const token = (await createPersonalConnection(plain.userId, 'Agent')).token;
    const response = await deploy(token);
    expect(await refusal(response)).toEqual({ status: 403, code: 'capability_required' });
    expect(await response.json()).toMatchObject({ capability: 'publish', details: { capability: 'publish' } });
  });

  it('lets publish through the capability gate, even for a viewer (stops at publishing setup)', async () => {
    for (const token of [editorToken, publisherToken]) {
      const response = await deploy(token);
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ code: 'publishing_setup_required' });
    }
    const readOnlyPublisher = (await createPersonalConnection(PUBLISHER.userId, 'ro', 'api_token', { read_only: true })).token;
    expect((await deploy(readOnlyPublisher)).status).toBe(403);
  });
});

describe('share listing', () => {
  const RECIPIENT = 'recipient-org';
  const THIRD = 'third-org';
  beforeEach(async () => {
    const store = getStore();
    for (const org of [RECIPIENT, THIRD]) {
      await store.setDoc(paths.org(org), { name: org });
      await store.setDoc(`${paths.members(org)}/${org}-admin`, { role: 'admin', email: `admin@${org}.example` });
    }
    await writeShare({ id: 'share-recipient', site_id: SITE, owner_org_id: OWNER, shared_with_org_id: RECIPIENT, permission: 'admin', created_at: Date.now(), created_by: OWNER_USER.email });
    await writeShare({ id: 'share-third', site_id: SITE, owner_org_id: OWNER, shared_with_org_id: THIRD, permission: 'write', created_at: Date.now(), created_by: OWNER_USER.email });
  });
  const ids = async (response: Response) => ((await response.json()) as { shares: Array<{ id: string }> }).shares.map(share => share.id).sort();

  it('the session route lists every share for the owner and only its own for an admin share', async () => {
    const request = () => new Request(`https://portal.test/api/sites/${SITE}/shares`);
    mocks.session.mockResolvedValue({ ...OWNER_USER, orgId: OWNER });
    expect(await ids(await run(sessionShares as Handler, request(), { siteId: SITE }))).toEqual(['share-recipient', 'share-third']);
    mocks.session.mockResolvedValue({ userId: `${RECIPIENT}-admin`, email: `admin@${RECIPIENT}.example`, orgId: RECIPIENT });
    expect(await ids(await run(sessionShares as Handler, request(), { siteId: SITE }))).toEqual(['share-recipient']);
    mocks.session.mockResolvedValue({ userId: `${THIRD}-admin`, email: `admin@${THIRD}.example`, orgId: THIRD });
    expect((await run(sessionShares as Handler, request(), { siteId: SITE })).status).toBe(403);
  });

  it('v1 lists every share for the owner key and only its own for the recipient key', async () => {
    const ownerKey = (await createApiKey({ orgId: OWNER, siteId: null, name: 'owner', createdBy: OWNER_USER.email })).token;
    const recipientKey = (await createApiKey({ orgId: RECIPIENT, siteId: null, name: 'recipient', createdBy: `admin@${RECIPIENT}.example` })).token;
    const get = (token: string) => run(v1Shares as Handler, v1(`/api/v1/sites/${SITE}/shares`, token, { org: null }), { siteId: SITE });
    expect(await ids(await get(ownerKey))).toEqual(['share-recipient', 'share-third']);
    expect(await ids(await get(recipientKey))).toEqual(['share-recipient']);
  });
});
