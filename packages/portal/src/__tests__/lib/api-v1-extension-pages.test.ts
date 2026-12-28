// App pages for people below admin: GET /api/v1/sites/{siteId}/extensions
// lists what the portal's sidebar shows them and POST …/launch opens exactly
// those pages. Nothing an administrator configures reaches them.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { paths, type ExtensionInstallation, type ExtensionManifest, type SiteShare } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';

import { getStore } from '../../lib/datastore';
import { withAccessRequest } from '../../lib/organization-access';
import { createApiKey, createPersonalConnection } from '../../lib/api-keys';
import { rememberOrganization } from '../../lib/organization-session';
import { createExtension, installExtension, publishExtensionVersion, saveExtensionVersion } from '../../lib/extensions/registry';
import { openableAdminPages } from '../../lib/extensions/admin-pages';
import { writeShare } from '../../lib/shares';
import { GET as listExtensions } from '../../pages/api/v1/sites/[siteId]/extensions';
import { GET as readExtension } from '../../pages/api/v1/sites/[siteId]/extensions/[installationId]';
import { POST as launch } from '../../pages/api/v1/sites/[siteId]/extensions/[installationId]/launch';
import { ADMIN_USER, EDITOR_USER, OWNER, SIBLING, SITE, addSiteMember, seedOwner, seedSite } from './site-members-fixtures';

type Handler = (context: never) => Promise<Response> | Response;
const DEV = 'developer';
const APP = 'se.vendor.calendar';
const OTHER = 'other-org';
const VIEWER = { userId: 'viewer-user', email: 'viewer@owner.example' };
const MEMBER = { userId: 'site-member', email: 'member@client.example' };
const STRANGER = { userId: 'stranger', email: 'stranger@other.example' };

const PAGES = [
  { id: 'events', label: 'Events', icon: 'Calendar', launch_url: 'https://vendor.example/events', minimum_permission: 'write' },
  { id: 'overview', label: 'Overview', launch_url: 'https://vendor.example/overview', minimum_permission: 'read' },
  { id: 'setup', label: 'Setup', launch_url: 'https://vendor.example/setup', minimum_permission: 'admin' },
] as const;

function manifest(): ExtensionManifest {
  return {
    schema_version: 3, id: APP, name: 'Calendar', version: '1.0.0', runtime_compatibility: '>=0.38.0 <1.0.0', distribution: 'private',
    developer: { name: 'Vendor AB', support_url: 'https://vendor.example/support', privacy_url: 'https://vendor.example/privacy' },
    permissions: [{ scope: 'content:read', reason: 'Reads events.' }],
    config_schema: { type: 'object', properties: { api_secret: { type: 'string', title: 'Secret', format: 'secret' }, calendar: { type: 'string', title: 'Calendar' } } },
    admin: { pages: PAGES.map(page => ({ ...page })) },
    api: { base_url: 'https://93.184.216.34/typeroll', authentication: 'signed_installation', routes: [{ path: '/events', methods: ['GET'] }] },
  } as ExtensionManifest;
}

let installationId = '';

async function call(handler: Handler, token: string, pathname: string, params: Record<string, string>, init: { method?: string; body?: unknown; organization?: string | null } = {}): Promise<Response> {
  const request = new Request(`https://portal.test${pathname}`, {
    method: init.method ?? 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
      ...(init.organization === null ? {} : { 'Typeroll-Organization': init.organization ?? OWNER }),
      ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
  return withAccessRequest(request, async () => handler({ request, params, cookies: { get: () => undefined }, locals: {} } as never));
}
const list = (token: string, site = SITE, organization?: string | null) =>
  call(listExtensions as Handler, token, `/api/v1/sites/${site}/extensions`, { siteId: site }, { organization });
const open = (token: string, pageId: string, organization?: string | null, site = SITE) =>
  call(launch as Handler, token, `/api/v1/sites/${site}/extensions/${installationId}/launch`, { siteId: site, installationId }, { method: 'POST', body: { page_id: pageId }, organization });
const personal = async (userId: string, limits: Parameters<typeof createPersonalConnection>[3] = {}) =>
  (await createPersonalConnection(userId, 'app', 'api_token', limits)).token;
const pageIds = async (response: Response) => {
  expect(response.status).toBe(200);
  return ((await response.json()) as { extensions: Array<{ pages: Array<{ id: string }> }> }).extensions.flatMap(entry => entry.pages.map(page => page.id));
};

beforeEach(async () => {
  makeTmpFixtures();
  await resetDatastore();
  vi.stubEnv('INTEGRATIONS_SECRET_KEY', 'integration-secret-key-longer-than-thirty-two-characters');
  vi.stubEnv('PORTAL_PUBLIC_URL', 'https://portal.test');
  await seedOwner();
  await getStore().setDoc(`${paths.members(OWNER)}/${VIEWER.userId}`, { role: 'editor', email: VIEWER.email });
  for (const person of [ADMIN_USER, EDITOR_USER]) await rememberOrganization(person.userId, OWNER);
  const created = await createExtension({ developerOrgId: DEV, actorId: 'developer-user', id: APP, name: 'Calendar', trustedOrigins: ['https://vendor.example', 'https://93.184.216.34'], allowedSiteIds: [`${OWNER}/${SITE}`] });
  await saveExtensionVersion({ developerOrgId: DEV, extensionId: created.extension.id, actorId: 'developer-user', manifest: manifest() });
  await publishExtensionVersion({ developerOrgId: DEV, extensionId: created.extension.id, version: '1.0.0', verifyAssets: async () => {} });
  const installation = await installExtension({
    developerOrgId: DEV, ownerOrgId: OWNER, siteId: SITE, actorId: 'admin', extensionId: APP, version: '1.0.0',
    grantedScopes: ['content:read'], config: { api_secret: 'synthetic-app-secret', calendar: 'main' }, granterCapabilities: null,
  });
  installationId = installation.id;
});

describe('GET /extensions below admin', () => {
  it('lists an editor the pages they may open, and nothing an administrator configures', async () => {
    const response = await list(await personal(EDITOR_USER.userId));
    expect(response.status).toBe(200);
    const body = await response.json() as { extensions: Array<Record<string, unknown>> };
    expect(body).toEqual({ extensions: [{
      id: installationId, extension_id: APP, name: 'Calendar', developer: { name: 'Vendor AB' }, status: 'enabled',
      pages: [
        { id: 'events', label: 'Events', icon: 'Calendar', minimum_permission: 'write', native: false },
        { id: 'overview', label: 'Overview', minimum_permission: 'read', native: false },
      ],
    }] });
    const text = JSON.stringify(body);
    for (const leaked of ['synthetic-app-secret', 'config', 'granted_scopes', 'manifest', 'launch_url', 'vendor.example', 'credential', 'installed_by', 'developer_org_id']) {
      expect(text).not.toContain(leaked);
    }
    // One installation stays with administrators.
    const one = await call(readExtension as Handler, await personal(EDITOR_USER.userId), `/api/v1/sites/${SITE}/extensions/${installationId}`, { siteId: SITE, installationId });
    expect(one.status).toBe(403);
  });

  it('keeps the whole installation for an administrator, with the same pages field', async () => {
    const response = await list(await personal(ADMIN_USER.userId));
    const [entry] = ((await response.json()) as { extensions: Array<Record<string, any>> }).extensions;
    expect(entry).toMatchObject({ id: installationId, granted_scopes: ['content:read'], manifest: { name: 'Calendar' }, version_status: 'published' });
    expect(entry!.pages.map((page: { id: string }) => page.id)).toEqual(['events', 'overview', 'setup']);
    expect(JSON.stringify(entry)).not.toContain('synthetic-app-secret');
  });

  it('lists a reader only the pages that ask for read, as the sidebar does', async () => {
    await getStore().setDoc(paths.org(OTHER), { name: 'Other' });
    await writeShare({ id: 'share-1', site_id: SITE, owner_org_id: OWNER, shared_with_org_id: OTHER, permission: 'read', created_at: Date.now(), created_by: 'owner@owner.example' } satisfies SiteShare);
    const key = await createApiKey({ orgId: OTHER, siteId: null, name: 'org', createdBy: 'owner@other.example' });
    expect(await pageIds(await list(key.token, SITE, null))).toEqual(['overview']);
    // The rule itself, as the sidebar asks it.
    const installation = await getStore().getDoc<ExtensionInstallation>(paths.extensionInstallation(OWNER, SITE, installationId));
    expect(openableAdminPages(installation!, manifest(), 'read').map(page => page.id)).toEqual(['overview']);
    expect(openableAdminPages({ status: 'disabled' }, manifest(), 'admin')).toEqual([]);
  });

  it('lists nothing of a disabled app, or of an app without a page the caller may open', async () => {
    const editor = await personal(EDITOR_USER.userId);
    await getStore().updateDoc(paths.extensionInstallation(OWNER, SITE, installationId), { status: 'disabled' });
    expect(await (await list(editor)).json()).toEqual({ extensions: [] });
    expect((await open(editor, 'events')).status).toBe(404);
  });

  it('refuses a site member, another Organization and a Site without the app', async () => {
    await addSiteMember(MEMBER, 'editor', ['publish']);
    const member = await personal(MEMBER.userId);
    expect((await list(member)).status).toBe(403);
    expect((await open(member, 'overview')).status).toBe(403);

    await getStore().setDoc(paths.org(OTHER), { name: 'Other' });
    await getStore().setDoc(`${paths.members(OTHER)}/${STRANGER.userId}`, { role: 'owner', email: STRANGER.email });
    await seedSite(OTHER, 'their-site');
    const stranger = await personal(STRANGER.userId);
    expect((await list(stranger)).status).toBe(404);
    expect((await list(stranger, SITE, OTHER)).status).toBe(404);
    expect((await open(stranger, 'overview')).status).toBe(404);

    // The app is installed on one Site: the sibling lists none, and its installation cannot be opened from there.
    const editor = await personal(EDITOR_USER.userId);
    expect(await (await list(editor, SIBLING)).json()).toEqual({ extensions: [] });
    expect((await open(editor, 'events', undefined, SIBLING)).status).toBe(404);
  });
});

describe('POST /extensions/{id}/launch', () => {
  it('opens exactly the pages the list names', async () => {
    const editor = await personal(EDITOR_USER.userId);
    const listed = await pageIds(await list(editor));
    for (const page of PAGES) {
      const response = await open(editor, page.id);
      expect([page.id, response.status]).toEqual([page.id, listed.includes(page.id) ? 200 : 403]);
    }
    const opened = await (await open(editor, 'events')).json() as { launch_url: string; form: Record<string, string>; code: string };
    expect(opened).toMatchObject({ launch_url: 'https://vendor.example/events', method: 'POST', form: { installation_id: installationId, page_id: 'events' } });
    expect(opened.form.code).toBe(opened.code);
  });

  it('lets a reader open a page that asks for read, and no other', async () => {
    await getStore().setDoc(paths.org(OTHER), { name: 'Other' });
    await writeShare({ id: 'share-1', site_id: SITE, owner_org_id: OWNER, shared_with_org_id: OTHER, permission: 'read', created_at: Date.now(), created_by: 'owner@owner.example' } satisfies SiteShare);
    const key = await createApiKey({ orgId: OTHER, siteId: null, name: 'org', createdBy: 'owner@other.example' });
    expect((await open(key.token, 'overview', null)).status).toBe(200);
    expect((await open(key.token, 'events', null)).status).toBe(403);
    expect((await open(key.token, 'setup', null)).status).toBe(403);
  });

  it('treats a read-only token as a reader, and refuses an archived Site as before', async () => {
    const readOnly = await personal(ADMIN_USER.userId, { read_only: true });
    expect(await pageIds(await list(readOnly))).toEqual(['overview']);
    expect((await open(readOnly, 'overview')).status).toBe(200);
    expect((await open(readOnly, 'events')).status).toBe(403);
    expect((await open(readOnly, 'setup')).status).toBe(403);
    await getStore().updateDoc(paths.site(OWNER, SITE), { lifecycle: { status: 'archived', archived_at: '2026-06-01T00:00:00.000Z', archived_by: 'owner' } });
    expect((await open(await personal(ADMIN_USER.userId), 'overview')).status).toBe(409);
  });
});
