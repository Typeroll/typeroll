// The authorization matrix of a site member in the portal: the site guards
// (requireSiteAccess, loadSiteContext), the session routes for the site's
// people, the organization-scoped routes a site member never reaches, form
// submissions behind `forms`, and publishing behind `publish`.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { paths } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';

const mocks = vi.hoisted(() => ({ session: vi.fn() }));
vi.mock('../../lib/auth', async (importOriginal) => ({ ...await importOriginal<typeof import('../../lib/auth')>(), getSession: mocks.session }));

import { getStore } from '../../lib/datastore';
import { loadSiteContext, requireSiteAccess } from '../../lib/access';
import { withAccessRequest } from '../../lib/organization-access';
import { canManageSiteDns, requireSiteCapability } from '../../lib/site-authority';
import { removeSiteMember } from '../../lib/site-members';
import { GET as listMembers } from '../../pages/api/sites/[siteId]/members/index';
import { PATCH as patchMember, DELETE as deleteMember } from '../../pages/api/sites/[siteId]/members/[userId]';
import { GET as memberAudit } from '../../pages/api/sites/[siteId]/members/audit';
import { POST as createInvite } from '../../pages/api/sites/[siteId]/members/invites/index';
import { DELETE as revokeInvite } from '../../pages/api/sites/[siteId]/members/invites/[inviteId]/index';
import { POST as acceptInvite } from '../../pages/api/site-invites/accept';
import { GET as listShares } from '../../pages/api/sites/[siteId]/shares/index';
import { GET as listApiKeys } from '../../pages/api/sites/[siteId]/api-keys/index';
import { POST as chat } from '../../pages/api/sites/[siteId]/chat/conversations/index';
import { GET as exportSite } from '../../pages/api/sites/[siteId]/export';
import { GET as deletion } from '../../pages/api/sites/[siteId]/deletion';
import { GET as apps } from '../../pages/api/sites/[siteId]/apps/index';
import { GET as extensions } from '../../pages/api/sites/[siteId]/extensions/index';
import { GET as integrations } from '../../pages/api/sites/[siteId]/integrations/index';
import { POST as startWorkflow } from '../../pages/api/sites/[siteId]/workflows/start';
import { GET as submissions } from '../../pages/api/sites/[siteId]/forms/[formId]/submissions';
import { POST as deploy } from '../../pages/api/sites/[siteId]/deploy';
import { GET as orgMembers } from '../../pages/api/orgs/[orgId]/members/index';
import { GET as orgSiteMembers } from '../../pages/api/orgs/[orgId]/site-members';
import {
  ADMIN_USER, EDITOR_USER, OWNER, OWNER_USER, SIBLING, SITE, addSiteMember, inviteIdOf, ref, seedOwner,
} from './site-members-fixtures';

type Handler = (context: never) => Promise<Response> | Response;
const cookies = { get: () => undefined, set: vi.fn(), delete: vi.fn() };

const PENDING = { userId: 'guest-user', email: 'guest@guest.example', orgId: undefined };
const WITH_ORG = { userId: 'other-user', email: 'other@guest.example', orgId: 'guest-org' };
const OWNER_SESSION = { ...OWNER_USER, orgId: OWNER };
const EDITOR_SESSION = { ...EDITOR_USER, orgId: OWNER };

function as(session: object | null) { mocks.session.mockResolvedValue(session); }

async function call(handler: Handler, pathname: string, params: Record<string, string>, init: { method?: string; body?: unknown } = {}): Promise<Response> {
  const request = new Request(`https://portal.test${pathname}`, {
    method: init.method ?? 'GET',
    ...(init.body !== undefined ? { body: JSON.stringify(init.body), headers: { 'Content-Type': 'application/json' } } : {}),
  });
  return withAccessRequest(request, async () => handler({ cookies, params, locals: { versionId: 'main' }, request } as never));
}
const guardAt = (pathname: string, siteId = SITE) =>
  withAccessRequest(new Request(`https://portal.test${pathname}`), () => requireSiteAccess(cookies as never, siteId, { versionId: 'main' }));
const refusal = async (response: Response) => ({ status: response.status, code: ((await response.clone().json().catch(() => ({}))) as { code?: string }).code });

beforeEach(async () => {
  vi.clearAllMocks();
  makeTmpFixtures();
  await resetDatastore();
  await seedOwner();
  const store = getStore();
  await store.setDoc(paths.org('guest-org'), { name: 'Guest Org', roles_enforced: true });
  await store.setDoc(`${paths.members('guest-org')}/${WITH_ORG.userId}`, { role: 'owner', email: WITH_ORG.email });
  await addSiteMember(PENDING, 'viewer');
  await addSiteMember(WITH_ORG, 'editor', ['publish', 'forms']);
});
afterEach(() => { vi.restoreAllMocks(); });

describe('requireSiteAccess and loadSiteContext for site members', () => {
  it('an organization-less person reaches the invited site as a viewer, and nothing else', async () => {
    as(PENDING);
    const guard = await guardAt(`/api/sites/${SITE}/pages`);
    expect(guard.ok).toBe(true);
    if (!guard.ok) return;
    expect(guard.value).toMatchObject({
      access: 'site_member', permission: 'read', design: false, is_owner: false, owner_org_id: OWNER,
      site_member: { role: 'viewer', capabilities: [] }, role: undefined,
    });
    expect(guard.value.session.orgId).toBeUndefined();
    expect(guard.value.site.id).toBe(SITE);
    // Another site of the same organization, or one that does not exist: no site member there.
    for (const siteId of [SIBLING, 'missing']) {
      const other = await guardAt(`/api/sites/${siteId}/pages`, siteId);
      expect(other.ok).toBe(false);
      if (!other.ok) expect(other.response.status).toBe(403);
    }
  });

  it('a person with their own organization reaches the invited site with their grant, and gets 404 for the sibling', async () => {
    as(WITH_ORG);
    const guard = await guardAt(`/api/sites/${SITE}/pages`);
    expect(guard.ok && guard.value).toMatchObject({
      access: 'site_member', permission: 'write', design: false, is_owner: false, owner_org_id: OWNER,
      site_member: { role: 'editor', capabilities: ['publish', 'forms'] },
    });
    expect(guard.ok && guard.value.session.orgId).toBe('guest-org');
    const sibling = await guardAt(`/api/sites/${SIBLING}/pages`, SIBLING);
    expect(!sibling.ok && sibling.response.status).toBe(404);
  });

  it('a builder designs', async () => {
    as({ userId: 'builder-user', email: 'builder@guest.example', orgId: undefined });
    await addSiteMember({ userId: 'builder-user', email: 'builder@guest.example' }, 'builder');
    const guard = await guardAt(`/api/sites/${SITE}/styles`);
    expect(guard.ok && [guard.value.permission, guard.value.design]).toEqual(['write', true]);
  });

  it('fails closed for a site member outside a request scope, but not for the owning organization', async () => {
    as(PENDING);
    const guard = await requireSiteAccess(cookies as never, SITE, { versionId: 'main' });
    expect(!guard.ok && await refusal(guard.response)).toEqual({ status: 403, code: 'site_member_not_allowed' });
    as(OWNER_SESSION);
    const owner = await requireSiteAccess(cookies as never, SITE, { versionId: 'main' });
    expect(owner.ok && owner.value).toMatchObject({ access: 'organization', is_owner: true, permission: 'admin', site_member: null });
  });

  it('loadSiteContext renders the site, sends closed pages back to the site, and other sites away', async () => {
    const load = (pathname: string, siteId: string) =>
      withAccessRequest(new Request(`https://portal.test${pathname}`), () => loadSiteContext({ cookies: cookies as never, params: { siteId }, locals: { versionId: 'main' } as never }));
    as(PENDING);
    expect(await load(`/app/sites/${SITE}`, SITE)).toMatchObject({ access: 'site_member', owner_org_id: OWNER, is_owner: false });
    expect(await load(`/app/sites/${SITE}/pages/home`, SITE)).toMatchObject({ access: 'site_member' });
    for (const closed of ['ai', 'workflows', 'settings/sharing', 'settings/api-keys', 'extensions']) {
      expect(await load(`/app/sites/${SITE}/${closed}`, SITE), closed).toEqual({ redirect: `/app/sites/${SITE}` });
    }
    expect(await load(`/app/sites/${SIBLING}`, SIBLING)).toEqual({ redirect: '/onboarding' });
    as(WITH_ORG);
    expect(await load(`/app/sites/${SIBLING}`, SIBLING)).toEqual({ redirect: `/app?site_unavailable=${SIBLING}` });
  });

  it('removing the membership ends access on the next request', async () => {
    as(WITH_ORG);
    expect((await guardAt(`/api/sites/${SITE}/pages`)).ok).toBe(true);
    await removeSiteMember({ ref, actor: { kind: 'org_member', userId: OWNER_USER.userId, role: 'owner' }, via: 'portal', userId: WITH_ORG.userId });
    const after = await guardAt(`/api/sites/${SITE}/pages`);
    expect(!after.ok && after.response.status).toBe(404);
  });

  it('DNS follows the dns capability for site members and admin permission for everyone else', async () => {
    as(WITH_ORG);
    const member = await guardAt(`/api/sites/${SITE}/domain`);
    expect(member.ok && canManageSiteDns(member.value)).toBe(false);
    as({ userId: 'dns-user', email: 'dns@guest.example', orgId: undefined });
    await addSiteMember({ userId: 'dns-user', email: 'dns@guest.example' }, 'viewer', ['dns']);
    const dns = await guardAt(`/api/sites/${SITE}/domain`);
    expect(dns.ok && canManageSiteDns(dns.value)).toBe(true);
    as(OWNER_SESSION);
    const owner = await guardAt(`/api/sites/${SITE}/domain`);
    expect(owner.ok && canManageSiteDns(owner.value)).toBe(true);
    as(EDITOR_SESSION);
    const editor = await guardAt(`/api/sites/${SITE}/domain`);
    expect(editor.ok && canManageSiteDns(editor.value)).toBe(false);
  });
});

describe('organization surfaces stay closed to site members', () => {
  const closed: Array<[string, Handler, string, string?]> = [
    ['shares', listShares as Handler, 'shares'],
    ['api-keys', listApiKeys as Handler, 'api-keys'],
    ['chat', chat as Handler, 'chat/conversations', 'POST'],
    ['export', exportSite as Handler, 'export'],
    ['deletion', deletion as Handler, 'deletion'],
    ['apps', apps as Handler, 'apps'],
    ['extensions', extensions as Handler, 'extensions'],
    ['integrations', integrations as Handler, 'integrations'],
    ['workflows', startWorkflow as Handler, 'workflows/start', 'POST'],
    ['members audit', memberAudit as Handler, 'members/audit'],
  ];

  for (const session of [PENDING, WITH_ORG]) {
    it(`refuses ${session.orgId ? 'a person with an organization' : 'an organization-less person'} on every closed route`, async () => {
      as(session);
      for (const [name, handler, rest, method] of closed) {
        const response = await call(handler, `/api/sites/${SITE}/${rest}`, { siteId: SITE }, method ? { method, body: {} } : {});
        expect(await refusal(response), name).toEqual({ status: 403, code: 'site_member_not_allowed' });
      }
      // The v1 equivalents are refused by the same rule.
      for (const rest of ['shares', 'api-keys', 'workflows', 'chat', 'chat/conversations', 'chat/film-uploads', 'apps', 'extensions', 'integrations', 'export', 'deletion']) {
        const guard = await guardAt(`/api/v1/sites/${SITE}/${rest}`);
        expect(!guard.ok && (await refusal(guard.response)).code, rest).toBe('site_member_not_allowed');
      }
    });
  }

  // Astro routes the decoded path; the guard must refuse it the same way.
  it('refuses a closed route reached through a percent-encoded path', async () => {
    as(WITH_ORG);
    const guard = await guardAt(`/api/sites/${SITE}/%63hat`);
    expect(guard.ok).toBe(false);
  });

  it('refuses the organization member routes', async () => {
    as(PENDING);
    for (const handler of [orgMembers, orgSiteMembers] as Handler[]) {
      expect((await call(handler, `/api/orgs/${OWNER}/members`, { orgId: OWNER })).status).toBe(403);
    }
    as(WITH_ORG);
    for (const handler of [orgMembers, orgSiteMembers] as Handler[]) {
      expect((await call(handler, `/api/orgs/${OWNER}/members`, { orgId: OWNER })).status).toBe(404);
    }
    as(OWNER_SESSION);
    const overview = await call(orgSiteMembers as Handler, `/api/orgs/${OWNER}/site-members`, { orgId: OWNER });
    expect(overview.status).toBe(200);
    expect(overview.headers.get('Cache-Control')).toBe('no-store');
    expect(((await overview.json()) as { people: Array<{ user_id: string }> }).people.map(person => person.user_id).sort()).toEqual([WITH_ORG.userId, PENDING.userId].sort());
    as(EDITOR_SESSION);
    expect((await call(orgSiteMembers as Handler, `/api/orgs/${OWNER}/site-members`, { orgId: OWNER })).status).toBe(403);
  });
});

describe('the site people routes', () => {
  it('lists people for owners and administrators only', async () => {
    as(OWNER_SESSION);
    const listed = await call(listMembers as Handler, `/api/sites/${SITE}/members`, { siteId: SITE });
    expect(listed.status).toBe(200);
    expect(((await listed.json()) as { members: unknown[] }).members).toHaveLength(2);
    as({ ...ADMIN_USER, orgId: OWNER });
    expect((await call(listMembers as Handler, `/api/sites/${SITE}/members`, { siteId: SITE })).status).toBe(200);
    as(EDITOR_SESSION);
    expect(await refusal(await call(listMembers as Handler, `/api/sites/${SITE}/members`, { siteId: SITE }))).toEqual({ status: 403, code: 'site_member_permission' });
    as(WITH_ORG);
    expect(await refusal(await call(listMembers as Handler, `/api/sites/${SITE}/members`, { siteId: SITE }))).toEqual({ status: 403, code: 'site_member_permission' });
  });

  it('a site member cannot invite or change anyone, but may leave', async () => {
    as(WITH_ORG);
    expect(await refusal(await call(createInvite as Handler, `/api/sites/${SITE}/members/invites`, { siteId: SITE }, { method: 'POST', body: { email: 'x@guest.example', send_email: false } })))
      .toEqual({ status: 403, code: 'site_member_permission' });
    expect(await refusal(await call(patchMember as Handler, `/api/sites/${SITE}/members/${WITH_ORG.userId}`, { siteId: SITE, userId: WITH_ORG.userId }, { method: 'PATCH', body: { capabilities: ['publish', 'dns', 'forms'] } })))
      .toEqual({ status: 403, code: 'site_member_permission' });
    expect(await refusal(await call(deleteMember as Handler, `/api/sites/${SITE}/members/${PENDING.userId}`, { siteId: SITE, userId: PENDING.userId }, { method: 'DELETE' })))
      .toEqual({ status: 403, code: 'site_member_permission' });
    // A viewer leaves too.
    as(PENDING);
    const left = await call(deleteMember as Handler, `/api/sites/${SITE}/members/${PENDING.userId}`, { siteId: SITE, userId: PENDING.userId }, { method: 'DELETE' });
    expect(left.status).toBe(200);
    expect(await left.json()).toEqual({ removed: true, user_id: PENDING.userId });
    expect((await guardAt(`/api/sites/${SITE}/pages`)).ok).toBe(false);
  });

  it('an owner invites, changes and revokes through the session routes; an editor of the organization cannot', async () => {
    as(EDITOR_SESSION);
    expect(await refusal(await call(createInvite as Handler, `/api/sites/${SITE}/members/invites`, { siteId: SITE }, { method: 'POST', body: { email: 'x@guest.example', send_email: false } })))
      .toEqual({ status: 403, code: 'site_member_permission' });
    as(OWNER_SESSION);
    const created = await call(createInvite as Handler, `/api/sites/${SITE}/members/invites`, { siteId: SITE }, { method: 'POST', body: { email: 'new@guest.example', role: 'viewer', send_email: false } });
    expect(created.status).toBe(201);
    const body = await created.json() as { invite_url: string; mail: string };
    expect(body.mail).toBe('not_sent');
    const patched = await call(patchMember as Handler, `/api/sites/${SITE}/members/${WITH_ORG.userId}`, { siteId: SITE, userId: WITH_ORG.userId }, { method: 'PATCH', body: { role: 'builder' } });
    expect(patched.status).toBe(200);
    expect(await refusal(await call(patchMember as Handler, `/api/sites/${SITE}/members/${WITH_ORG.userId}`, { siteId: SITE, userId: WITH_ORG.userId }, { method: 'PATCH', body: { role: 'owner' } })))
      .toEqual({ status: 400, code: 'invalid_role' });
    const inviteId = inviteIdOf(body.invite_url);
    expect((await call(revokeInvite as Handler, `/api/sites/${SITE}/members/invites/${inviteId}`, { siteId: SITE, inviteId }, { method: 'DELETE' })).status).toBe(200);
  });

  it('accepts an invite through the session route with a whole link', async () => {
    as(OWNER_SESSION);
    const created = await call(createInvite as Handler, `/api/sites/${SITE}/members/invites`, { siteId: SITE }, { method: 'POST', body: { email: 'third@guest.example', send_email: false } });
    const { invite_url } = await created.json() as { invite_url: string };
    as({ userId: 'third-user', email: 'someone-else@guest.example', orgId: undefined });
    expect(await refusal(await call(acceptInvite as Handler, '/api/site-invites/accept', {}, { method: 'POST', body: { token: `https://portal.example${invite_url}` } })))
      .toEqual({ status: 403, code: 'invite_email_mismatch' });
    as({ userId: 'third-user', email: 'third@guest.example', orgId: undefined });
    const accepted = await call(acceptInvite as Handler, '/api/site-invites/accept', {}, { method: 'POST', body: { token: `https://portal.example${invite_url}` } });
    expect(await accepted.json()).toEqual({ ok: true, org_id: OWNER, site_id: SITE, url: `/app/sites/${SITE}` });
    expect(await refusal(await call(acceptInvite as Handler, '/api/site-invites/accept', {}, { method: 'POST', body: {} }))).toEqual({ status: 400, code: 'invite_invalid' });
    as(null);
    expect((await call(acceptInvite as Handler, '/api/site-invites/accept', {}, { method: 'POST', body: { token: 'x' } })).status).toBe(401);
  });
});

describe('form submissions need the forms capability', () => {
  it('refuses without forms and lets a holder through to the route', async () => {
    as(PENDING);
    expect(await refusal(await call(submissions as Handler, `/api/sites/${SITE}/forms/contact/submissions`, { siteId: SITE, formId: 'contact' })))
      .toEqual({ status: 403, code: 'capability_required' });
    as(WITH_ORG);
    const allowed = await call(submissions as Handler, `/api/sites/${SITE}/forms/contact/submissions`, { siteId: SITE, formId: 'contact' });
    // Past the guard: the form does not exist, so the route itself answers 404.
    expect(allowed.status).toBe(404);
    expect(await allowed.json()).toMatchObject({ error: 'Form not found' });
    // An organization editor keeps today's access to form submissions.
    as(EDITOR_SESSION);
    expect((await call(submissions as Handler, `/api/sites/${SITE}/forms/contact/submissions`, { siteId: SITE, formId: 'contact' })).status).toBe(404);
  });
});

describe('publishing needs the publish capability', () => {
  it('refuses a viewer without publish on the portal deploy route', async () => {
    as(PENDING);
    const response = await call(deploy as Handler, `/api/sites/${SITE}/deploy`, { siteId: SITE }, { method: 'POST', body: {} });
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: 'capability_required', capability: 'publish' });
  });

  it('lets an editor with publish past the capability gate (stops at publishing setup)', async () => {
    as(WITH_ORG);
    const response = await call(deploy as Handler, `/api/sites/${SITE}/deploy`, { siteId: SITE }, { method: 'POST', body: {} });
    const body = await response.json() as { code?: string };
    expect(body.code).not.toBe('capability_required');
    expect(response.status).not.toBe(403);
    expect(response.status).toBe(409);
    expect(body.code).toBe('publishing_setup_required');
  });

  it('keeps the archive rule for a publish capability', async () => {
    as(WITH_ORG);
    const guard = await guardAt(`/api/sites/${SITE}/deploy`);
    if (!guard.ok) throw new Error('expected access');
    expect(requireSiteCapability(guard.value, 'publish').ok).toBe(true);
    expect(requireSiteCapability(guard.value, 'dns').ok).toBe(false);
    const archived = requireSiteCapability({ ...guard.value, site: { ...guard.value.site, lifecycle: { status: 'archived' } } as never }, 'publish', { write: true });
    expect(!archived.ok && archived.response.status).toBe(409);
  });
});
