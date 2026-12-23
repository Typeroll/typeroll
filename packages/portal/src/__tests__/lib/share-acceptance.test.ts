// A share is an offer: it grants nothing until an owner or administrator of
// the recipient organization accepts it, and the recipient can decline it.
// Shares stored before acceptance existed (no status) stay in effect.
// The dev session (org `default`, user `dev-user`) is the recipient here.

import { beforeEach, describe, expect, it } from 'vitest';
import { MAIN_VERSION_ID, paths } from '@typeroll/shared';
import type { Member, Organization, Site } from '@typeroll/shared';
import type { APIRoute } from 'astro';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';

const OWNER = 'owner-org';
const OTHER = 'other-owner';
const RECIPIENT = 'default';
const USER = 'dev-user';
const SITE = 'client-site';
const cookies = { get: () => undefined } as never;

async function store() {
  return (await import('../../lib/datastore')).getStore();
}

async function seedOwner(org: string, siteName: string) {
  const s = await store();
  await s.setDoc(paths.org(org), { name: `${org} <b>Ltd</b>`, slug: org, plan: 'free', created_at: new Date().toISOString() } satisfies Partial<Organization>);
  await s.setDoc(paths.site(org, SITE), { name: siteName, hosting_adapter: 'cloudflare', created_at: new Date().toISOString() } satisfies Partial<Site>);
  await s.setDoc(paths.version(org, SITE, MAIN_VERSION_ID), { name: 'Main', kind: 'main', created_at: new Date().toISOString(), robots_blocked: false });
}

async function offer(owner = OWNER, permission = 'write') {
  const { createSiteShare } = await import('../../lib/shares');
  const result = await createSiteShare({ ownerOrgId: owner, siteId: SITE, createdBy: 'owner-user', body: { org_id: RECIPIENT, permission } });
  if (!result.ok) throw new Error(result.error);
  return result.share;
}

async function setRole(role: Member['role']) {
  await (await store()).setDoc(`${paths.members(RECIPIENT)}/${USER}`, { email: 'dev@typeroll.local', role } satisfies Partial<Member>);
}

async function answer(shareId: string, action: unknown): Promise<Response> {
  const handler = (await import('../../pages/api/me/shared-sites/[shareId]')).POST as APIRoute;
  return handler({
    request: new Request('http://localhost/api/me/shared-sites/x', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action }) }),
    params: { shareId }, cookies, locals: {},
  } as never) as Promise<Response>;
}

async function sessionReaches(): Promise<boolean> {
  const { requireSiteAccess } = await import('../../lib/access');
  return (await requireSiteAccess(cookies, SITE)).ok;
}

async function orgToken() {
  const { createApiKey } = await import('../../lib/api-keys');
  return (await createApiKey({ orgId: RECIPIENT, siteId: null, name: 'org', createdBy: 'dev@typeroll.local' })).token;
}

async function keyReaches(token: string): Promise<boolean> {
  const { requireApiKey } = await import('../../lib/api-auth');
  return (await requireApiKey(new Request(`http://localhost/api/v1/sites/${SITE}/pages`, { headers: { authorization: `Bearer ${token}` } }), SITE)).ok;
}

async function listed() {
  const { GET } = await import('../../pages/api/me/shared-sites');
  const res = await (GET as APIRoute)({ cookies, request: new Request('http://localhost/api/me/shared-sites'), params: {}, locals: {} } as never) as Response;
  return res.json() as Promise<{ shared_sites: Array<{ site: { id: string } }>; pending_shares: Array<Record<string, unknown>> }>;
}

beforeEach(async () => {
  makeTmpFixtures();
  await resetDatastore();
  const s = await store();
  await s.setDoc(paths.org(RECIPIENT), { name: 'Recipient', slug: RECIPIENT, plan: 'free', created_at: new Date().toISOString() } satisfies Partial<Organization>);
  await setRole('owner');
  await seedOwner(OWNER, 'Client site');
});

describe('a share that has not been accepted', () => {
  it('is stored as pending and grants nothing anywhere', async () => {
    const share = await offer();
    expect(share.status).toBe('pending');
    const token = await orgToken();
    expect(await sessionReaches()).toBe(false);
    expect(await keyReaches(token)).toBe(false);
    const { listAllowedSites } = await import('../../lib/api-auth');
    expect(await listAllowedSites(RECIPIENT, null)).toEqual([]);
    const { hydrateSharedSites, listSharedWithOrg } = await import('../../lib/shares');
    expect(await hydrateSharedSites(RECIPIENT)).toEqual([]);
    expect(await listSharedWithOrg(RECIPIENT)).toEqual([]);
    const { personalSites, resolvePersonalSite } = await import('../../lib/personal-site-access');
    expect((await personalSites(USER)).filter((site) => site.siteId === SITE)).toEqual([]);
    expect(await resolvePersonalSite(USER, OWNER, SITE)).toBeNull();
  });

  it('is shown to the recipient with the sharing organization and site as stored text, and to the owner as pending', async () => {
    const share = await offer();
    const body = await listed();
    expect(body.shared_sites).toEqual([]);
    expect(body.pending_shares).toEqual([{
      id: share.id, site_id: SITE, site_name: 'Client site', owner_org_id: OWNER, owner_org_name: `${OWNER} <b>Ltd</b>`,
      permission: 'write', created_at: share.created_at,
    }]);
    const { listSharesForSite, withShareState } = await import('../../lib/shares');
    expect(withShareState(await listSharesForSite(OWNER, SITE)).map((entry) => entry.state)).toEqual(['pending']);
  });

  it('cannot be offered twice while it waits', async () => {
    await offer();
    const { createSiteShare } = await import('../../lib/shares');
    const again = await createSiteShare({ ownerOrgId: OWNER, siteId: SITE, createdBy: 'owner-user', body: { org_id: RECIPIENT } });
    expect(again).toMatchObject({ ok: false, status: 409 });
  });

  it('does not grant access through an index entry that says accepted while the owner\'s record is pending', async () => {
    const share = await offer();
    await (await store()).updateDoc(paths.sharesWithOrgEntry(RECIPIENT, share.id), { status: 'accepted' });
    expect(await sessionReaches()).toBe(false);
    expect(await keyReaches(await orgToken())).toBe(false);
  });
});

describe('accepting', () => {
  it('gives the organization the share\'s access and records who accepted', async () => {
    const share = await offer(OWNER, 'write');
    const res = await answer(share.id, 'accept');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ share: { id: share.id, site_id: SITE, owner_org_id: OWNER, permission: 'write', state: 'accepted' } });
    expect(await sessionReaches()).toBe(true);
    expect(await keyReaches(await orgToken())).toBe(true);
    const body = await listed();
    expect(body.pending_shares).toEqual([]);
    expect(body.shared_sites.map((entry) => entry.site.id)).toEqual([SITE]);
    expect(await (await store()).getDoc(paths.share(OWNER, SITE, share.id))).toMatchObject({ status: 'accepted', responded_by: USER, responded_at: expect.any(Number) });
  });

  it('is for owners and administrators of the recipient organization only', async () => {
    const share = await offer();
    await (await store()).updateDoc(paths.org(RECIPIENT), { roles_enforced: true });
    await setRole('editor');
    expect((await answer(share.id, 'accept')).status).toBe(403);
    expect((await answer(share.id, 'decline')).status).toBe(403);
    expect(await sessionReaches()).toBe(false);
    await setRole('admin');
    expect((await answer(share.id, 'accept')).status).toBe(200);
  });

  it('answers 404 for a share offered to another organization and 400 for an unknown action', async () => {
    const { writeShare } = await import('../../lib/shares');
    await writeShare({ id: 'elsewhere', site_id: SITE, owner_org_id: OWNER, shared_with_org_id: 'third-org', permission: 'admin', created_at: 1, created_by: 'owner-user', status: 'pending' });
    expect((await answer('elsewhere', 'accept')).status).toBe(404);
    expect((await answer('missing', 'accept')).status).toBe(404);
    expect((await answer('a/b', 'accept')).status).toBe(404);
    const share = await offer();
    expect((await answer(share.id, 'approve')).status).toBe(400);
    expect((await answer(share.id, 'accept')).status).toBe(200);
    expect((await answer(share.id, 'accept')).status).toBe(409);
  });

  it('works for a site id the organization already reaches elsewhere, and says how to open each', async () => {
    await seedOwner(OTHER, 'Same id elsewhere');
    const first = await offer(OWNER);
    const second = await offer(OTHER, 'admin');
    const plain = await answer(first.id, 'accept');
    expect(await plain.json()).not.toHaveProperty('same_site_id');
    const accepted = await answer(second.id, 'accept');
    expect(accepted.status).toBe(200);
    expect(await accepted.json()).toMatchObject({ share: { state: 'accepted' }, same_site_id: { organizations: [OWNER], message: expect.stringContaining(OTHER) } });
    const { requireSiteAccess } = await import('../../lib/access');
    const { withAccessRequest } = await import('../../lib/organization-access');
    const reach = (owner?: string) => withAccessRequest(
      new Request(`http://localhost/api/sites/${SITE}/pages`, { headers: owner ? { 'Typeroll-Organization': owner } : {} }), () => requireSiteAccess(cookies, SITE));
    const unnamed = await reach();
    expect(!unnamed.ok && unnamed.response.status).toBe(409);
    const named = await reach(OTHER);
    expect(named.ok && named.value.owner_org_id).toBe(OTHER);
  });

  it('says so when the organization has a site of its own with the same id', async () => {
    await (await store()).setDoc(paths.site(RECIPIENT, SITE), { name: 'Own', hosting_adapter: 'cloudflare', created_at: new Date().toISOString() } satisfies Partial<Site>);
    const share = await offer();
    const accepted = await answer(share.id, 'accept');
    expect(await accepted.json()).toMatchObject({ same_site_id: { organizations: [RECIPIENT], message: expect.stringContaining('your own Site') } });
  });

  it('is not held up by a leftover index entry of a share the owner ended', async () => {
    await seedOwner(OTHER, 'Same id elsewhere');
    const { writeShare } = await import('../../lib/shares');
    // The owner's record says revoked; the recipient's index entry was never removed.
    await writeShare({ id: 'leftover', site_id: SITE, owner_org_id: OTHER, shared_with_org_id: RECIPIENT, permission: 'admin', created_at: 1, created_by: 'owner-user' });
    await (await store()).updateDoc(paths.share(OTHER, SITE, 'leftover'), { revoked_at: Date.now() });
    const share = await offer();
    const accepted = await answer(share.id, 'accept');
    expect(accepted.status).toBe(200);
    expect(await accepted.json()).not.toHaveProperty('same_site_id');
    expect(await sessionReaches()).toBe(true);
  });

  it('cannot follow a withdrawn offer', async () => {
    const share = await offer();
    const { revokeShare } = await import('../../lib/shares');
    await revokeShare(OWNER, SITE, share.id);
    expect((await answer(share.id, 'accept')).status).toBe(404);
    expect(await sessionReaches()).toBe(false);
  });
});

describe('declining', () => {
  it('ends a pending share, shows it to the owner as declined and lets the owner offer again', async () => {
    const share = await offer();
    const res = await answer(share.id, 'decline');
    expect(res.status).toBe(200);
    expect((await res.json() as { share: { state: string } }).share.state).toBe('declined');
    expect((await listed()).pending_shares).toEqual([]);
    expect(await sessionReaches()).toBe(false);
    const { listSharesForSite, withShareState } = await import('../../lib/shares');
    expect(withShareState(await listSharesForSite(OWNER, SITE)).map((entry) => entry.state)).toEqual(['declined']);
    expect((await answer(share.id, 'accept')).status).toBe(404);
    expect((await offer()).status).toBe('pending');
  });

  it('clears a leftover index entry of a share that is already over', async () => {
    const { writeShare } = await import('../../lib/shares');
    await writeShare({ id: 'leftover', site_id: SITE, owner_org_id: OWNER, shared_with_org_id: RECIPIENT, permission: 'admin', created_at: 1, created_by: 'owner-user', status: 'pending' });
    await (await store()).updateDoc(paths.share(OWNER, SITE, 'leftover'), { revoked_at: Date.now() });
    await (await store()).setDoc(paths.sharesWithOrgEntry(RECIPIENT, 'orphan'), { site_id: SITE, owner_org_id: OWNER, shared_with_org_id: RECIPIENT, permission: 'admin', created_at: 1, created_by: 'x', status: 'pending' });
    expect((await answer('leftover', 'decline')).status).toBe(200);
    expect((await answer('orphan', 'accept')).status).toBe(404);
    const s = await store();
    expect(await s.getDoc(paths.sharesWithOrgEntry(RECIPIENT, 'leftover'))).toBeNull();
    expect(await s.getDoc(paths.sharesWithOrgEntry(RECIPIENT, 'orphan'))).toBeNull();
    expect((await answer('leftover', 'decline')).status).toBe(404);
    expect(await sessionReaches()).toBe(false);
  });

  it('ends an accepted share for the whole organization', async () => {
    const share = await offer(OWNER, 'admin');
    await answer(share.id, 'accept');
    const token = await orgToken();
    expect(await keyReaches(token)).toBe(true);
    expect((await answer(share.id, 'decline')).status).toBe(200);
    expect(await sessionReaches()).toBe(false);
    expect(await keyReaches(token)).toBe(false);
  });
});

describe('shares stored before acceptance existed', () => {
  it('stay in effect and are listed as accepted', async () => {
    const { writeShare, listSharesForSite, withShareState } = await import('../../lib/shares');
    await writeShare({ id: 'legacy', site_id: SITE, owner_org_id: OWNER, shared_with_org_id: RECIPIENT, permission: 'write', created_at: 1, created_by: 'owner-user' });
    expect(await sessionReaches()).toBe(true);
    expect(await keyReaches(await orgToken())).toBe(true);
    expect((await listed()).shared_sites.map((entry) => entry.site.id)).toEqual([SITE]);
    expect(withShareState(await listSharesForSite(OWNER, SITE)).map((entry) => entry.state)).toEqual(['accepted']);
    // The recipient can leave it.
    expect((await answer('legacy', 'decline')).status).toBe(200);
    expect(await sessionReaches()).toBe(false);
  });
});

describe('the public API for the recipient', () => {
  async function v1(method: 'GET' | 'POST', token: string, shareId?: string, body?: unknown): Promise<Response> {
    const request = new Request(`http://localhost/api/v1/organization/shared-sites${shareId ? `/${shareId}` : ''}`, {
      method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (shareId) return ((await import('../../pages/api/v1/organization/shared-sites/[shareId]')).POST as APIRoute)({ request, params: { shareId } } as never) as Promise<Response>;
    return ((await import('../../pages/api/v1/organization/shared-sites')).GET as APIRoute)({ request, params: {} } as never) as Promise<Response>;
  }

  it('lists pending shares and accepts one with an organization key', async () => {
    const share = await offer();
    const token = await orgToken();
    const before = await (await v1('GET', token)).json() as { shared_sites: unknown[]; pending_shares: Array<{ id: string }> };
    expect(before.shared_sites).toEqual([]);
    expect(before.pending_shares.map((entry) => entry.id)).toEqual([share.id]);
    const accepted = await v1('POST', token, share.id, { action: 'accept' });
    expect(accepted.status).toBe(200);
    const after = await (await v1('GET', token)).json() as { shared_sites: Array<{ site_id: string; owner_org_id: string }>; pending_shares: unknown[] };
    expect(after.pending_shares).toEqual([]);
    expect(after.shared_sites).toMatchObject([{ site_id: SITE, owner_org_id: OWNER, permission: 'write' }]);
    expect((await v1('POST', token, share.id, { action: 'decline' })).status).toBe(200);
    expect(await keyReaches(token)).toBe(false);
  });

  it('refuses a key bound to one site', async () => {
    const share = await offer();
    await (await store()).setDoc(paths.site(RECIPIENT, 'own-site'), { name: 'Own', hosting_adapter: 'cloudflare', created_at: new Date().toISOString() } satisfies Partial<Site>);
    const { createApiKey } = await import('../../lib/api-keys');
    const { token } = await createApiKey({ orgId: RECIPIENT, siteId: 'own-site', name: 'site', createdBy: 'dev@typeroll.local', createdByOrgId: RECIPIENT });
    expect((await v1('GET', token)).status).toBe(403);
    expect((await v1('POST', token, share.id, { action: 'accept' })).status).toBe(403);
    expect(await sessionReaches()).toBe(false);
  });
});
