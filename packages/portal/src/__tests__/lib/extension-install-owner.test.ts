// Installing an Extension connects it with a credential stored under the
// site's owner, so only the owning organization installs; and the credentials
// of installations a share recipient made earlier end with its share.
// The dev session (org `default`) is the share recipient here.

import { beforeEach, describe, expect, it } from 'vitest';
import { MAIN_VERSION_ID, paths, type ExtensionInstallation, type ExtensionManifest, type ExtensionScope, type Member, type Organization, type Site } from '@typeroll/shared';
import type { APIRoute } from 'astro';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';

const OWNER = 'owner-org';
const RECIPIENT = 'default';
const SITE = 'shared-site';
const EXTENSION = 'se.vendor.agency';
const cookies = { get: () => undefined } as never;

async function store() {
  return (await import('../../lib/datastore')).getStore();
}

function manifest(): ExtensionManifest {
  return {
    schema_version: 3, id: EXTENSION, name: 'Agency', version: '1.0.0', runtime_compatibility: '>=0.38.0 <1.0.0', distribution: 'private',
    developer: { name: 'Vendor AB', support_url: 'https://vendor.example/support', privacy_url: 'https://vendor.example/privacy' },
    permissions: [
      { scope: 'content:read', reason: 'Lists pages.' },
      { scope: 'collection:read', reason: 'Lists collection entries.' },
    ],
    api: { base_url: 'https://93.184.216.34/v1', authentication: 'none', routes: [] },
  };
}

async function seed() {
  const s = await store();
  await s.setDoc(paths.site(OWNER, SITE), { name: 'Shared', hosting_adapter: 'cloudflare', created_at: new Date().toISOString() } satisfies Partial<Site>);
  await s.setDoc(paths.version(OWNER, SITE, MAIN_VERSION_ID), { name: 'Main', kind: 'main', created_at: new Date().toISOString(), robots_blocked: false });
  for (const org of [OWNER, RECIPIENT]) {
    await s.setDoc(paths.org(org), { name: org, slug: org, plan: 'free', created_at: new Date().toISOString() } satisfies Partial<Organization>);
  }
  await s.setDoc(`${paths.members(OWNER)}/owner-user`, { email: 'owner@owner.example', role: 'owner' } satisfies Partial<Member>);
  await s.setDoc(`${paths.members(RECIPIENT)}/dev-user`, { email: 'dev@typeroll.local', role: 'owner' } satisfies Partial<Member>);
  const { writeShare } = await import('../../lib/shares');
  await writeShare({ id: 'share-1', site_id: SITE, owner_org_id: OWNER, shared_with_org_id: RECIPIENT, permission: 'admin', created_at: Date.now(), created_by: 'owner-user' });
  // An unlisted Extension of the owning organization, published without review.
  const { createExtension, publishExtensionVersion, saveExtensionVersion } = await import('../../lib/extensions/registry');
  await createExtension({ developerOrgId: OWNER, actorId: 'owner-user', id: EXTENSION, name: 'Agency', trustedOrigins: ['https://93.184.216.34'], allowedSiteIds: [`${OWNER}/${SITE}`] });
  await saveExtensionVersion({ developerOrgId: OWNER, extensionId: EXTENSION, actorId: 'owner-user', manifest: manifest() });
  await publishExtensionVersion({ developerOrgId: OWNER, extensionId: EXTENSION, version: '1.0.0', verifyAssets: async () => {} });
}

const installBody = (scopes: ExtensionScope[] = ['content:read']) => ({ developer_org_id: OWNER, extension_id: EXTENSION, version: '1.0.0', granted_scopes: scopes });

async function installOverApi(token: string, scopes?: ExtensionScope[]): Promise<Response> {
  const handler = (await import('../../pages/api/v1/sites/[siteId]/extensions')).POST as APIRoute;
  return handler({
    request: new Request(`http://localhost/api/v1/sites/${SITE}/extensions`, {
      method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(installBody(scopes)),
    }),
    params: { siteId: SITE },
  } as never) as Promise<Response>;
}

async function orgKey(org: string) {
  const { createApiKey } = await import('../../lib/api-keys');
  const { token, key } = await createApiKey({ orgId: org, siteId: null, name: org, createdBy: `admin@${org}.example` });
  return { token, prefix: key.id };
}

const installations = async () => (await store()).listDocs<ExtensionInstallation>(paths.extensionInstallations(OWNER, SITE));

beforeEach(async () => {
  makeTmpFixtures();
  await resetDatastore();
  process.env.INTEGRATIONS_SECRET_KEY = 'integration-secret-key-longer-than-thirty-two-characters';
  process.env.PORTAL_PUBLIC_URL = 'https://admin.customer.example';
});

describe('installing an Extension', () => {
  it('is refused in the portal for an administrator share', async () => {
    await seed();
    const handler = (await import('../../pages/api/sites/[siteId]/extensions/index')).POST as APIRoute;
    const res = await handler({
      request: new Request('http://localhost/api', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(installBody()) }),
      params: { siteId: SITE }, cookies, locals: { versionId: MAIN_VERSION_ID },
    } as never) as Response;
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'Only the owning organization can install Extensions' });
    expect(await installations()).toEqual([]);
  });

  it('is refused over the API for an organization key that reaches the site through a share', async () => {
    await seed();
    const res = await installOverApi((await orgKey(RECIPIENT)).token);
    expect(res.status).toBe(403);
    expect(await installations()).toEqual([]);
  });

  it('is refused for a site key created outside the owning organization', async () => {
    await seed();
    const { createApiKey } = await import('../../lib/api-keys');
    const { token } = await createApiKey({ orgId: OWNER, siteId: SITE, name: 'via share', createdBy: 'dev@typeroll.local', createdByOrgId: RECIPIENT });
    expect((await installOverApi(token)).status).toBe(403);
    expect(await installations()).toEqual([]);
  });

  it('works for the owning organization, and a site key cannot grant collection scopes', async () => {
    await seed();
    const { createApiKey } = await import('../../lib/api-keys');
    const siteKey = await createApiKey({ orgId: OWNER, siteId: SITE, name: 'site', createdBy: 'owner@owner.example', createdByOrgId: OWNER });
    const refused = await installOverApi(siteKey.token, ['content:read', 'collection:read']);
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ code: 'collection_scope_not_grantable' });
    expect(await installations()).toEqual([]);
    const installed = await installOverApi((await orgKey(OWNER)).token, ['content:read', 'collection:read']);
    expect(installed.status).toBe(201);
    expect((await installations())[0]).toMatchObject({ extension_id: EXTENSION, granted_scopes: ['content:read', 'collection:read'] });
  });
});

describe('installations a share recipient made', () => {
  /** An installation as it was stored while a share administrator could install, with a live credential. */
  async function installedBy(actorId: string, id: string) {
    const s = await store();
    const now = new Date().toISOString();
    const installation: ExtensionInstallation = {
      id, extension_id: EXTENSION, developer_org_id: OWNER, initial_version: '1.0.0', version: '1.0.0', release_policy: 'automatic',
      owner_org_id: OWNER, site_id: SITE, status: 'enabled', granted_scopes: ['content:read'], public_config: {},
      installed_by: actorId, installed_at: now, updated_at: now,
    };
    const { id: _id, ...body } = installation;
    await s.setDoc(paths.extensionInstallation(OWNER, SITE, id), body);
    const { issueInstallationCredential } = await import('../../lib/extensions/auth');
    const issued = await issueInstallationCredential({ installation });
    return { id, credential: issued.credential };
  }

  async function works(installation: { id: string; credential: string }): Promise<boolean> {
    const { authenticateInstallationCredential } = await import('../../lib/extensions/auth');
    return authenticateInstallationCredential({ ownerOrgId: OWNER, siteId: SITE, installationId: installation.id, credential: installation.credential })
      .then(() => true, () => false);
  }

  it('lose their credentials when the share is revoked; the owner\'s installations keep theirs', async () => {
    await seed();
    const recipientKey = await orgKey(RECIPIENT);
    const byRecipientPerson = await installedBy('dev-user', 'inst_person');
    const byRecipientKey = await installedBy(`api:${recipientKey.prefix}`, 'inst_key');
    const byOwner = await installedBy('owner-user', 'inst_owner');
    const byOwnerKey = await installedBy(`api:${(await orgKey(OWNER)).prefix}`, 'inst_owner_key');
    for (const installation of [byRecipientPerson, byRecipientKey, byOwner, byOwnerKey]) expect(await works(installation)).toBe(true);

    const { revokeShare } = await import('../../lib/shares');
    await revokeShare(OWNER, SITE, 'share-1');
    expect(await works(byRecipientPerson)).toBe(false);
    expect(await works(byRecipientKey)).toBe(false);
    expect(await works(byOwner)).toBe(true);
    expect(await works(byOwnerKey)).toBe(true);
    // The installation stays for the owner to connect again or remove.
    expect((await installations()).map((installation) => installation.status)).toEqual(['enabled', 'enabled', 'enabled', 'enabled']);
    const audit = await (await store()).listDocs<{ action: string; installation_id: string }>(paths.extensionAudit(OWNER, SITE));
    expect(audit.filter((entry) => entry.action === 'extension.credentials_revoked').map((entry) => entry.installation_id).sort()).toEqual(['inst_key', 'inst_person']);
  });

  it('lose their credentials when the share is lowered below administrator, not when only its label changes', async () => {
    await seed();
    const installation = await installedBy('dev-user', 'inst_person');
    const { updateShare } = await import('../../lib/shares');
    await updateShare(OWNER, SITE, 'share-1', { label: 'renamed' });
    expect(await works(installation)).toBe(true);
    await updateShare(OWNER, SITE, 'share-1', { permission: 'write' });
    expect(await works(installation)).toBe(false);
  });

  it('are left alone when the installer is also a member of the owning organization', async () => {
    await seed();
    await (await store()).setDoc(`${paths.members(OWNER)}/dev-user`, { email: 'dev@typeroll.local', role: 'admin' } satisfies Partial<Member>);
    const installation = await installedBy('dev-user', 'inst_person');
    const { revokeShare } = await import('../../lib/shares');
    await revokeShare(OWNER, SITE, 'share-1');
    expect(await works(installation)).toBe(true);
  });
});

describe('members of the owning organization', () => {
  // The dev session's organization owns the site here.
  async function seedOwn(role: Member['role'], rolesEnforced: boolean) {
    const s = await store();
    await s.setDoc(paths.org(RECIPIENT), { name: 'Own', slug: RECIPIENT, plan: 'free', created_at: new Date().toISOString(), ...(rolesEnforced ? { roles_enforced: true } : {}) } as Partial<Organization>);
    await s.setDoc(`${paths.members(RECIPIENT)}/dev-user`, { email: 'dev@typeroll.local', role } satisfies Partial<Member>);
    await s.setDoc(paths.site(RECIPIENT, SITE), { name: 'Own site', hosting_adapter: 'cloudflare', created_at: new Date().toISOString() } satisfies Partial<Site>);
    await s.setDoc(paths.version(RECIPIENT, SITE, MAIN_VERSION_ID), { name: 'Main', kind: 'main', created_at: new Date().toISOString(), robots_blocked: false });
    const { createExtension, publishExtensionVersion, saveExtensionVersion } = await import('../../lib/extensions/registry');
    await createExtension({ developerOrgId: RECIPIENT, actorId: 'dev-user', id: EXTENSION, name: 'Agency', trustedOrigins: ['https://93.184.216.34'], allowedSiteIds: [`${RECIPIENT}/${SITE}`] });
    await saveExtensionVersion({ developerOrgId: RECIPIENT, extensionId: EXTENSION, actorId: 'dev-user', manifest: manifest() });
    await publishExtensionVersion({ developerOrgId: RECIPIENT, extensionId: EXTENSION, version: '1.0.0', verifyAssets: async () => {} });
  }

  async function installInPortal(): Promise<Response> {
    const handler = (await import('../../pages/api/sites/[siteId]/extensions/index')).POST as APIRoute;
    return handler({
      request: new Request('http://localhost/api', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...installBody(), developer_org_id: RECIPIENT }) }),
      params: { siteId: SITE }, cookies, locals: { versionId: MAIN_VERSION_ID },
    } as never) as Promise<Response>;
  }

  it('install in the portal with administrator permission on the site, whatever their organization role is called', async () => {
    // Without role enforcement every member administers the organization's sites.
    await seedOwn('editor', false);
    expect((await installInPortal()).status).toBe(201);
  });

  it('do not install below administrator permission', async () => {
    await seedOwn('editor', true);
    expect((await installInPortal()).status).toBe(403);
    const s = await store();
    expect(await s.listDocs(paths.extensionInstallations(RECIPIENT, SITE))).toEqual([]);
    await s.setDoc(`${paths.members(RECIPIENT)}/dev-user`, { email: 'dev@typeroll.local', role: 'admin' } satisfies Partial<Member>);
    expect((await installInPortal()).status).toBe(201);
  });
});

describe('connecting, pairing and widening an installation', () => {
  async function installed() {
    const now = new Date().toISOString();
    const installation: ExtensionInstallation = {
      id: 'inst_one', extension_id: EXTENSION, developer_org_id: OWNER, initial_version: '1.0.0', version: '1.0.0', release_policy: 'automatic',
      owner_org_id: OWNER, site_id: SITE, status: 'enabled', granted_scopes: ['content:read'], public_config: {},
      installed_by: 'owner-user', installed_at: now, updated_at: now,
    };
    const { id: _id, ...body } = installation;
    await (await store()).setDoc(paths.extensionInstallation(OWNER, SITE, installation.id), body);
  }

  async function v1(file: string, method: 'POST' | 'PATCH' | 'DELETE', token: string, body: unknown = {}): Promise<Response> {
    const routes: Record<string, () => Promise<Record<string, unknown>>> = {
      connect: () => import('../../pages/api/v1/sites/[siteId]/extensions/[installationId]/connect'),
      pair: () => import('../../pages/api/v1/sites/[siteId]/extensions/[installationId]/pair'),
      installation: () => import('../../pages/api/v1/sites/[siteId]/extensions/[installationId]'),
    };
    const handler = (await routes[file]!())[method] as APIRoute;
    return handler({
      request: new Request(`http://localhost/api/v1/sites/${SITE}/extensions/inst_one`, {
        method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: method === 'DELETE' ? undefined : JSON.stringify(body),
      }),
      params: { siteId: SITE, installationId: 'inst_one' },
    } as never) as Promise<Response>;
  }

  async function session(file: 'pair' | 'installation', method: 'POST' | 'PATCH', body: unknown = {}): Promise<Response> {
    const mod = file === 'pair'
      ? await import('../../pages/api/sites/[siteId]/extensions/[installationId]/pair/index')
      : await import('../../pages/api/sites/[siteId]/extensions/[installationId]/index');
    return ((mod as Record<string, unknown>)[method] as APIRoute)({
      request: new Request(`http://localhost/api/sites/${SITE}/extensions/inst_one`, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
      params: { siteId: SITE, installationId: 'inst_one' }, cookies, locals: { versionId: MAIN_VERSION_ID },
    } as never) as Promise<Response>;
  }

  async function shareSiteKey() {
    const { createApiKey } = await import('../../lib/api-keys');
    return (await createApiKey({ orgId: OWNER, siteId: SITE, name: 'via share', createdBy: 'dev@typeroll.local', createdByOrgId: RECIPIENT })).token;
  }

  it('refuses connecting and pairing for a site key created through a share and for an organization key of the recipient', async () => {
    await seed();
    await installed();
    for (const token of [await shareSiteKey(), (await orgKey(RECIPIENT)).token]) {
      const connect = await v1('connect', 'POST', token);
      expect(connect.status).toBe(403);
      expect(await connect.json()).toMatchObject({ error: 'Only the owning organization can connect Extensions' });
      const pair = await v1('pair', 'POST', token);
      expect(pair.status).toBe(403);
      expect(await pair.json()).toMatchObject({ error: 'Only the owning organization can pair Extensions' });
    }
    expect((await session('pair', 'POST')).status).toBe(403);
    expect(await (await store()).listDocs(paths.extensionCredentials(OWNER, SITE, 'inst_one'))).toEqual([]);
    // The owning organization gets past the owner check (this Extension declares no provisioning endpoint).
    const owner = await v1('connect', 'POST', (await orgKey(OWNER)).token);
    expect(owner.status).toBe(409);
  });

  it('lets a share narrow, disable and remove an installation, not enable it, change its release or add scopes', async () => {
    await seed();
    await installed();
    const token = (await orgKey(RECIPIENT)).token;
    for (const body of [{ granted_scopes: ['content:read', 'collection:read'] }, { version: '1.0.0' }, { status: 'enabled' }]) {
      const api = await v1('installation', 'PATCH', token, body);
      expect(api.status).toBe(403);
      expect(await api.json()).toMatchObject({ code: 'owner_organization_required' });
      expect((await session('installation', 'PATCH', body)).status).toBe(403);
    }
    expect((await installations())[0]).toMatchObject({ status: 'enabled', granted_scopes: ['content:read'] });
    expect((await v1('installation', 'PATCH', token, { status: 'disabled' })).status).toBe(200);
    expect((await session('installation', 'PATCH', { granted_scopes: [] })).status).toBe(200);
    expect((await installations())[0]).toMatchObject({ status: 'disabled', granted_scopes: [] });
    // The owning organization widens it again.
    const ownerToken = (await orgKey(OWNER)).token;
    expect((await v1('installation', 'PATCH', ownerToken, { status: 'enabled', granted_scopes: ['content:read', 'collection:read'] })).status).toBe(200);
    expect((await installations())[0]).toMatchObject({ status: 'enabled', granted_scopes: ['content:read', 'collection:read'] });
    expect((await v1('installation', 'DELETE', token)).status).toBe(200);
    expect((await installations())[0]).toMatchObject({ status: 'revoked' });
  });
});
