// Site records of apps: record types declared in an app manifest, in the
// app's own namespace, through the real registry, v1 routes and MCP tools.
// Covers manifest validation and additive-only changes, the record scopes
// (and their absence), reading another app's shareable types, sensitive
// fields, the 30 read-only days after uninstalling, records as build
// derivation input, newest-first lists and the types the portal lists.
// Nothing reaches the network.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import JSZip from 'jszip';
import type { APIRoute } from 'astro';
import {
  MAIN_VERSION_ID, extensionRecordTypeChanges, paths, validateExtensionManifest,
  type ExtensionManifest, type ExtensionScope, type ExtensionRecordTypeDeclaration, type Site,
} from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { getStore } from '../../lib/datastore';
import { createExtension, installExtension, publishExtensionVersion, saveExtensionVersion, setExtensionInstallationStatus, uninstallExtension } from '../../lib/extensions/registry';
import { rotateInstallationCredential } from '../../lib/extensions/auth';
import { extensionGrantedScope } from '../../lib/api-auth';
import { ALL_TOOLS } from '@typeroll/mcp-server/server';
import { TyperollClient } from '@typeroll/mcp-server/client';

const ORG = 'ownerorg';
const SITE = 'mysite';
const DIRECTORY = 'com.example.directory';
const SEO = 'com.example.seo';
let adminToken = '';
let editorToken = '';
let viewerToken = '';

beforeEach(async () => {
  makeTmpFixtures();
  await resetDatastore();
  vi.stubEnv('PORTAL_PUBLIC_URL', 'https://portal.example.test');
  vi.stubEnv('INTEGRATIONS_SECRET_KEY', 'integration-secret-key-longer-than-thirty-two-characters');
  const s = getStore();
  await s.setDoc(paths.site(ORG, SITE), { name: 'My Site', created_at: new Date().toISOString() } satisfies Partial<Site>);
  await s.setDoc(paths.version(ORG, SITE, MAIN_VERSION_ID), { name: 'Main', kind: 'main', created_at: new Date().toISOString(), robots_blocked: false });
  await s.setDoc(paths.settings(ORG, SITE), { site_name: 'My Site', language: 'en' });
  const { createApiKey } = await import('../../lib/api-keys');
  const { writeShare } = await import('../../lib/shares');
  adminToken = (await createApiKey({ orgId: ORG, siteId: SITE, name: 'admin', createdBy: 'admin' })).token;
  await writeShare({ id: 'share-r', site_id: SITE, owner_org_id: ORG, shared_with_org_id: 'viewerorg', permission: 'read', created_at: Date.now(), created_by: 'owner@example.com' });
  await writeShare({ id: 'share-w', site_id: SITE, owner_org_id: ORG, shared_with_org_id: 'editororg', permission: 'write', created_at: Date.now(), created_by: 'owner@example.com' });
  viewerToken = (await createApiKey({ orgId: 'viewerorg', siteId: null, name: 'viewer', createdBy: 'viewer' })).token;
  editorToken = (await createApiKey({ orgId: 'editororg', siteId: null, name: 'editor', createdBy: 'editor' })).token;
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.useRealTimers(); });

// ── Fixtures ───────────────────────────────────────────────────────────────

/** A directory app's contact people: private, never published as they are. */
const contact: ExtensionRecordTypeDeclaration = {
  type: 'contact', label: 'Contact person', description: 'Who to call at a listed business. Never published.', shape: 'entry',
  schema: { type: 'object', additionalProperties: false, required: ['business'], properties: {
    business: { type: 'string', maxLength: 200, title: 'Business' },
    person: { type: 'string', maxLength: 200, title: 'Person' },
    phone: { type: 'string', maxLength: 40, title: 'Phone' },
    verified: { type: 'boolean', title: 'Verified' },
  } },
  filterable: ['verified'], sensitive: ['person', 'phone'], publishable: ['phone'], title_field: 'business', page_link: 'optional', shareable: true,
};
/** Notes the directory keeps to itself. */
const note: ExtensionRecordTypeDeclaration = {
  type: 'note', label: 'Verification note', description: 'How a listing was checked.', shape: 'entry',
  schema: { type: 'object', additionalProperties: false, required: ['text'], properties: { text: { type: 'string', maxLength: 2_000 } } },
};

function manifest(id: string, options: { version?: string; scopes?: ExtensionScope[]; optional?: ExtensionScope[]; recordTypes?: ExtensionRecordTypeDeclaration[]; derivation?: string[] | 'without_records'; guidance?: string } = {}): ExtensionManifest {
  const scopes = [...new Set<ExtensionScope>([...(options.derivation ? ['content:read' as const] : []), ...(options.scopes ?? [])])];
  return {
    schema_version: 3, id, name: id === DIRECTORY ? 'Directory app' : 'SEO app', version: options.version ?? '1.0.0', runtime_compatibility: '>=0.38.0 <1.0.0', distribution: 'private',
    developer: { name: 'Example Apps', support_url: 'https://apps.example/support', privacy_url: 'https://apps.example/privacy' },
    permissions: scopes.map(scope => ({ scope, reason: `Needs ${scope}.` })),
    api: { base_url: 'https://93.184.216.34/typeroll', authentication: 'signed_installation', routes: [{ path: '/hooks', methods: ['POST'] }] },
    ...(options.guidance ? { documentation: { url: 'https://apps.example/docs', agent_instructions: options.guidance } } : {}),
    ...(options.recordTypes ? { record_types: options.recordTypes } : {}),
    ...(options.derivation ? { build_derivation: { input_format: 'frozen_publication_v1' as const, path: '/derive', sources: ['example.listings'],
      ...(options.derivation !== 'without_records' ? { record_types: options.derivation } : {}) } } : {}),
  };
}

async function publish(id: string, options: Parameters<typeof manifest>[1] = {}) {
  if (!await getStore().getDoc(paths.extension('apps-dev', id))) {
    await createExtension({ developerOrgId: 'apps-dev', actorId: 'dev', id, name: id, trustedOrigins: ['https://apps.example', 'https://93.184.216.34'], allowedSiteIds: [`${ORG}/${SITE}`] });
  }
  await saveExtensionVersion({ developerOrgId: 'apps-dev', extensionId: id, actorId: 'dev', manifest: manifest(id, options) });
  return publishExtensionVersion({ developerOrgId: 'apps-dev', extensionId: id, version: options.version ?? '1.0.0', verifyAssets: async () => {} });
}

/** Publish and install an app with these grants; returns the installation and its credential's headers. */
async function app(id: string, options: Parameters<typeof manifest>[1] & { grant?: ExtensionScope[] } = {}) {
  await publish(id, options);
  const installation = await installExtension({ developerOrgId: 'apps-dev', ownerOrgId: ORG, siteId: SITE, actorId: 'admin', extensionId: id, version: options.version ?? '1.0.0', grantedScopes: options.grant ?? options.scopes ?? [], config: {} });
  const { credential } = await rotateInstallationCredential({ ownerOrgId: ORG, siteId: SITE, installationId: installation.id, actorId: 'admin' });
  return { installation, headers: { authorization: `Bearer ${credential}`, 'x-typeroll-organization-id': ORG, 'x-typeroll-installation-id': installation.id } };
}

type Method = 'GET' | 'POST' | 'PATCH';
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

/** Call a v1 route module directly, as the router would. */
async function call(method: Method, rest: string, body?: unknown, headers: Record<string, string> = bearer(adminToken)): Promise<{ status: number; json: any }> {
  const [pathname, search = ''] = rest.split('?');
  const segments = pathname!.split('/').filter(Boolean);
  const params: Record<string, string> = { siteId: SITE };
  let route: string;
  if (segments[0] === 'notebook') route = 'notebook/index';
  else if (segments.length === 1) route = 'records/index';
  else {
    [, params.namespace, params.type, params.recordId, , params.revId] = segments as [string, string, string, string, string, string];
    route = segments.length === 3 ? 'records/[namespace]/[type]/index'
      : segments.length === 4 ? 'records/[namespace]/[type]/[recordId]'
        : segments.length === 5 ? 'records/[namespace]/[type]/[recordId]/revisions/index'
          : segments.length === 6 ? 'records/[namespace]/[type]/[recordId]/revisions/[revId]'
            : 'records/[namespace]/[type]/[recordId]/revisions/[revId]/restore';
    for (const key of Object.keys(params)) if (params[key] === undefined) delete params[key];
  }
  const mod = (await import(/* @vite-ignore */ `../../pages/api/v1/sites/[siteId]/${route}`)) as Partial<Record<Method, APIRoute>>;
  const request = new Request(`http://localhost/api/v1/sites/${SITE}/${pathname}${search ? `?${search}` : ''}`, {
    method, headers: { 'content-type': 'application/json', ...headers }, body: body != null ? JSON.stringify(body) : undefined,
  });
  const response = await mod[method]!({ request, params, cookies: { get: () => undefined }, locals: {} } as never) as Response;
  return { status: response.status, json: await response.json().catch(() => null) };
}

const addContact = (data: Record<string, unknown>, headers = bearer(editorToken)) => call('POST', `records/${DIRECTORY}/contact`, { data }, headers);

// ── Manifest ───────────────────────────────────────────────────────────────

describe('record types in the app manifest', () => {
  it('accepts declarations in the app namespace and names every problem', () => {
    expect(validateExtensionManifest(manifest(DIRECTORY, { recordTypes: [contact, note], derivation: ['contact'] })).errors).toEqual([]);
    const errors = validateExtensionManifest(manifest(DIRECTORY, { recordTypes: [
      { ...contact, namespace: 'notebook' } as never,
      { ...note, publishable: ['text'] },
      { ...note, type: 'note' },
      { ...note, type: 'Bad', invented: true } as never,
    ], derivation: ['missing'] })).errors;
    expect(errors).toEqual(expect.arrayContaining([
      'record_types[0].namespace is not supported: the namespace is always the app id',
      'record_types[1]: publishable field text must be one of the sensitive fields',
      'record_types[2].type note is declared twice',
      'record_types[3].invented is not supported',
      'record_types[3]: type must be lowercase letters, digits and _, starting with a letter',
      'build_derivation.record_types names missing, which record_types does not declare',
    ]));
  });

  it('lets a release add fields and types, and names what removing, renaming or narrowing breaks', () => {
    const before = { id: DIRECTORY, record_types: [contact, note] };
    const added = { id: DIRECTORY, record_types: [{ ...contact, schema: { ...contact.schema, properties: { ...contact.schema.properties, email: { type: 'string' as const } } } }, note, { ...note, type: 'tag' }] };
    expect(extensionRecordTypeChanges(before, added)).toEqual([]);
    const { phone: _phone, ...withoutPhone } = contact.schema.properties;
    const broken = { id: DIRECTORY, record_types: [{
      ...contact, sensitive: ['person'], publishable: [],
      schema: { ...contact.schema, required: ['business', 'person'], properties: { ...withoutPhone, verified: { type: 'string' as const } } },
    }] };
    expect(extensionRecordTypeChanges(before, broken)).toEqual(expect.arrayContaining([
      'record type note was removed',
      'record type contact: field phone was removed or renamed',
      'record type contact: field verified changed from boolean to string',
      'record type contact: field person became required, which records without it would fail',
      'record type contact: field phone is no longer sensitive',
    ]));
  });

  it('refuses to publish a release that is not additive', async () => {
    await publish(DIRECTORY, { recordTypes: [contact, note] });
    const { person: _person, ...rest } = contact.schema.properties;
    await expect(publish(DIRECTORY, { version: '1.1.0', recordTypes: [{ ...contact, sensitive: ['phone'], publishable: ['phone'], schema: { ...contact.schema, properties: rest } }, note] }))
      .rejects.toMatchObject({ status: 409, code: 'record_types_not_additive', message: expect.stringContaining('field person was removed or renamed') });
    await expect(publish(DIRECTORY, { version: '1.2.0', recordTypes: [contact, note, { ...note, type: 'tag' }] })).resolves.toMatchObject({ status: 'published' });
  });
});

// ── Types, scopes and namespaces ───────────────────────────────────────────

describe('an app\'s record types on the Site', () => {
  it('lists the types of an installed app with its guidance, for people and for MCP', async () => {
    await app(DIRECTORY, { recordTypes: [contact, note], guidance: 'Record a contact person for each listed business you verify.' });
    const listed = await call('GET', `records?namespace=${DIRECTORY}`, undefined, bearer(viewerToken));
    expect(listed.json.types.map((type: { type: string }) => type.type)).toEqual(['contact', 'note']);
    expect(listed.json.types[0]).toMatchObject({ namespace: DIRECTORY, writable: false, shareable: true, publishable: ['phone'], app: { id: DIRECTORY, name: 'Directory app', status: 'enabled' } });
    expect(listed.json.apps).toEqual([expect.objectContaining({ id: DIRECTORY, guidance: 'Record a contact person for each listed business you verify.', documentation_url: 'https://apps.example/docs' })]);
    expect((await call('GET', 'records', undefined, bearer(editorToken))).json.types.filter((type: { namespace: string }) => type.namespace === DIRECTORY).every((type: { writable: boolean }) => type.writable)).toBe(true);

    // The MCP tool answers the same, through the real route.
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      const route = await import('../../pages/api/v1/sites/[siteId]/records/index') as unknown as Record<string, APIRoute>;
      return route[init?.method ?? 'GET']!({ request: new Request(String(input), init), params: { siteId: SITE }, cookies: { get: () => undefined }, locals: {} } as never);
    }) as typeof fetch;
    const tool = ALL_TOOLS.find(item => item.name === 'list_site_record_types')!;
    const result = await tool.handler({} as never, { client: new TyperollClient({ baseUrl: 'https://portal.example', apiKey: viewerToken, fetchImpl }), siteId: SITE });
    const body = JSON.parse(result.content[0]!.text);
    expect(body.types.map((type: { namespace: string; type: string }) => `${type.namespace}/${type.type}`)).toEqual(expect.arrayContaining(['notebook/rule', `${DIRECTORY}/contact`, `${DIRECTORY}/note`]));
    expect(body.apps[0].guidance).toContain('contact person');
  });

  it('applies role permissions to the generic record routes in an app namespace', async () => {
    await app(DIRECTORY, { recordTypes: [contact, note] });
    expect((await addContact({ business: 'Bakery' }, bearer(viewerToken))).status).toBe(403);
    const added = await addContact({ business: 'Bakery', person: 'Eva', phone: '+46 1' });
    expect(added.status).toBe(201);
    expect((await call('POST', `records/${DIRECTORY}/contact`, { data: { business: 'x', invented: 1 } })).status).toBe(400);
    expect((await call('GET', `records/${DIRECTORY}/missing`)).status).toBe(404);
  });

  it('needs the record scopes: none, read, write', async () => {
    expect(extensionGrantedScope(`/api/v1/sites/${SITE}/records/${DIRECTORY}/contact`, 'GET', [])).toBeNull();
    expect(extensionGrantedScope(`/api/v1/sites/${SITE}/records/${DIRECTORY}/contact`, 'GET', ['site:records:read'])).toBe('site:records:read');
    expect(extensionGrantedScope(`/api/v1/sites/${SITE}/records/${DIRECTORY}/contact`, 'POST', ['site:records:read'])).toBeNull();
    expect(extensionGrantedScope(`/api/v1/sites/${SITE}/records/${DIRECTORY}/contact/x/revisions/y/restore`, 'POST', ['site:records:write'])).toBeNull();
    expect(extensionGrantedScope(`/api/v1/sites/${SITE}/records/notebook/rule`, 'GET', ['site:records:read'])).toBeNull();
    expect(extensionGrantedScope(`/api/v1/sites/${SITE}/notebook`, 'GET', ['site:notebook:read'])).toBe('site:notebook:read');

    const none = await app(DIRECTORY, { recordTypes: [contact, note], scopes: ['content:read'] });
    expect((await call('GET', `records/${DIRECTORY}/note`, undefined, none.headers)).status).toBe(403);
    await uninstallExtension({ ownerOrgId: ORG, siteId: SITE, installationId: none.installation.id, actorId: 'admin' });

    const reader = await app(SEO, { recordTypes: [note], scopes: ['site:records:read'] });
    await call('POST', `records/${SEO}/note`, { data: { text: 'Checked by phone' } });
    expect((await call('GET', `records/${SEO}/note`, undefined, reader.headers)).json.records).toHaveLength(1);
    expect((await call('POST', `records/${SEO}/note`, { data: { text: 'x' } }, reader.headers)).status).toBe(403);
    // Its own types only, not the notebook without its scope.
    expect((await call('GET', 'records', undefined, reader.headers)).json.types.map((type: { namespace: string }) => type.namespace)).toEqual([SEO]);
    expect((await call('GET', 'records/notebook/rule', undefined, reader.headers)).status).toBe(403);
  });

  it('writes its own records with site:records:write, and the notebook only with the notebook scopes', async () => {
    const writer = await app(DIRECTORY, { recordTypes: [contact, note], scopes: ['site:records:write', 'site:notebook:read'] });
    const added = await call('POST', `records/${DIRECTORY}/note`, { data: { text: 'Called the owner' } }, writer.headers);
    expect(added.status).toBe(201);
    expect(added.json.record.created_by).toContain('extension:');
    expect((await call('GET', `records/${DIRECTORY}/note`, undefined, writer.headers)).json.records).toHaveLength(1);
    expect((await call('GET', 'records/notebook/rule', undefined, writer.headers)).status).toBe(200);
    const refused = await call('POST', 'records/notebook/rule', { data: { text: 'x', area: 'writing', approved_by: 'Anna' } }, writer.headers);
    expect(refused.status).toBe(403);

    const notebookWriter = await app(SEO, { recordTypes: [note], scopes: ['site:notebook:write'] });
    expect((await call('POST', 'records/notebook/decision', { data: { decision: 'Target Uppsala first' } }, notebookWriter.headers)).status).toBe(201);
    expect((await call('GET', `records/${DIRECTORY}/note`, undefined, notebookWriter.headers)).status).toBe(403);
  });

  it('lets a contract release request record scopes as optional permissions', async () => {
    const validation = validateExtensionManifest({ ...manifest(DIRECTORY, { recordTypes: [note] }), contract: 1, permissions: [{ scope: 'site:records:write', reason: 'Notes', optional: true }] });
    expect(validation.errors).toEqual([]);
  });
});

describe('another app\'s records', () => {
  it('are read only when shareable and granted, without sensitive fields, and never written', async () => {
    await app(DIRECTORY, { recordTypes: [contact, note] });
    const id = (await addContact({ business: 'Bakery', person: 'Eva', phone: '+46 1', verified: true })).json.record.id;
    await call('POST', `records/${DIRECTORY}/note`, { data: { text: 'Private' } });

    const seo = await app(SEO, { recordTypes: [note], scopes: ['site:records:read', 'site:records:shared:read'] });
    const listed = await call('GET', `records/${DIRECTORY}/contact`, undefined, seo.headers);
    expect(listed.status).toBe(200);
    expect(listed.json.records[0].data).toEqual({ business: 'Bakery', verified: true });
    const read = await call('GET', `records/${DIRECTORY}/contact/${id}`, undefined, seo.headers);
    expect(read.json.record.data).toEqual({ business: 'Bakery', verified: true });
    expect(read.json.record.hidden_fields).toEqual(['person', 'phone']);
    const notShared = await call('GET', `records/${DIRECTORY}/note`, undefined, seo.headers);
    expect(notShared).toMatchObject({ status: 403, json: { error: expect.stringContaining('does not share') } });
    expect((await call('POST', `records/${DIRECTORY}/contact`, { data: { business: 'x' } }, seo.headers)).status).toBe(403);
    expect((await call('GET', 'records', undefined, seo.headers)).json.types.map((type: { namespace: string; type: string }) => `${type.namespace}/${type.type}`)).toEqual([`${DIRECTORY}/contact`, `${SEO}/note`]);
  });

  it('are refused without site:records:shared:read', async () => {
    await app(DIRECTORY, { recordTypes: [contact] });
    const seo = await app(SEO, { recordTypes: [note], scopes: ['site:records:read'] });
    expect((await call('GET', `records/${DIRECTORY}/contact`, undefined, seo.headers)).status).toBe(403);
  });
});

describe('sensitive fields of app records', () => {
  it('follow the type\'s sensitive_read for people and apps, and site:records:sensitive:read for the app itself', async () => {
    const plain = await app(DIRECTORY, { recordTypes: [contact], scopes: ['site:records:read', 'site:records:write', 'site:records:sensitive:read'], grant: ['site:records:read', 'site:records:write'] });
    const id = (await addContact({ business: 'Bakery', person: 'Eva', phone: '+46 1' })).json.record.id;
    // sensitive_read defaults to admin: an editor and the app without the grant do not see them.
    expect((await call('GET', `records/${DIRECTORY}/contact/${id}`, undefined, bearer(editorToken))).json.record.hidden_fields).toEqual(['person', 'phone']);
    expect((await call('GET', `records/${DIRECTORY}/contact/${id}`)).json.record.data.person).toBe('Eva');
    expect((await call('GET', `records/${DIRECTORY}/contact/${id}`, undefined, plain.headers)).json.record.hidden_fields).toEqual(['person', 'phone']);
    // A site administrator grants the sensitive scope.
    const { updateExtensionInstallation } = await import('../../lib/extensions/registry');
    await updateExtensionInstallation({ ownerOrgId: ORG, siteId: SITE, installationId: plain.installation.id, actorId: 'admin', grantedScopes: ['site:records:read', 'site:records:write', 'site:records:sensitive:read'] });
    const { headers } = { headers: { ...plain.headers, authorization: `Bearer ${(await rotateInstallationCredential({ ownerOrgId: ORG, siteId: SITE, installationId: plain.installation.id, actorId: 'admin' })).credential}` } };
    expect((await call('GET', `records/${DIRECTORY}/contact/${id}`, undefined, headers)).json.record.data).toMatchObject({ person: 'Eva', phone: '+46 1' });
    // Lists never hold them.
    expect((await call('GET', `records/${DIRECTORY}/contact`, undefined, headers)).json.records[0].hidden_fields).toEqual(['person', 'phone']);
  });
});

// ── Disabled and uninstalled ───────────────────────────────────────────────

describe('after an app is disabled or uninstalled', () => {
  it('keeps its records read-only while disabled', async () => {
    const { installation } = await app(DIRECTORY, { recordTypes: [contact] });
    await addContact({ business: 'Bakery' });
    await setExtensionInstallationStatus({ ownerOrgId: ORG, siteId: SITE, installationId: installation.id, actorId: 'admin', status: 'disabled' });
    const types = (await call('GET', `records?namespace=${DIRECTORY}`)).json;
    expect(types.types[0]).toMatchObject({ writable: false, read_only: { reason: 'app_disabled' } });
    expect((await call('GET', `records/${DIRECTORY}/contact`)).json.records).toHaveLength(1);
    expect(await addContact({ business: 'Cafe' })).toMatchObject({ status: 409, json: { code: 'record_type_read_only' } });
  });

  it('keeps them read-only and in the export for 30 days after uninstalling, then deletes them', async () => {
    const { installation } = await app(DIRECTORY, { recordTypes: [contact] });
    const id = (await addContact({ business: 'Bakery', person: 'Eva' })).json.record.id;
    await call('PATCH', `records/${DIRECTORY}/contact/${id}`, { data: { verified: true } });
    await uninstallExtension({ ownerOrgId: ORG, siteId: SITE, installationId: installation.id, actorId: 'admin' });

    const type = (await call('GET', `records?namespace=${DIRECTORY}`)).json.types[0];
    expect(type).toMatchObject({ writable: false, read_only: { reason: 'app_uninstalled' }, app: { status: 'uninstalled' } });
    expect(Date.parse(type.read_only.delete_after) - Date.now()).toBeGreaterThan(29 * 86_400_000);
    expect((await call('GET', `records/${DIRECTORY}/contact/${id}`)).json.record.data.business).toBe('Bakery');
    expect(await call('PATCH', `records/${DIRECTORY}/contact/${id}`, { data: { verified: false } })).toMatchObject({ status: 409, json: { code: 'record_type_read_only' } });
    const { buildContentExport } = await import('../../lib/export');
    const exported = async () => Object.keys((await JSZip.loadAsync((await buildContentExport(ORG, SITE, MAIN_VERSION_ID)).zip)).files);
    expect(await exported()).toContain(`${paths.siteRecord(ORG, SITE, DIRECTORY, 'contact', id)}.json`);

    // 31 days later the first read deletes them: records, revisions and index.
    vi.useFakeTimers({ now: Date.now() + 31 * 86_400_000, toFake: ['Date'] });
    expect((await call('GET', `records?namespace=${DIRECTORY}`)).json.types).toEqual([]);
    expect(await getStore().getDoc(paths.siteRecord(ORG, SITE, DIRECTORY, 'contact', id))).toBeNull();
    expect(await getStore().listDocs(paths.siteRecordRevisions(ORG, SITE, DIRECTORY, 'contact', id))).toEqual([]);
    expect(await getStore().getDoc(paths.siteRecordNamespace(ORG, SITE, DIRECTORY))).toBeNull();
    expect((await exported()).some(name => name.includes(`/records/${DIRECTORY}/`))).toBe(false);
    const stored = await getStore().getDoc<{ records_deleted_at?: string }>(paths.extensionInstallation(ORG, SITE, installation.id));
    expect(stored?.records_deleted_at).toBeTruthy();
    const audit = await getStore().listDocs<{ action: string; metadata?: { records?: number } }>(paths.extensionAudit(ORG, SITE));
    expect(audit.find(event => event.action === 'extension.records_deleted')?.metadata?.records).toBe(1);
  });

  it('makes them writable again when the app is installed again within the 30 days', async () => {
    const first = await app(DIRECTORY, { recordTypes: [contact] });
    await addContact({ business: 'Bakery' });
    await uninstallExtension({ ownerOrgId: ORG, siteId: SITE, installationId: first.installation.id, actorId: 'admin' });
    await installExtension({ developerOrgId: 'apps-dev', ownerOrgId: ORG, siteId: SITE, actorId: 'admin', extensionId: DIRECTORY, version: '1.0.0', grantedScopes: [], config: {} });
    expect((await addContact({ business: 'Cafe' })).status).toBe(201);
    expect((await call('GET', `records/${DIRECTORY}/contact`)).json.records).toHaveLength(2);
  });
});

// ── Build derivation ───────────────────────────────────────────────────────

describe('records as build derivation input', () => {
  async function providers() {
    const installations = await getStore().listDocs<{ extension_id: string; version: string }>(paths.extensionInstallations(ORG, SITE));
    const { derivationProvidersFor } = await import('../../lib/publishing/derivation-providers');
    return derivationProvidersFor(ORG, SITE, { installations: installations.map(item => ({ installation_id: item.id, extension_id: item.extension_id, version: item.version, public_config: {} })) as never });
  }

  it('sends the declared types of its own namespace, without unpublishable sensitive fields', async () => {
    await app(DIRECTORY, { recordTypes: [contact, note], derivation: ['contact'], scopes: ['content:read'] });
    const id = (await addContact({ business: 'Bakery', person: 'Eva', phone: '+46 1', verified: true })).json.record.id;
    await call('POST', `records/${DIRECTORY}/note`, { data: { text: 'NOTE-MARKER' } });
    await call('POST', 'records/notebook/rule', { data: { text: 'NOTEBOOK-MARKER', area: 'writing', approved_by: 'Anna' } });
    const [provider] = await providers();
    expect(provider!.records).toEqual({ contact: [{ id, page_id: null, data: { business: 'Bakery', phone: '+46 1', verified: true }, updated_at: expect.any(String) }] });
    expect(JSON.stringify(provider!.records)).not.toMatch(/Eva|NOTE-MARKER|NOTEBOOK-MARKER/);

    // The records travel in the scoped input and its digest, so a change derives again.
    const { runBuildDerivations, derivationInputDigest, stableDigest } = await import('../../lib/publishing/build-derivation');
    let sent: any;
    const content = { version_id: 'main', pages: [], content_types: [] };
    await runBuildDerivations({ org_id: ORG, site_id: SITE, version_id: 'main', content, content_digest: stableDigest(content), config_digest: '', provider_version: '' }, [{
      ...provider!, request: async input => { sent = input; return { input_digest: derivationInputDigest(input), sources: [{ id: 'example.listings', records: [] }], receipts: [] }; },
    }]);
    expect(sent.records.contact[0].data.phone).toBe('+46 1');
    expect(sent.records_digest).toBe(stableDigest(provider!.records));
    expect(derivationInputDigest(sent)).not.toBe(derivationInputDigest({ ...sent, records_digest: undefined }));
  });

  it('sends no records to a derivation that did not declare them, and keeps them out of the content snapshot', async () => {
    await app(DIRECTORY, { recordTypes: [contact], derivation: 'without_records', scopes: ['content:read'] });
    await addContact({ business: 'SNAPSHOT-MARKER' });
    const [provider] = await providers();
    expect(provider!.records).toBeUndefined();
    const { contentSnapshot } = await import('../../lib/export');
    const snapshot = await contentSnapshot(getStore(), ORG, SITE, MAIN_VERSION_ID);
    expect(JSON.stringify([...snapshot.values()])).not.toContain('SNAPSHOT-MARKER');
  });
});

// ── Newest first ───────────────────────────────────────────────────────────

describe('newest-first lists', () => {
  it('pages the log from the newest entry, with filters, and keeps oldest-first as the default', async () => {
    for (const n of [1, 2, 3, 4, 5]) await call('POST', 'records/notebook/log', { data: { summary: `Entry ${n}` } });
    const first = await call('GET', 'records/notebook/log?order=newest&limit=2');
    expect(first.json.records.map((r: { data: { summary: string } }) => r.data.summary)).toEqual(['Entry 5', 'Entry 4']);
    const second = await call('GET', `records/notebook/log?order=newest&limit=2&cursor=${first.json.next_cursor}`);
    expect(second.json.records.map((r: { data: { summary: string } }) => r.data.summary)).toEqual(['Entry 3', 'Entry 2']);
    const third = await call('GET', `records/notebook/log?order=newest&limit=2&cursor=${second.json.next_cursor}`);
    expect(third.json).toMatchObject({ records: [{ data: { summary: 'Entry 1' } }], next_cursor: null, total: 5 });
    expect((await call('GET', 'records/notebook/log?limit=2')).json.records.map((r: { data: { summary: string } }) => r.data.summary)).toEqual(['Entry 1', 'Entry 2']);

    for (const [text, status] of [['Q1', 'open'], ['Q2', 'answered'], ['Q3', 'open'], ['Q4', 'answered']]) await call('POST', 'records/notebook/question', { data: { text, status } });
    expect((await call('GET', 'records/notebook/question?order=newest&filter.status=open')).json.records.map((r: { data: { text: string } }) => r.data.text)).toEqual(['Q3', 'Q1']);
    expect((await call('GET', 'records/notebook/log?order=sideways')).status).toBe(400);
    expect((await call('GET', 'records/notebook/log?order=newest&cursor=abc')).status).toBe(400);
  });

  it('keeps a record\'s place when it is changed, superseded or restored', async () => {
    const a = (await call('POST', 'records/notebook/rule', { data: { text: 'A', area: 'writing', approved_by: 'Anna' } })).json.record;
    await call('POST', 'records/notebook/rule', { data: { text: 'B', area: 'writing', approved_by: 'Anna' } });
    await call('PATCH', `records/notebook/rule/${a.id}`, { data: { text: 'A2' } });
    await call('POST', 'records/notebook/rule', { data: { text: 'C', area: 'writing', approved_by: 'Anna' }, supersedes: a.id });
    const listed = await call('GET', 'records/notebook/rule?order=newest&include_superseded=true');
    expect(listed.json.records.map((r: { data: { text: string } }) => r.data.text)).toEqual(['C', 'B', 'A2']);
  });
});
