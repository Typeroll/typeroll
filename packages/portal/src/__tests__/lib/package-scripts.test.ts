// A package can carry JavaScript that runs in visitors' browsers: a block
// type's script and block fields a type declares as code (the JavaScript of
// a core/embed block). Inspect lists each one in plan.scripts and sets
// needs.scripts; importing such a package through the portal or v1 route
// needs options.allow_scripts: true on top of write permission. A package
// without scripts imports as before. Offline: no media, no network.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAIN_VERSION_ID, paths, type SharePermission } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { getStore } from '../../lib/datastore';
import { vstore } from '../../lib/version-store';
import { createBlockTemplate, listBlockTemplates } from '../../lib/block-templates-store';
import { exportSitePackage, parseExportMeta, parseExportSelection } from '../../lib/packages/package-export';
import { importSitePackage, inspectSitePackage, parseImportOptions } from '../../lib/packages/package-import';

const SRC_ORG = 'authororg', SRC = 'studio';
const DST_ORG = 'buyerorg', DST = 'bakery';
const ctxOf = (orgId: string, siteId: string) => ({ orgId, siteId, versionId: MAIN_VERSION_ID });
const TIMER_JS = 'window.TyperollBlocks.register("acme-timer", el => { el.dataset.ready = "1"; });';
const EMBED_JS = 'console.log("embed");';

async function sourceSite() {
  const store = getStore();
  await store.setDoc(paths.site(SRC_ORG, SRC), { name: 'Studio', created_at: '' });
  await store.setDoc(paths.settings(SRC_ORG, SRC, MAIN_VERSION_ID), { site_name: 'Studio', language: 'en', styles: [] });
  await vstore.writeBlockType(SRC_ORG, SRC, MAIN_VERSION_ID, 'acme-timer', {
    id: 'acme-timer', name: 'acme-timer', label: 'Timer', category: 'custom', container: false, origin: 'user', created_at: '2026-01-01T00:00:00Z',
    schema: [{ name: 'title', type: 'text', label: 'Title' }], template: '<div class="timer">{{title}}</div>', script: TIMER_JS,
  });
  await createBlockTemplate({ orgId: SRC_ORG, siteId: SRC }, {
    id: 'widgets', name: 'Widgets', kind: 'section', category: 'Widgets',
    blocks: [
      { id: 't', type: 'acme-timer', data: { title: 'Soon' } },
      { id: 'e', type: 'core/embed', data: { html: '<div id="x"></div>', js: EMBED_JS } },
    ],
  });
  await createBlockTemplate({ orgId: SRC_ORG, siteId: SRC }, {
    id: 'plain', name: 'Plain', kind: 'section', category: 'Text',
    blocks: [{ id: 'p', type: 'core/prose', data: { html: '<p>Hello</p>' } }],
  });
}

async function buyerSite() {
  await getStore().setDoc(paths.site(DST_ORG, DST), { name: 'Bakery', created_at: '' });
  await getStore().setDoc(paths.settings(DST_ORG, DST, MAIN_VERSION_ID), { site_name: 'Bakery', styles: [] });
}

async function exportTemplates(ids: string[]): Promise<Uint8Array> {
  const { zip } = await exportSitePackage(ctxOf(SRC_ORG, SRC), parseExportSelection({ kind: 'collection', block_templates: ids }),
    parseExportMeta({ id: 'acme-widgets', name: 'Acme widgets', version: '1.0.0', author: 'Acme Studio' }));
  return zip;
}

const importAs = (permission: SharePermission, zip: Uint8Array, options: Record<string, unknown> = {}) =>
  importSitePackage({ ...ctxOf(DST_ORG, DST), permission, actor: 'buyer@example.com' }, zip, parseImportOptions({ design: 'content', ...options }));

beforeEach(async () => {
  makeTmpFixtures();
  await resetDatastore();
  await sourceSite();
  await buyerSite();
});

describe('package scripts', () => {
  it('lists the block type script and the embed JavaScript in the inspect plan', async () => {
    const inspected = await inspectSitePackage(DST_ORG, DST, MAIN_VERSION_ID, await exportTemplates(['widgets']), { design: 'content' });
    expect(inspected.needs).toMatchObject({ scripts: true });
    expect(inspected.plan.scripts).toEqual(expect.arrayContaining([
      { section: 'block_types', id: 'acme-timer', kind: 'block_type_script', path: '/script', bytes: new TextEncoder().encode(TIMER_JS).byteLength },
      expect.objectContaining({ section: 'block_templates', id: 'widgets', kind: 'block_field', block_type: 'core/embed', path: expect.stringMatching(/^\/blocks\/1\/data\/js$/) }),
    ]));
    expect(inspected.plan.scripts).toHaveLength(2);
    expect(inspected.warnings.join(' ')).toMatch(/adds JavaScript/);
  });

  it('refuses to import scripts without allow_scripts, listing them, and writes nothing', async () => {
    const zip = await exportTemplates(['widgets']);
    const refusal = await importAs('write', zip).catch(error => error);
    expect(refusal).toMatchObject({ status: 400, code: 'package_scripts_confirmation_required' });
    expect(refusal.message).toContain('block type acme-timer (/script)');
    expect(refusal.details.scripts).toHaveLength(2);
    expect(await vstore.blockType(DST_ORG, DST, MAIN_VERSION_ID, 'acme-timer')).toBeNull();
    expect(await listBlockTemplates({ orgId: DST_ORG, siteId: DST })).toEqual([]);
    await expect(importAs('write', zip, { allow_scripts: false })).rejects.toMatchObject({ code: 'package_scripts_confirmation_required' });
  });

  it('imports scripts with allow_scripts: true', async () => {
    const report = await importAs('write', await exportTemplates(['widgets']), { allow_scripts: true });
    expect(report.created).toMatchObject({ block_types: ['acme-timer'], block_templates: ['widgets'] });
    expect(await vstore.blockType(DST_ORG, DST, MAIN_VERSION_ID, 'acme-timer')).toMatchObject({ script: TIMER_JS });
    const [template] = await listBlockTemplates({ orgId: DST_ORG, siteId: DST });
    expect(JSON.stringify(template.blocks)).toContain('console.log(\\"embed\\")');
  });

  it('leaves a package without scripts unchanged', async () => {
    const zip = await exportTemplates(['plain']);
    const inspected = await inspectSitePackage(DST_ORG, DST, MAIN_VERSION_ID, zip, { design: 'content' });
    expect(inspected.needs).toEqual({ admin: false, design: false, font_licence: false, scripts: false });
    expect(inspected.plan.scripts).toEqual([]);
    const report = await importAs('write', zip);
    expect(report.created.block_templates).toEqual(['plain']);
  });

  it('rejects an allow_scripts option that is not a boolean', () => {
    expect(() => parseImportOptions({ allow_scripts: 'yes' })).toThrow(expect.objectContaining({ code: 'package_options_invalid' }));
  });
});

describe('package import routes and scripts', () => {
  afterEach(() => { vi.doUnmock('../../lib/access'); vi.doUnmock('../../lib/api-auth'); vi.resetModules(); });

  async function portalImport(zip: Uint8Array, options: Record<string, unknown>): Promise<Response> {
    vi.resetModules();
    vi.doMock('../../lib/access', async () => {
      const actual = await vi.importActual<typeof import('../../lib/access')>('../../lib/access');
      return { ...actual, requireSiteAccess: vi.fn(async () => ({ ok: true as const, value: {
        session: { orgId: DST_ORG, userId: 'u', email: 'buyer@example.com' }, site: { id: DST, status: 'live' }, versionId: MAIN_VERSION_ID,
        owner_org_id: DST_ORG, permission: 'write', design: false } })) };
    });
    const { memoryStaging } = await import('../../lib/packages/package-requests');
    vi.doMock('../../lib/packages/package-storage', async () => {
      const actual = await vi.importActual<typeof import('../../lib/packages/package-storage')>('../../lib/packages/package-storage');
      return { ...actual, startPackageUpload: (_org: string, limits: { maxBytes: number; tooLarge: () => Error }) => memoryStaging()(limits) };
    });
    const form = new FormData();
    form.set('file', new Blob([zip as BlobPart]), 'acme.typeroll');
    form.set('options', JSON.stringify(options));
    const mod = await import('../../pages/api/sites/[siteId]/packages/import');
    return mod.POST({ request: new Request(`https://portal.example/api/sites/${DST}/packages/import`, { method: 'POST', body: form }),
      cookies: { get: () => undefined }, params: { siteId: DST }, locals: {} } as never) as Promise<Response>;
  }

  async function v1Import(zip: Uint8Array, options: Record<string, unknown>): Promise<Response> {
    vi.resetModules();
    vi.doMock('../../lib/api-auth', async () => {
      const actual = await vi.importActual<typeof import('../../lib/api-auth')>('../../lib/api-auth');
      return { ...actual, requireApiKey: vi.fn(async (request: Request) => ({ ok: true as const, value: {
        orgId: DST_ORG, siteId: DST, versionId: MAIN_VERSION_ID, permission: 'write', request, keyPrefix: 'tr_test', extensionIdentity: undefined } })) };
    });
    const mod = await import('../../pages/api/v1/sites/[siteId]/packages/import');
    const request = new Request(`https://portal.example/api/v1/sites/${DST}/packages/import`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ data_base64: Buffer.from(zip).toString('base64'), options }),
    });
    return mod.POST({ request, params: { siteId: DST } } as never) as Promise<Response>;
  }

  it('the portal route refuses scripts without allow_scripts and imports them with it', async () => {
    const zip = await exportTemplates(['widgets']);
    const refused = await portalImport(zip, { design: 'content' });
    expect(refused.status).toBe(400);
    expect(await refused.json()).toMatchObject({ code: 'package_scripts_confirmation_required', details: { scripts: expect.any(Array) } });
    const allowed = await portalImport(zip, { design: 'content', allow_scripts: true });
    expect(allowed.status).toBe(200);
    expect((await allowed.json()).report.created.block_types).toEqual(['acme-timer']);
  });

  it('the v1 route refuses scripts without allow_scripts and imports them with it', async () => {
    const zip = await exportTemplates(['widgets']);
    const refused = await v1Import(zip, { design: 'content' });
    expect(refused.status).toBe(400);
    expect(await refused.json()).toMatchObject({ code: 'package_scripts_confirmation_required' });
    const allowed = await v1Import(zip, { design: 'content', allow_scripts: true });
    expect(allowed.status).toBe(200);
  });
});
