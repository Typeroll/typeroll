// A cross-org share, however privileged, must not let its recipient mint
// credentials stored under the owner, share the site further, or keep access
// after the share ends. The dev session (org `default`) is the recipient here.

import { beforeEach, describe, expect, it } from 'vitest';
import { MAIN_VERSION_ID, paths } from '@typeroll/shared';
import type { Member, Organization, SharePermission, Site, SiteApiKey } from '@typeroll/shared';
import type { APIRoute } from 'astro';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';

const OWNER = 'owner-org';
const RECIPIENT = 'default'; // dev session organization
const THIRD = 'third-org';
const SITE = 'shared-site';
const cookies = { get: () => undefined } as never;

async function store() {
  return (await import('../../lib/datastore')).getStore();
}

async function seed(permission: SharePermission = 'admin') {
  const s = await store();
  await s.setDoc(paths.site(OWNER, SITE), { name: 'Shared', hosting_adapter: 'cloudflare', created_at: new Date().toISOString() } satisfies Partial<Site>);
  await s.setDoc(paths.version(OWNER, SITE, MAIN_VERSION_ID), { name: 'Main', kind: 'main', created_at: new Date().toISOString(), robots_blocked: false });
  for (const org of [OWNER, RECIPIENT, THIRD]) {
    await s.setDoc(paths.org(org), { name: org, slug: org, plan: 'free', created_at: new Date().toISOString() } satisfies Partial<Organization>);
  }
  await s.setDoc(`${paths.members(OWNER)}/owner-user`, { email: 'owner@owner.example', role: 'owner' } satisfies Partial<Member>);
  await s.setDoc(`${paths.members(RECIPIENT)}/dev-user`, { email: 'dev@typeroll.local', role: 'owner' } satisfies Partial<Member>);
  const { writeShare } = await import('../../lib/shares');
  await writeShare({ id: 'share-1', site_id: SITE, owner_org_id: OWNER, shared_with_org_id: RECIPIENT, permission, created_at: Date.now(), created_by: 'owner-user' });
}

async function call(mod: Promise<Record<string, unknown>>, method: string, params: Record<string, string>, body?: unknown, url = 'http://localhost/api'): Promise<Response> {
  const handler = (await mod)[method] as APIRoute;
  return handler({
    request: new Request(url, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }),
    params, cookies, locals: {},
  } as never) as Promise<Response>;
}

beforeEach(async () => {
  makeTmpFixtures();
  await resetDatastore();
});

describe('share recipients (session)', () => {
  it('cannot mint a site API key on the shared site', async () => {
    await seed('admin');
    const res = await call(import('../../pages/api/sites/[siteId]/api-keys/index'), 'POST', { siteId: SITE }, { name: 'mine' });
    expect(res.status).toBe(403);
    expect(await (await store()).listDocs(paths.apiKeys(OWNER, SITE))).toHaveLength(0);
  });

  it('cannot share the site further or change its shares', async () => {
    await seed('admin');
    const created = await call(import('../../pages/api/sites/[siteId]/shares/index'), 'POST', { siteId: SITE }, { org_id: THIRD, permission: 'admin' });
    expect(created.status).toBe(403);
    const patched = await call(import('../../pages/api/sites/[siteId]/shares/[shareId]'), 'PATCH', { siteId: SITE, shareId: 'share-1' }, { permission: 'read' });
    expect(patched.status).toBe(403);
    const revoked = await call(import('../../pages/api/sites/[siteId]/shares/[shareId]'), 'DELETE', { siteId: SITE, shareId: 'share-1' });
    expect(revoked.status).toBe(403);
    expect((await (await store()).listDocs(paths.shares(OWNER, SITE))).map((share) => share.id)).toEqual(['share-1']);
  });

  it('cannot issue an Extension installation credential', async () => {
    await seed('admin');
    const res = await call(import('../../pages/api/sites/[siteId]/extensions/[installationId]/rotate-credential'), 'POST', { siteId: SITE, installationId: 'inst_any' }, {});
    expect(res.status).toBe(403);
  });

  it('lists key metadata only with admin permission', async () => {
    await seed('write');
    const res = await call(import('../../pages/api/sites/[siteId]/api-keys/index'), 'GET', { siteId: SITE });
    expect(res.status).toBe(403);
  });
});

describe('share recipients (API)', () => {
  async function orgKey(org: string) {
    const { createApiKey } = await import('../../lib/api-keys');
    return (await createApiKey({ orgId: org, siteId: null, name: org, createdBy: `admin@${org}.example` })).token;
  }

  it('cannot share the site further with an organization key', async () => {
    await seed('admin');
    const token = await orgKey(RECIPIENT);
    const handler = (await import('../../pages/api/v1/sites/[siteId]/shares/index')).POST as APIRoute;
    const res = await handler({
      request: new Request(`http://localhost/api/v1/sites/${SITE}/shares`, {
        method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ org_id: THIRD, permission: 'admin' }),
      }),
      params: { siteId: SITE },
    } as never) as Response;
    expect(res.status).toBe(403);
  });

  it('does not reach the site through a stale share index entry', async () => {
    await seed('admin');
    const s = await store();
    // A half-written revoke: the canonical record says revoked, the index
    // entry was never removed.
    await s.updateDoc(paths.share(OWNER, SITE, 'share-1'), { revoked_at: Date.now() });
    const token = await orgKey(RECIPIENT);
    const { requireApiKey, listAllowedSites } = await import('../../lib/api-auth');
    const res = await requireApiKey(new Request(`http://localhost/api/v1/sites/${SITE}/pages`, { headers: { authorization: `Bearer ${token}` } }), SITE);
    expect(res.ok).toBe(false);
    expect(await listAllowedSites(RECIPIENT, null)).toEqual([]);
  });

  it('uses the canonical share permission, not the index copy', async () => {
    await seed('read');
    const s = await store();
    await s.updateDoc(paths.sharesWithOrgEntry(RECIPIENT, 'share-1'), { permission: 'admin' });
    const token = await orgKey(RECIPIENT);
    const { requireApiKey } = await import('../../lib/api-auth');
    const res = await requireApiKey(new Request(`http://localhost/api/v1/sites/${SITE}/pages`, { headers: { authorization: `Bearer ${token}` } }), SITE);
    expect(res.ok && res.value.permission).toBe('read');
  });
});

describe('site keys minted through a share before minting was owner-only', () => {
  // Such a key carries no minting organization; only its creator's email.
  async function legacyKey(createdBy: string) {
    const { createApiKey } = await import('../../lib/api-keys');
    const { token, key } = await createApiKey({ orgId: OWNER, siteId: SITE, name: 'legacy', createdBy });
    const s = await store();
    const doc = await s.getDoc<SiteApiKey & { created_by_org_id?: string }>(paths.apiKey(OWNER, SITE, key.id));
    const { created_by_org_id: _drop, id: _id, ...rest } = doc!;
    await s.setDoc(paths.apiKey(OWNER, SITE, key.id), rest);
    return { token, prefix: key.id };
  }

  async function archive(token: string): Promise<Response> {
    const handler = (await import('../../pages/api/v1/sites/[siteId]/lifecycle')).POST as APIRoute;
    return handler({
      request: new Request(`http://localhost/api/v1/sites/${SITE}/lifecycle`, {
        method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'archive' }),
      }),
      params: { siteId: SITE },
    } as never) as Response;
  }

  it('cannot change the site lifecycle; an owner member\'s legacy key still can', async () => {
    await seed('admin');
    const recipientKey = await legacyKey('dev@typeroll.local');
    expect((await archive(recipientKey.token)).status).toBe(403);
    const ownerKey = await legacyKey('Owner@Owner.example');
    expect((await archive(ownerKey.token)).status).toBe(200);
  });

  it('is revoked when the share is revoked or lowered below admin', async () => {
    await seed('admin');
    const recipientKey = await legacyKey('dev@typeroll.local');
    const ownerKey = await legacyKey('owner@owner.example');
    const { updateShare, revokeShare } = await import('../../lib/shares');
    const { verifyApiToken } = await import('../../lib/api-keys');
    await updateShare(OWNER, SITE, 'share-1', { label: 'renamed' });
    expect(await verifyApiToken(recipientKey.token)).not.toBeNull();
    await updateShare(OWNER, SITE, 'share-1', { permission: 'write' });
    expect(await verifyApiToken(recipientKey.token)).toBeNull();
    expect(await verifyApiToken(ownerKey.token)).not.toBeNull();

    const another = await legacyKey('dev@typeroll.local');
    await updateShare(OWNER, SITE, 'share-1', { permission: 'admin' });
    await revokeShare(OWNER, SITE, 'share-1');
    expect(await verifyApiToken(another.token)).toBeNull();
    expect(await verifyApiToken(ownerKey.token)).not.toBeNull();
  });
});

describe('share recipients and owner-organization data', () => {
  async function ownerSiteKey() {
    const { createApiKey } = await import('../../lib/api-keys');
    const { key } = await createApiKey({ orgId: OWNER, siteId: SITE, name: 'owner', createdBy: 'owner@owner.example', createdByOrgId: OWNER });
    await (await store()).updateDoc(paths.apiKey(OWNER, SITE, key.id), { last_used_ip: '192.0.2.10' });
    return key.id;
  }

  async function seedSecondGroup() {
    await (await store()).setDoc(`${paths.org(OWNER)}/hosting_groups/group-two`, {
      name: 'Second', revision: 'r1', sites_domain: 'second.example', dns_mode: 'automatic',
    });
  }

  async function bearerCall(mod: Promise<Record<string, unknown>>, method: string, params: Record<string, string>, token: string): Promise<Response> {
    const handler = (await mod)[method] as APIRoute;
    return handler({
      request: new Request(`http://localhost/api/v1/sites/${SITE}`, { method, headers: { authorization: `Bearer ${token}` } }),
      params,
    } as never) as Promise<Response>;
  }

  async function orgKey(org: string) {
    const { createApiKey } = await import('../../lib/api-keys');
    return (await createApiKey({ orgId: org, siteId: null, name: org, createdBy: `admin@${org}.example` })).token;
  }

  it('lists site keys without creator and last address, and cannot revoke owner keys (session)', async () => {
    await seed('admin');
    const ownerKeyId = await ownerSiteKey();
    const listed = await call(import('../../pages/api/sites/[siteId]/api-keys/index'), 'GET', { siteId: SITE });
    expect(listed.status).toBe(200);
    const [key] = (await listed.json() as { keys: Array<Record<string, unknown>> }).keys;
    expect(key).toMatchObject({ id: ownerKeyId, name: 'owner' });
    expect(key).not.toHaveProperty('created_by');
    expect(key).not.toHaveProperty('last_used_ip');

    const revoked = await call(import('../../pages/api/sites/[siteId]/api-keys/[prefix]'), 'DELETE', { siteId: SITE, prefix: ownerKeyId });
    expect(revoked.status).toBe(403);
    expect((await (await store()).getDoc<SiteApiKey>(paths.apiKey(OWNER, SITE, ownerKeyId)))?.revoked_at).toBeUndefined();
  });

  it('lists site keys without creator and last address, and cannot revoke owner keys (API)', async () => {
    await seed('admin');
    const ownerKeyId = await ownerSiteKey();
    const token = await orgKey(RECIPIENT);
    const listed = await bearerCall(import('../../pages/api/v1/sites/[siteId]/api-keys/index'), 'GET', { siteId: SITE }, token);
    expect(listed.status).toBe(200);
    const [key] = (await listed.json() as { keys: Array<Record<string, unknown>> }).keys;
    expect(key).toMatchObject({ id: ownerKeyId });
    expect(key).not.toHaveProperty('created_by');
    expect(key).not.toHaveProperty('last_used_ip');

    const revoked = await bearerCall(import('../../pages/api/v1/sites/[siteId]/api-keys/[prefix]'), 'DELETE', { siteId: SITE, prefix: ownerKeyId }, token);
    expect(revoked.status).toBe(403);
    expect((await (await store()).getDoc<SiteApiKey>(paths.apiKey(OWNER, SITE, ownerKeyId)))?.revoked_at).toBeUndefined();
  });

  it('can still revoke a key created outside the owning organization', async () => {
    await seed('admin');
    const { createApiKey } = await import('../../lib/api-keys');
    const { key } = await createApiKey({ orgId: OWNER, siteId: SITE, name: 'minted via share', createdBy: 'dev@typeroll.local', createdByOrgId: RECIPIENT });
    const revoked = await bearerCall(import('../../pages/api/v1/sites/[siteId]/api-keys/[prefix]'), 'DELETE', { siteId: SITE, prefix: key.id }, await orgKey(RECIPIENT));
    expect(revoked.status).toBe(200);
  });

  it('owner callers keep the full key metadata', async () => {
    await seed('admin');
    const ownerKeyId = await ownerSiteKey();
    const listed = await bearerCall(import('../../pages/api/v1/sites/[siteId]/api-keys/index'), 'GET', { siteId: SITE }, await orgKey(OWNER));
    const keys = (await listed.json() as { keys: Array<Record<string, unknown>> }).keys;
    expect(keys.find((key) => key.id === ownerKeyId)).toMatchObject({ created_by: 'owner@owner.example', last_used_ip: '192.0.2.10' });
  });

  it('see only the assigned Hosting Group (session and API)', async () => {
    await seed('admin');
    await seedSecondGroup();
    const session = await call(import('../../pages/api/sites/[siteId]/publishing/hosting-group'), 'GET', { siteId: SITE });
    expect(session.status).toBe(200);
    const sessionBody = await session.json() as { selected: { id: string }; groups: Array<{ id: string }> };
    expect(sessionBody.selected.id).toBe('default');
    expect(sessionBody.groups.map((group) => group.id)).toEqual(['default']);

    const route = import('../../pages/api/v1/sites/[siteId]/publishing/hosting-group');
    const recipient = await bearerCall(route, 'GET', { siteId: SITE }, await orgKey(RECIPIENT));
    expect((await recipient.json() as { groups: Array<{ id: string }> }).groups.map((group) => group.id)).toEqual(['default']);
    const owner = await bearerCall(route, 'GET', { siteId: SITE }, await orgKey(OWNER));
    expect((await owner.json() as { groups: Array<{ id: string }> }).groups.map((group) => group.id)).toEqual(['default', 'group-two']);
  });

  it('cannot share the site or change shares with a site key minted through the share', async () => {
    await seed('admin');
    const { createApiKey } = await import('../../lib/api-keys');
    const recipientMinted = (await createApiKey({ orgId: OWNER, siteId: SITE, name: 'via share', createdBy: 'dev@typeroll.local', createdByOrgId: RECIPIENT })).token;
    const ownerMinted = (await createApiKey({ orgId: OWNER, siteId: SITE, name: 'owner', createdBy: 'owner@owner.example', createdByOrgId: OWNER })).token;
    const share = (token: string, method: 'POST' | 'PATCH' | 'DELETE') => {
      const mod = method === 'POST'
        ? import('../../pages/api/v1/sites/[siteId]/shares/index')
        : import('../../pages/api/v1/sites/[siteId]/shares/[shareId]');
      return mod.then(async (m) => (m as Record<string, APIRoute>)[method]({
        request: new Request(`http://localhost/api/v1/sites/${SITE}/shares`, {
          method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
          body: method === 'DELETE' ? undefined : JSON.stringify(method === 'POST' ? { org_id: THIRD, permission: 'read' } : { permission: 'read' }),
        }),
        params: { siteId: SITE, shareId: 'share-1' },
      } as never) as Promise<Response>);
    };
    for (const method of ['POST', 'PATCH', 'DELETE'] as const) expect((await share(recipientMinted, method)).status).toBe(403);
    expect((await share(ownerMinted, 'POST')).status).toBe(201);
  });
});
