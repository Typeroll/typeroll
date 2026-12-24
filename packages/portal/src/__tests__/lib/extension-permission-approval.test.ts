// An update that adds an optional permission: what an administrator is shown,
// approving it as one action (grant, then a credential that carries it), a
// provider that refuses, and what the install and settings requests answer
// for an optional scope or an undeclared setting. The dev session (org
// `default`) owns the site here.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAIN_VERSION_ID, paths, type ExtensionInstallation, type ExtensionManifest, type InstallationCredential, type Site } from '@typeroll/shared';
import type { APIRoute } from 'astro';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { createExtension, installExtension, publishExtensionVersion, saveExtensionVersion, updateExtensionInstallation } from '../../lib/extensions/registry';
import { authenticateInstallationCredential } from '../../lib/extensions/auth';
import { installationConnection, provisioningFailureDetail, reviewInstallationPermissions } from '../../lib/extensions/installation-review';
import { TRUSTED_APP_DEVELOPERS_ENV } from '../../lib/extensions/trusted-developers';

const DEV = 'developer';
const OWNER = 'default';
const SITE = 'approval-site';
const ID = 'se.vendor.media';
const PROVIDER = 'https://93.184.216.34';
const cookies = { get: () => undefined } as never;

function manifest(version: string, patch: Partial<ExtensionManifest> = {}): ExtensionManifest {
  return {
    schema_version: 3, id: ID, name: 'Media studio', version, runtime_compatibility: '>=0.38.0 <1.0.0', distribution: 'private', contract: 1,
    developer: { name: 'Vendor AB', support_url: 'https://vendor.example/support', privacy_url: 'https://vendor.example/privacy' },
    permissions: [{ scope: 'media:read', reason: 'Reads the media library.' }],
    config_schema: { type: 'object', properties: { quality: { type: 'string', title: 'Quality' } } },
    api: { base_url: `${PROVIDER}/v1`, authentication: 'none', routes: [] },
    auth: { provisioning_url: `${PROVIDER}/provision` },
    ...patch,
  };
}

const WITH_ORIGINALS: Partial<ExtensionManifest> = {
  permissions: [{ scope: 'media:read', reason: 'Reads the media library.' }, { scope: 'originals:write', reason: 'Keeps the originals people choose to save.', optional: true }],
};

async function store() {
  return (await import('../../lib/datastore')).getStore();
}

async function release(version: string, patch: Partial<ExtensionManifest> = {}) {
  await saveExtensionVersion({ developerOrgId: DEV, extensionId: ID, actorId: 'dev', manifest: manifest(version, patch) });
  return publishExtensionVersion({ developerOrgId: DEV, extensionId: ID, version, verifyAssets: async () => {} });
}

async function seed() {
  const s = await store();
  await s.setDoc(paths.site(OWNER, SITE), { name: 'Approval', hosting_adapter: 'cloudflare', created_at: new Date().toISOString() } satisfies Partial<Site>);
  await s.setDoc(paths.version(OWNER, SITE, MAIN_VERSION_ID), { name: 'Main', kind: 'main', created_at: new Date().toISOString(), robots_blocked: false });
  await createExtension({ developerOrgId: DEV, actorId: 'dev', id: ID, name: 'Media studio', trustedOrigins: [PROVIDER, 'https://vendor.example'], allowedSiteIds: [`${OWNER}/${SITE}`] });
}

/** The provider's provisioning endpoint: what it received, and what it answers. */
function provider(answer: () => Response = () => Response.json({ bound: true })) {
  const received: Array<Record<string, any>> = [];
  const fetchImpl = vi.fn(async (_url: URL | RequestInfo, init?: RequestInit) => {
    received.push(JSON.parse(String(init?.body)));
    return answer();
  });
  vi.stubGlobal('fetch', fetchImpl);
  return { received, fetchImpl };
}

const install = (grantedScopes: ExtensionInstallation['granted_scopes'] = ['media:read'], config: Record<string, unknown> = {}, version = '1.0.0') =>
  installExtension({ developerOrgId: DEV, ownerOrgId: OWNER, siteId: SITE, actorId: 'admin', extensionId: ID, version, grantedScopes, config });

async function route(module: Promise<Record<string, unknown>>, method: 'GET' | 'POST' | 'PATCH', installationId?: string, body?: unknown): Promise<Response> {
  const handler = (await module)[method] as APIRoute;
  return handler({
    request: new Request('http://localhost/api', { method, ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}) }),
    params: { siteId: SITE, installationId }, cookies, locals: { versionId: MAIN_VERSION_ID },
  } as never) as Promise<Response>;
}
const list = async () => (await (await route(import('../../pages/api/sites/[siteId]/extensions/index'), 'GET')).json()) as { is_owner: boolean; extensions: Array<Record<string, any>> };
const patch = (id: string, body: unknown) => route(import('../../pages/api/sites/[siteId]/extensions/[installationId]/index'), 'PATCH', id, body);
const connect = (id: string) => route(import('../../pages/api/sites/[siteId]/extensions/[installationId]/connect/index'), 'POST', id);
const authenticate = (id: string, credential: string) => authenticateInstallationCredential({ ownerOrgId: OWNER, siteId: SITE, installationId: id, credential });

beforeEach(async () => {
  makeTmpFixtures();
  await resetDatastore();
  process.env.INTEGRATIONS_SECRET_KEY = 'integration-secret-key-longer-than-thirty-two-characters';
  process.env.PORTAL_PUBLIC_URL = 'https://admin.customer.example';
  process.env[TRUSTED_APP_DEVELOPERS_ENV] = DEV;
  delete process.env.EXTENSION_SIGNING_PRIVATE_JWK;
});
afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env[TRUSTED_APP_DEVELOPERS_ENV];
});

describe('what an administrator reviews', () => {
  it('lists required permissions first, then optional ones, with the scope description and whether it is sensitive', () => {
    const reviewed = reviewInstallationPermissions(manifest('1.1.0', {
      permissions: [{ scope: 'originals:write', reason: 'Keeps originals.', optional: true }, { scope: 'media:read', reason: 'Reads media.' }],
    }), ['media:read', 'content:read']);
    expect(reviewed).toEqual([
      { scope: 'media:read', description: 'Read media metadata.', sensitive: false, reason: 'Reads media.', optional: false, granted: true, requested: true },
      expect.objectContaining({ scope: 'originals:write', sensitive: true, reason: 'Keeps originals.', optional: true, granted: false, requested: true }),
      // Granted earlier and no longer requested: still shown, so it can be revoked.
      expect.objectContaining({ scope: 'content:read', granted: true, requested: false }),
    ]);
    expect(reviewed[1]!.description).toContain('Organization\'s own storage');
  });

  it('tells a working connection from one without a credential, a failed one and one that lacks a granted scope', () => {
    const app = manifest('1.0.0');
    const credential = (patch: Partial<InstallationCredential> = {}): InstallationCredential =>
      ({ id: 'cred', installation_id: 'inst', prefix: 'p', secret_hash: 'h', scopes: ['media:read'], created_at: '2026-12-01T10:00:00.000Z', ...patch });
    const failed = { status: 'failed' as const, at: '2026-12-02T10:00:00.000Z', code: 'provider_refused' as const, http_status: 403 };
    expect(installationConnection({ granted_scopes: ['media:read'] }, manifest('1.0.0', { auth: undefined }), [])).toEqual({ status: 'manual' });
    expect(installationConnection({ granted_scopes: ['media:read'] }, app, [credential()])).toEqual({ status: 'connected' });
    expect(installationConnection({ granted_scopes: ['media:read'] }, app, [credential({ revoked_at: '2026-12-01T11:00:00.000Z' })]).status).toBe('not_connected');
    expect(installationConnection({ granted_scopes: ['media:read'], last_provisioning: failed }, app, []))
      .toMatchObject({ status: 'failed', detail: 'The provider refused the connection (HTTP 403).' });
    expect(installationConnection({ granted_scopes: ['media:read', 'originals:write'] }, app, [credential()]))
      .toEqual({ status: 'reconnect_needed', missing_scopes: ['originals:write'] });
    // The credential being replaced (grace period) is not the connection.
    expect(installationConnection({ granted_scopes: ['media:read', 'originals:write'] }, app, [
      credential({ grace_until: '2099-01-01T00:00:00.000Z' }),
      credential({ id: 'new', scopes: ['media:read', 'originals:write'], created_at: '2026-12-03T10:00:00.000Z' }),
    ])).toEqual({ status: 'connected' });
  });

  it('describes every failure without the provider\'s own words', () => {
    for (const code of ['provider_refused', 'provider_error', 'provider_unconfirmed', 'provider_unreachable', 'provider_redirected', 'address_not_public', 'signing_failed', 'unexpected'] as const) {
      expect(provisioningFailureDetail(code, 500)).toMatch(/\.$/);
    }
  });
});

describe('approving an optional permission', () => {
  it('shows the permission a newer release asks for, grants it and reconnects in one request', async () => {
    await seed();
    await release('1.0.0');
    const first = provider();
    const installation = await install();
    await release('1.1.0', WITH_ORIGINALS);

    let [shown] = (await list()).extensions;
    expect((await list()).is_owner).toBe(true);
    expect(shown!.current_version).toBe('1.1.0');
    expect(shown!.connection).toEqual({ status: 'connected' });
    expect(shown!.requested_permissions).toEqual([
      expect.objectContaining({ scope: 'media:read', granted: true, optional: false }),
      { scope: 'originals:write', description: expect.stringContaining('original files'), reason: 'Keeps the originals people choose to save.', optional: true, sensitive: true, granted: false, requested: true },
    ]);

    const second = provider();
    const res = await patch(installation.id, { granted_scopes: ['media:read', 'originals:write'], reconnect: true });
    expect(res.status).toBe(200);
    const answer = await res.json() as Record<string, any>;
    expect(answer.installation.granted_scopes).toEqual(['media:read', 'originals:write']);
    expect(answer.credential_provisioning).toMatchObject({ status: 'connected', credential_prefix: expect.any(String) });
    expect(second.received[0]).toMatchObject({ scopes: ['media:read', 'originals:write'], installation_id: installation.id });
    await expect(authenticate(installation.id, second.received[0]!.credential)).resolves.toMatchObject({ scopes: ['media:read', 'originals:write'] });
    // The credential from before the grant never gains the scope.
    await expect(authenticate(installation.id, first.received[0]!.credential)).resolves.toMatchObject({ scopes: ['media:read'] });

    [shown] = (await list()).extensions;
    expect(shown!.connection).toEqual({ status: 'connected' });
    expect(shown!.requested_permissions[1]).toMatchObject({ scope: 'originals:write', granted: true });
  });

  it('keeps the grant when the provider refuses, says so in general terms, and connects on a retry', async () => {
    await seed();
    await release('1.0.0');
    provider();
    const installation = await install();
    await release('1.1.0', WITH_ORIGINALS);

    provider(() => Response.json({ error: 'database password hunter2 rejected' }, { status: 500 }));
    const res = await patch(installation.id, { granted_scopes: ['media:read', 'originals:write'], reconnect: true });
    expect(res.status).toBe(200);
    const answer = await res.json() as Record<string, any>;
    expect(answer.installation.granted_scopes).toEqual(['media:read', 'originals:write']);
    expect(answer.credential_provisioning).toMatchObject({ status: 'failed', code: 'provider_error', http_status: 500, detail: 'The provider answered with an error (HTTP 500).' });

    let [shown] = (await list()).extensions;
    expect(shown!.connection).toMatchObject({ status: 'reconnect_needed', missing_scopes: ['originals:write'], detail: 'The provider answered with an error (HTTP 500).' });
    expect(JSON.stringify(shown!.connection)).not.toContain('hunter2');
    expect(JSON.stringify(shown!.last_provisioning)).not.toContain('hunter2');

    const refused = await connect(installation.id);
    expect(refused.status).toBe(502);
    expect(await refused.json()).toMatchObject({ code: 'credential_provisioning_failed', provisioning: { code: 'provider_error', http_status: 500 } });

    const accepted = provider();
    expect((await connect(installation.id)).status).toBe(200);
    await expect(authenticate(installation.id, accepted.received[0]!.credential)).resolves.toMatchObject({ scopes: ['media:read', 'originals:write'] });
    [shown] = (await list()).extensions;
    expect(shown!.connection).toEqual({ status: 'connected' });
  });

  it('revokes a granted optional permission without a new credential, and the app loses it at once', async () => {
    await seed();
    await release('1.0.0', WITH_ORIGINALS);
    provider();
    const installation = await install();
    const granted = provider();
    await patch(installation.id, { granted_scopes: ['media:read', 'originals:write'], reconnect: true });
    const calls = granted.fetchImpl.mock.calls.length;
    const res = await patch(installation.id, { granted_scopes: ['media:read'] });
    expect(res.status).toBe(200);
    expect(granted.fetchImpl.mock.calls.length).toBe(calls);
    await expect(authenticate(installation.id, granted.received[0]!.credential)).resolves.toMatchObject({ scopes: ['media:read'] });
    const [shown] = (await list()).extensions;
    expect(shown!.connection).toEqual({ status: 'connected' });
    expect(shown!.requested_permissions[1]).toMatchObject({ scope: 'originals:write', granted: false });
  });

  it('answers not_required for an app that is connected by hand', async () => {
    await seed();
    await release('1.0.0', { ...WITH_ORIGINALS, auth: undefined });
    const network = provider();
    const installation = await install();
    const res = await patch(installation.id, { granted_scopes: ['media:read', 'originals:write'], reconnect: true });
    expect(await res.json()).toMatchObject({ installation: { granted_scopes: ['media:read', 'originals:write'] }, credential_provisioning: { status: 'not_required' } });
    expect(network.fetchImpl).not.toHaveBeenCalled();
    expect((await list()).extensions[0]!.connection).toEqual({ status: 'manual' });
  });
});

describe('an installation whose provider refused', () => {
  it('is shown as failed, with the kind of answer and not its text', async () => {
    await seed();
    await release('1.0.0');
    provider(() => Response.json({ error: 'Unknown issuer' }, { status: 403 }));
    const installation = await install();
    expect(installation.credential_provisioning).toMatchObject({ status: 'failed', code: 'provider_refused', http_status: 403 });
    const [shown] = (await list()).extensions;
    expect(shown!.status).toBe('enabled');
    expect(shown!.connection).toMatchObject({ status: 'failed', detail: 'The provider refused the connection (HTTP 403).', last_failure: { code: 'provider_refused', http_status: 403 } });
    expect(JSON.stringify(shown!.connection)).not.toContain('Unknown issuer');
  });

  it('is shown as not connected when its credentials were revoked without a failed delivery', async () => {
    await seed();
    await release('1.0.0');
    provider();
    const installation = await install();
    const s = await store();
    for (const credential of await s.listDocs<InstallationCredential>(paths.extensionCredentials(OWNER, SITE, installation.id))) {
      await s.updateDoc(paths.extensionCredential(OWNER, SITE, installation.id, credential.id), { revoked_at: new Date().toISOString() });
    }
    expect((await list()).extensions[0]!.connection).toMatchObject({ status: 'not_connected' });
  });
});

describe('an optional scope in an install request', () => {
  it('is not granted, and the answer says so instead of dropping it', async () => {
    await seed();
    await release('1.0.0', WITH_ORIGINALS);
    provider();
    const installation = await install(['media:read', 'originals:write']);
    expect(installation.granted_scopes).toEqual(['media:read']);
    expect(installation.warnings).toEqual([expect.objectContaining({ code: 'optional_scopes_not_granted', scopes: ['originals:write'], message: expect.stringContaining('originals:write is an optional permission') })]);
    const stored = await (await store()).getDoc<ExtensionInstallation & { warnings?: unknown }>(paths.extensionInstallation(OWNER, SITE, installation.id));
    expect(stored!.warnings).toBeUndefined();
  });

  it('reaches the caller of the portal route as a warning beside the installation', async () => {
    await seed();
    await release('1.0.0', WITH_ORIGINALS);
    provider();
    const res = await route(import('../../pages/api/sites/[siteId]/extensions/index'), 'POST', undefined,
      { developer_org_id: DEV, extension_id: ID, version: '1.0.0', granted_scopes: ['media:read', 'originals:write'] });
    expect(res.status).toBe(201);
    const answer = await res.json() as Record<string, any>;
    expect(answer.installation.granted_scopes).toEqual(['media:read']);
    expect(answer.installation.warnings).toBeUndefined();
    expect(answer.warnings).toEqual([expect.objectContaining({ code: 'optional_scopes_not_granted', scopes: ['originals:write'] })]);
  });

  it('says nothing when only required scopes are asked for', async () => {
    await seed();
    await release('1.0.0', WITH_ORIGINALS);
    provider();
    expect((await install()).warnings).toBeUndefined();
  });
});

describe('a setting the release does not declare', () => {
  it('is refused by name on install and on update, and nothing is saved', async () => {
    await seed();
    await release('1.0.0');
    provider();
    await expect(install(['media:read'], { quality: 'high', qualty: 'low' })).rejects.toMatchObject({
      status: 400, code: 'extension_config_unknown_key', message: expect.stringContaining('Unknown setting "qualty"'), details: { unknown_keys: ['qualty'] },
    });
    const installation = await install(['media:read'], { quality: 'high' });
    const res = await patch(installation.id, { config: { quality: 'low', nonsense: true } });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: 'extension_config_unknown_key', unknown_keys: ['nonsense'], error: expect.stringContaining('"nonsense"') });
    const stored = await (await store()).getDoc<ExtensionInstallation>(paths.extensionInstallation(OWNER, SITE, installation.id));
    expect(stored!.private_config).toEqual({ quality: 'high' });
  });

  it('is accepted for a schema that allows additional properties', async () => {
    await seed();
    await release('1.0.0', { config_schema: { type: 'object', additionalProperties: true, properties: { quality: { type: 'string' } } } });
    provider();
    const installation = await install(['media:read'], { quality: 'high', extra: 1 });
    expect(installation.private_config).toEqual({ quality: 'high', extra: 1 });
    expect(installation.warnings).toBeUndefined();
  });

  it('is reported, not refused, when a newer release declares it and this site still runs the older one', async () => {
    await seed();
    await release('1.0.0');
    provider();
    const installation = await install();
    // Another contract waits for activation, so the site keeps resolving 1.0.0.
    await release('2.0.0', { contract: 2, config_schema: { type: 'object', properties: { quality: { type: 'string' }, watermark: { type: 'string', title: 'Watermark' } } } });
    const updated = await updateExtensionInstallation({ ownerOrgId: OWNER, siteId: SITE, installationId: installation.id, actorId: 'admin', config: { quality: 'low', watermark: 'logo' } });
    expect(updated.private_config).toEqual({ quality: 'low' });
    expect(updated.warnings).toEqual([{
      code: 'settings_not_in_installed_release', keys: ['watermark'], declared_in: '2.0.0',
      message: expect.stringContaining('The installed release 1.0.0 of se.vendor.media does not have the setting "watermark" yet'),
    }]);
    const res = await patch(installation.id, { config: { watermark: 'logo' } });
    expect(res.status).toBe(200);
    expect((await res.json() as Record<string, any>).warnings[0]).toMatchObject({ code: 'settings_not_in_installed_release', keys: ['watermark'] });
    // Activating the newer release takes the setting.
    const activated = await updateExtensionInstallation({ ownerOrgId: OWNER, siteId: SITE, installationId: installation.id, actorId: 'admin', version: '2.0.0', config: { watermark: 'logo' } });
    expect(activated.private_config).toEqual({ quality: 'low', watermark: 'logo' });
    expect(activated.warnings).toBeUndefined();
  });
});

describe('the public API', () => {
  async function orgKey(org: string): Promise<string> {
    const { createApiKey } = await import('../../lib/api-keys');
    return (await createApiKey({ orgId: org, siteId: null, name: org, createdBy: `admin@${org}.example` })).token;
  }
  async function v1(module: Promise<Record<string, unknown>>, method: 'GET' | 'POST' | 'PATCH', token: string, installationId?: string, body?: unknown): Promise<Response> {
    const handler = (await module)[method] as APIRoute;
    return handler({
      request: new Request(`http://localhost/api/v1/sites/${SITE}/extensions`, {
        method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}),
      }),
      params: { siteId: SITE, installationId },
    } as never) as Promise<Response>;
  }

  it('answers the same warning for an optional scope at install, and grants with reconnect in one PATCH', async () => {
    await seed();
    await release('1.0.0', WITH_ORIGINALS);
    provider();
    const token = await orgKey(OWNER);
    const created = await v1(import('../../pages/api/v1/sites/[siteId]/extensions'), 'POST', token, undefined,
      { developer_org_id: DEV, extension_id: ID, version: '1.0.0', granted_scopes: ['media:read', 'originals:write'], config: { quality: 'high' } });
    expect(created.status).toBe(201);
    const installed = await created.json() as Record<string, any>;
    expect(installed.installation.granted_scopes).toEqual(['media:read']);
    expect(installed.warnings).toEqual([expect.objectContaining({ code: 'optional_scopes_not_granted', scopes: ['originals:write'] })]);

    const unknown = await v1(import('../../pages/api/v1/sites/[siteId]/extensions/[installationId]'), 'PATCH', token, installed.installation.id, { config: { colour: 'red' } });
    expect(unknown.status).toBe(400);
    expect(await unknown.json()).toMatchObject({ code: 'extension_config_unknown_key', unknown_keys: ['colour'] });

    const accepted = provider();
    const granted = await v1(import('../../pages/api/v1/sites/[siteId]/extensions/[installationId]'), 'PATCH', token, installed.installation.id,
      { granted_scopes: ['media:read', 'originals:write'], reconnect: true });
    expect(granted.status).toBe(200);
    expect(await granted.json()).toMatchObject({
      installation: { granted_scopes: ['media:read', 'originals:write'], last_provisioning: { status: 'connected' } },
      credential_provisioning: { status: 'connected' },
      connection: { status: 'connected' },
      requested_permissions: [{ scope: 'media:read', granted: true }, { scope: 'originals:write', granted: true, optional: true, sensitive: true }],
    });
    expect(accepted.received[0]!.scopes).toEqual(['media:read', 'originals:write']);

    const read = await v1(import('../../pages/api/v1/sites/[siteId]/extensions'), 'GET', token);
    expect((await read.json() as Record<string, any>).extensions[0]).toMatchObject({ connection: { status: 'connected' }, requested_permissions: expect.any(Array) });
  });

  it('lets a share narrow the grant but not reconnect', async () => {
    await seed();
    await release('1.0.0', WITH_ORIGINALS);
    provider();
    const installation = await install();
    await updateExtensionInstallation({ ownerOrgId: OWNER, siteId: SITE, installationId: installation.id, actorId: 'admin', grantedScopes: ['media:read', 'originals:write'] });
    const s = await store();
    await s.setDoc(paths.org('partner'), { name: 'Partner', slug: 'partner', plan: 'free', created_at: new Date().toISOString() });
    const { writeShare } = await import('../../lib/shares');
    await writeShare({ id: 'share-1', site_id: SITE, owner_org_id: OWNER, shared_with_org_id: 'partner', permission: 'admin', created_at: Date.now(), created_by: 'owner' });
    const token = await orgKey('partner');
    const network = provider();
    const refused = await v1(import('../../pages/api/v1/sites/[siteId]/extensions/[installationId]'), 'PATCH', token, installation.id, { granted_scopes: ['media:read'], reconnect: true });
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ code: 'owner_organization_required' });
    expect(network.fetchImpl).not.toHaveBeenCalled();
    const narrowed = await v1(import('../../pages/api/v1/sites/[siteId]/extensions/[installationId]'), 'PATCH', token, installation.id, { granted_scopes: ['media:read'] });
    expect(narrowed.status).toBe(200);
    expect((await narrowed.json() as Record<string, any>).installation.granted_scopes).toEqual(['media:read']);
  });
});
