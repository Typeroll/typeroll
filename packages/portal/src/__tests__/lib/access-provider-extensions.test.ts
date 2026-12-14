// Extension installations while an external access provider decides access:
// the person (or key) who grants an installation its scopes must hold the
// site capability each scope reaches (submissions and questionnaire answers
// need forms, deployments publish), and the installation never uses a
// capability its granter lacked. Installations granted before the provider
// was bound keep what their permission gives. Built-in access is unchanged.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAIN_VERSION_ID, paths, type ExtensionInstallation, type ExtensionManifest, type ExtensionScope } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import {
  ACCESS_PROVIDER_API, ACCESS_PROVIDER_VERSION,
  type AccessProviderDescription, type AccessProviderMethods, type AccessResult, type PersonAccess,
} from '../../lib/access-provider/contract';

const mocks = vi.hoisted(() => ({ session: vi.fn() }));
vi.mock('../../lib/auth', async (importOriginal) => ({ ...await importOriginal<typeof import('../../lib/auth')>(), getSession: mocks.session }));

import { getStore } from '../../lib/datastore';
import { withAccessRequest } from '../../lib/organization-access';
import { setAccessProviderRuntime } from '../../lib/access-provider';
import { _resetExternalAccessForTests } from '../../lib/access-provider/external';
import { createPersonalConnection } from '../../lib/api-keys';
import { createExtension, installExtension, publishExtensionVersion, saveExtensionVersion } from '../../lib/extensions/registry';
import { rotateInstallationCredential } from '../../lib/extensions/auth';
import { apiSiteAuthority, siteCapabilities } from '../../lib/site-authority';
import { POST as installSession } from '../../pages/api/sites/[siteId]/extensions/index';
import { PATCH as updateSession } from '../../pages/api/sites/[siteId]/extensions/[installationId]/index';
import { POST as installApi } from '../../pages/api/v1/sites/[siteId]/extensions';
import { GET as apiSubmissions } from '../../pages/api/v1/sites/[siteId]/forms/[formId]/submissions';

type Handler = (context: never) => Promise<Response> | Response;
const cookies = { get: () => undefined, set: vi.fn(), delete: vi.fn() };
const ORG = 'acme';
const SITE = 'main-site';
const DEV = 'developer';
const APP = 'se.vendor.leads';
const SCOPES: ExtensionScope[] = ['content:read', 'submissions:read', 'forms:intake:read', 'deploy:request'];

let granted: string[] = [];
const service: AccessProviderMethods = {
  describe: vi.fn(async (): Promise<AccessResult<AccessProviderDescription>> => ({ ok: true, value: { api: ACCESS_PROVIDER_API, version: ACCESS_PROVIDER_VERSION, name: 'Example Accounts', manage_url: null } })),
  signedIn: vi.fn(async () => ({ ok: true as const, value: { stored: true } })),
  access: vi.fn(async (): Promise<AccessResult<PersonAccess>> => ({ ok: true, value: { organizations: [
    { id: ORG, name: 'Acme', role: 'admin', groups: [{ id: 'default', name: 'default', default: true, internal: true, capabilities: granted as never }] },
  ] } })),
  members: vi.fn(async () => ({ ok: true as const, value: { members: [] } })),
  forget: vi.fn(async () => ({ ok: true as const, value: { forgotten: true } })),
};

const ADMIN = ['typeroll.site.read', 'typeroll.site.write', 'typeroll.site.admin'];
function bind(grant: string[]) {
  granted = [...grant];
  _resetExternalAccessForTests();
  setAccessProviderRuntime(() => service);
}

function manifest(): ExtensionManifest {
  return {
    schema_version: 3, id: APP, name: APP, version: '1.0.0', runtime_compatibility: '>=0.38.0 <1.0.0', distribution: 'private',
    developer: { name: 'Vendor AB', support_url: 'https://vendor.example/support', privacy_url: 'https://vendor.example/privacy' },
    permissions: SCOPES.map((scope) => ({ scope, reason: `Needs ${scope}.` })),
    api: { base_url: 'https://93.184.216.34/typeroll', authentication: 'signed_installation', routes: [{ path: '/leads', methods: ['POST'] }] },
  };
}

async function call(handler: Handler, pathname: string, params: Record<string, string>, init: { method?: string; body?: unknown; headers?: Record<string, string> } = {}): Promise<Response> {
  const headers: Record<string, string> = { ...(init.headers ?? {}) };
  if (init.body !== undefined) headers['Content-Type'] = 'application/json';
  const request = new Request(`https://portal.test${pathname}`, {
    method: init.method ?? 'GET', headers, ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
  return withAccessRequest(request, async () => handler({ cookies, params, locals: { versionId: 'main' }, request } as never));
}

const install = (scopes: ExtensionScope[]) => call(installSession as Handler, `/api/sites/${SITE}/extensions`, { siteId: SITE },
  { method: 'POST', body: { developer_org_id: DEV, extension_id: APP, version: '1.0.0', granted_scopes: scopes, config: {} } });

async function credential(installationId: string) {
  const { credential: token } = await rotateInstallationCredential({ ownerOrgId: ORG, siteId: SITE, installationId, actorId: 'admin' });
  return { Authorization: `Bearer ${token}`, 'X-Typeroll-Organization-Id': ORG, 'X-Typeroll-Installation-Id': installationId };
}
const readSubmissions = async (installationId: string) => call(apiSubmissions as Handler, `/api/v1/sites/${SITE}/forms/contact/submissions`,
  { siteId: SITE, formId: 'contact' }, { headers: await credential(installationId) });

beforeEach(async () => {
  vi.clearAllMocks();
  makeTmpFixtures();
  await resetDatastore();
  process.env.INTEGRATIONS_SECRET_KEY = 'integration-secret-key-longer-than-thirty-two-characters';
  process.env.PORTAL_PUBLIC_URL = 'https://portal.test';
  const store = getStore();
  await store.setDoc(paths.org(ORG), { id: ORG, name: 'Acme', slug: ORG, plan: 'free' });
  await store.setDoc(paths.site(ORG, SITE), { name: 'Main site', slug: SITE, hosting_adapter: 'cloudflare', created_at: '2026-01-01T00:00:00Z' });
  await store.setDoc(paths.version(ORG, SITE, MAIN_VERSION_ID), { name: 'Main', kind: 'main', created_at: '2026-01-01T00:00:00Z' });
  const created = await createExtension({ developerOrgId: DEV, actorId: 'developer-user', id: APP, name: APP, trustedOrigins: ['https://vendor.example', 'https://93.184.216.34'], allowedSiteIds: [`${ORG}/${SITE}`] });
  await saveExtensionVersion({ developerOrgId: DEV, extensionId: created.extension.id, actorId: 'developer-user', manifest: manifest() });
  await publishExtensionVersion({ developerOrgId: DEV, extensionId: created.extension.id, version: '1.0.0', verifyAssets: async () => {} });
  mocks.session.mockResolvedValue({ userId: 'u1', email: 'u1@example.test', orgId: ORG });
});
afterEach(() => {
  _resetExternalAccessForTests();
  setAccessProviderRuntime(null);
});

describe('installing an Extension under an access provider', () => {
  it('refuses scopes reaching forms or publishing that the installing administrator does not hold', async () => {
    bind(ADMIN);
    for (const [scope, capability] of [['submissions:read', 'forms'], ['forms:intake:read', 'forms'], ['deploy:request', 'publish']] as const) {
      const refused = await install(['content:read', scope]);
      expect(refused.status).toBe(403);
      expect(await refused.json()).toMatchObject({ code: 'capability_required', capability, scope, error: expect.stringContaining(`needs the ${capability} capability`) });
    }
    expect(await getStore().listDocs(paths.extensionInstallations(ORG, SITE))).toEqual([]);

    // The same refusal through the API (and MCP) with the person's connection.
    const { token } = await createPersonalConnection('u1', 'agent');
    const api = await call(installApi as Handler, `/api/v1/sites/${SITE}/extensions`, { siteId: SITE }, {
      method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Typeroll-Organization': ORG },
      body: { developer_org_id: DEV, extension_id: APP, version: '1.0.0', granted_scopes: ['submissions:read'], config: {} },
    });
    expect(await api.json()).toMatchObject({ code: 'capability_required', capability: 'forms' });

    // Without them the installation is made, and holds what its installer held: nothing beyond the permission.
    const made = await install(['content:read']);
    expect(made.status).toBe(201);
    const { installation } = await made.json() as { installation: ExtensionInstallation };
    expect(installation.capabilities).toEqual([]);
  });

  it('records what the installer held, and the installation reads submissions only with forms', async () => {
    bind([...ADMIN, 'typeroll.site.forms']);
    const made = await install(['content:read', 'submissions:read']);
    expect(made.status).toBe(201);
    const { installation } = await made.json() as { installation: ExtensionInstallation };
    expect(installation.capabilities).toEqual(['forms']);
    // Past the capability gate: the form does not exist.
    expect((await readSubmissions(installation.id)).status).toBe(404);

    // A grant the installation's record no longer covers is refused at use, whatever its scopes say.
    await getStore().updateDoc(paths.extensionInstallation(ORG, SITE, installation.id), { capabilities: [] });
    expect(await (await readSubmissions(installation.id)).json()).toMatchObject({ code: 'capability_required', capability: 'forms' });
  });

  it('grants changed scopes again as the person changing them', async () => {
    bind([...ADMIN, 'typeroll.site.forms']);
    const { installation } = await (await install(['content:read'])).json() as { installation: ExtensionInstallation };
    bind(ADMIN);
    const patch = (scopes: ExtensionScope[]) => call(updateSession as Handler, `/api/sites/${SITE}/extensions/${installation.id}`, { siteId: SITE, installationId: installation.id },
      { method: 'PATCH', body: { granted_scopes: scopes } });
    const refused = await patch(['content:read', 'submissions:read']);
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ code: 'capability_required', capability: 'forms' });
    expect((await getStore().getDoc<ExtensionInstallation>(paths.extensionInstallation(ORG, SITE, installation.id)))!.granted_scopes).toEqual(['content:read']);
    bind([...ADMIN, 'typeroll.site.forms', 'typeroll.site.publish']);
    const allowed = await patch(['content:read', 'submissions:read', 'deploy:request']);
    expect(allowed.status).toBe(200);
    expect((await getStore().getDoc<ExtensionInstallation>(paths.extensionInstallation(ORG, SITE, installation.id)))!.capabilities).toEqual(['publish', 'forms']);
  });

  it('leaves an installation granted before the provider was bound with what its permission gives', async () => {
    const installation = await installExtension({
      developerOrgId: DEV, ownerOrgId: ORG, siteId: SITE, actorId: 'customer-admin', extensionId: APP, version: '1.0.0', grantedScopes: ['submissions:read'], config: {},
    });
    expect(installation.capabilities).toBeUndefined();
    bind(ADMIN);
    expect((await readSubmissions(installation.id)).status).toBe(404);
  });
});

describe('built-in access', () => {
  it('records nothing and refuses nothing an administrator grants', async () => {
    const made = await install(['submissions:read', 'deploy:request']);
    expect(made.status).toBe(201);
    expect(((await made.json()) as { installation: ExtensionInstallation }).installation.capabilities).toBeUndefined();
  });

  it('intersects an installation\'s recorded capabilities with its permission', () => {
    const extension = (capabilities: ExtensionInstallation['capabilities'] | null) => ({ permission: 'admin' as const, extensionIdentity: { installationId: 'i', scopes: [], capabilities } });
    expect([...siteCapabilities(apiSiteAuthority(extension(null)))].sort()).toEqual(['dns', 'forms', 'publish']);
    expect([...siteCapabilities(apiSiteAuthority(extension(['forms'])))]).toEqual(['forms']);
    expect([...siteCapabilities(apiSiteAuthority({ permission: 'read', extensionIdentity: { installationId: 'i', scopes: [], capabilities: ['publish', 'forms'] } }))]).toEqual(['forms']);
  });
});
