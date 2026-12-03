vi.mock('../../lib/media/remote-transfer', () => ({ remoteTransfersEnabled: vi.fn(async () => false) }));
vi.mock('../../lib/publishing/media-migration-queue', () => ({ enqueueMediaMigration: vi.fn(async () => {}) }));

// Every path that imports a package refuses JavaScript the package adds
// without the caller's allow_scripts: true, and lists the scripts in what it
// shows first: a new site from a package or another site (the preview), a
// collection insert into the library or a page (the entry detail), a paste
// (the copy result), and the shared import itself
// (importSitePackageIntoVersion). Offline: R2 is an in-memory fake.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CopyObjectCommand, DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from '../../lib/net/s3';
import { createHash } from 'node:crypto';
import { MAIN_VERSION_ID, paths } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { getStore } from '../../lib/datastore';
import { vstore } from '../../lib/version-store';
import { createBlockTemplate, listBlockTemplates } from '../../lib/block-templates-store';
import { exportSitePackage, parseExportMeta, parseExportSelection } from '../../lib/packages/package-export';
import { importSitePackageIntoVersion, preparePackageImport } from '../../lib/packages/package-import';
import { readSitePackageZip } from '../../lib/packages/package-zip';
import { createSite } from '../../lib/site-create';
import { loadNewSiteSource, newSiteSourcePreview, parseNewSiteImportOptions, previewSiteSource } from '../../lib/packages/new-site-source';
import { collectionEntryDetail, insertFromCollection, parseInsertTarget, saveToCollection } from '../../lib/collections/collections';
import { copyBlocks, parsePasteRequest, pasteBlocks } from '../../lib/packages/clipboard';
import { loadDraftTree } from '../../lib/page-draft-tree';

const ORG = 'agency', SRC = 'studio', DST = 'bakery';
const PORTAL = 'https://cms.example.com';
const EMBED_JS = 'console.log("embed");';
const TIMER_JS = 'window.TyperollBlocks.register("acme-timer", () => {});';
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const objects = new Map<string, Uint8Array>();
const ctx = (siteId: string) => ({ orgId: ORG, siteId, versionId: MAIN_VERSION_ID });
const writer = (siteId: string) => ({ ...ctx(siteId), permission: 'write' as const, design: true, actor: 'builder@example.com' });
const code = 'package_scripts_confirmation_required';

function fakeR2() {
  vi.spyOn(S3Client.prototype, 'send').mockImplementation(async (command: unknown) => {
    const input = (command as { input: Record<string, unknown> }).input;
    const id = `${input.Bucket}/${input.Key}`;
    if (command instanceof PutObjectCommand) { objects.set(id, new Uint8Array(input.Body as Uint8Array)); return { ETag: '"put"' }; }
    if (command instanceof CopyObjectCommand) { objects.set(id, objects.get(String(input.CopySource))!); return {}; }
    if (command instanceof DeleteObjectCommand) { objects.delete(id); return {}; }
    if (command instanceof GetObjectCommand) {
      const bytes = objects.get(id);
      if (!bytes) throw new Error(`no object ${id}`);
      return { Body: { transformToByteArray: async () => bytes }, ContentLength: bytes.byteLength, ETag: `"${sha(bytes).slice(0, 8)}"` };
    }
    throw new Error(`unexpected ${(command as object).constructor.name}`);
  });
}

async function sites() {
  const store = getStore();
  for (const [siteId, name] of [[SRC, 'Studio'], [DST, 'Bakery']]) {
    await store.setDoc(paths.site(ORG, siteId), { name, created_at: '', media_id: `${siteId}med1` });
    await store.setDoc(paths.settings(ORG, siteId, MAIN_VERSION_ID), { site_name: name, language: 'en', styles: [] });
  }
  await vstore.writeBlockType(ORG, SRC, MAIN_VERSION_ID, 'acme-timer', {
    id: 'acme-timer', name: 'acme-timer', label: 'Timer', category: 'custom', container: false, origin: 'user', created_at: '2026-01-01T00:00:00Z',
    schema: [{ name: 'title', type: 'text', label: 'Title' }], template: '<div class="timer">{{title}}</div>', script: TIMER_JS,
  });
  const blocks = [
    { id: 't', type: 'acme-timer', data: { title: 'Soon' } },
    { id: 'e', type: 'core/embed', data: { html: '<div id="x"></div>', js: EMBED_JS } },
  ];
  await createBlockTemplate({ orgId: ORG, siteId: SRC }, { id: 'widgets', name: 'Widgets', kind: 'section', category: 'Widgets', blocks });
  await createBlockTemplate({ orgId: ORG, siteId: SRC }, { id: 'plain', name: 'Plain', kind: 'section', category: 'Text', blocks: [{ id: 'p', type: 'core/prose', data: { html: '<p>Hi</p>' } }] });
  for (const siteId of [SRC, DST]) {
    await store.setDoc(paths.page(ORG, siteId, 'home', MAIN_VERSION_ID), {
      title: 'Home', slug: '', content_type: 'page', content_mode: 'blocks', status: 'published',
      blocks: siteId === SRC ? blocks : [{ id: 'left', type: 'core/prose', data: { html: '<p>Left</p>' } }],
    });
  }
}

beforeEach(async () => {
  makeTmpFixtures();
  await resetDatastore();
  objects.clear();
  vi.stubEnv('PORTAL_PUBLIC_URL', PORTAL);
  vi.stubEnv('R2_ACCOUNT_ID', 'b'.repeat(32));
  vi.stubEnv('R2_BUCKET', 'legacy-public');
  vi.stubEnv('R2_PRIVATE_BUCKET', 'private-drafts');
  vi.stubEnv('R2_ACCESS_KEY_ID', 'synthetic-draft-key');
  vi.stubEnv('R2_SECRET_ACCESS_KEY', 'synthetic-draft-secret');
  vi.stubEnv('PREVIEW_HMAC_SECRET', 'synthetic-preview-secret-for-tests-only-0123456789');
  fakeR2();
  await sites();
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

const sitePackage = async () => (await exportSitePackage(ctx(SRC), parseExportSelection({ kind: 'site' }), parseExportMeta({ id: 'studio-site', name: 'Studio site', version: '1' }))).zip;

describe('the shared import', () => {
  it('refuses scripts in importSitePackageIntoVersion itself, whoever calls it', async () => {
    const { zip } = await exportSitePackage(ctx(SRC), parseExportSelection({ kind: 'collection', block_templates: ['widgets'] }), parseExportMeta({ id: 'w', name: 'W', version: '1' }));
    const prepared = await preparePackageImport(ctx(DST), await readSitePackageZip(zip), { design: 'content' });
    await expect(importSitePackageIntoVersion({ ...writer(DST), permission: 'admin' }, prepared)).rejects.toMatchObject({ status: 400, code });
    expect(await vstore.blockType(ORG, DST, MAIN_VERSION_ID, 'acme-timer')).toBeNull();
    const allowed = await preparePackageImport(ctx(DST), await readSitePackageZip(zip), { design: 'content', allow_scripts: true });
    await expect(importSitePackageIntoVersion({ ...writer(DST), permission: 'admin' }, allowed)).resolves.toMatchObject({ created: { block_types: ['acme-timer'] } });
  });
});

describe('a new site', () => {
  it('from a package: the preview lists the scripts, and creating needs allow_scripts', async () => {
    const zip = await sitePackage();
    const options = parseNewSiteImportOptions(undefined);
    const preview = newSiteSourcePreview(await loadNewSiteSource(ORG, { kind: 'package', bytes: zip }, options), options);
    expect(preview.needs.scripts).toBe(true);
    expect(preview.scripts).toEqual(expect.arrayContaining([
      expect.objectContaining({ section: 'block_types', id: 'acme-timer', path: '/script' }),
      expect.objectContaining({ section: 'pages', id: 'home', block_type: 'core/embed' }),
    ]));
    await expect(createSite({ orgId: ORG, name: 'Copy One', from: { source: await loadNewSiteSource(ORG, { kind: 'package', bytes: zip }, options), options } }))
      .rejects.toMatchObject({ status: 400, code });
    expect(await getStore().getDoc(paths.site(ORG, 'copy-one'))).toBeNull();
    const allowed = parseNewSiteImportOptions({ allow_scripts: true });
    const { siteId } = await createSite({ orgId: ORG, name: 'Copy One', from: { source: await loadNewSiteSource(ORG, { kind: 'package', bytes: zip }, allowed), options: allowed } });
    expect(await vstore.blockType(ORG, siteId, MAIN_VERSION_ID, 'acme-timer')).toMatchObject({ script: TIMER_JS });
  });

  it('from another site: the preview lists the scripts, and creating needs allow_scripts', async () => {
    const options = parseNewSiteImportOptions(undefined);
    const preview = await previewSiteSource(ORG, SRC, MAIN_VERSION_ID, options);
    expect(preview.needs.scripts).toBe(true);
    expect(preview.scripts.map(script => `${script.section}:${script.id}`)).toEqual(expect.arrayContaining(['block_types:acme-timer', 'pages:home', 'block_templates:widgets']));
    await expect(createSite({ orgId: ORG, name: 'Copy Two', from: { source: await loadNewSiteSource(ORG, { kind: 'site', site_id: SRC }, options), options } }))
      .rejects.toMatchObject({ code });
    const allowed = parseNewSiteImportOptions({ allow_scripts: true });
    await expect(createSite({ orgId: ORG, name: 'Copy Two', from: { source: await loadNewSiteSource(ORG, { kind: 'site', site_id: SRC }, allowed), options: allowed } }))
      .resolves.toMatchObject({ siteId: 'copy-two' });
  });
});

describe('a collection insert', () => {
  it('lists the scripts in the entry and needs allow_scripts for the library and a page', async () => {
    const { entry } = await saveToCollection(ctx(SRC), { kind: 'block_template', id: 'widgets' }, { label: 'builder@example.com' });
    expect(collectionEntryDetail(entry, '/api/sites/bakery/collection').scripts.map(script => script.path)).toEqual(expect.arrayContaining(['/script']));
    await expect(insertFromCollection(writer(DST), entry, parseInsertTarget({ target: 'library' }))).rejects.toMatchObject({ code });
    await expect(insertFromCollection(writer(DST), entry, parseInsertTarget({ target: 'page', page_id: 'home' }))).rejects.toMatchObject({ code });
    expect(await listBlockTemplates({ orgId: ORG, siteId: DST })).toEqual([]);
    expect(JSON.stringify((await loadDraftTree(ctx(DST), 'home'))!.tree)).not.toContain('console.log');
    await insertFromCollection(writer(DST), entry, parseInsertTarget({ target: 'library', allow_scripts: true }));
    expect((await listBlockTemplates({ orgId: ORG, siteId: DST })).map(template => template.id)).toEqual(['widgets']);
    const placed = await insertFromCollection(writer(DST), entry, parseInsertTarget({ target: 'page', page_id: 'home', allow_scripts: true }));
    expect(JSON.stringify(placed.page!.blocks)).toContain('console.log');
  });

  it('inserts an entry without scripts as before', async () => {
    const { entry } = await saveToCollection(ctx(SRC), { kind: 'block_template', id: 'plain' }, { label: 'builder@example.com' });
    expect(collectionEntryDetail(entry, '/x').scripts).toEqual([]);
    await expect(insertFromCollection(writer(DST), entry, parseInsertTarget({ target: 'library' }))).resolves.toBeTruthy();
  });
});

describe('a paste', () => {
  it('lists the scripts when copying and needs allow_scripts to paste them, also on the same site', async () => {
    const copied = await copyBlocks({ ...ctx(SRC), portal: PORTAL }, { page_id: 'home', block_ids: ['e'] });
    expect(copied.scripts).toEqual([expect.objectContaining({ section: 'placed_blocks', block_type: 'core/embed', path: '/0/data/js' })]);
    const access = async () => ({ orgId: ORG });
    for (const siteId of [DST, SRC]) {
      await expect(pasteBlocks({ ...writer(siteId), portal: PORTAL }, parsePasteRequest({ clipboard: copied.clipboard_text, page_id: 'home' }), { sourceAccess: access }))
        .rejects.toMatchObject({ code, details: { scripts: [expect.objectContaining({ block_type: 'core/embed' })] } });
    }
    const pasted = await pasteBlocks({ ...writer(DST), portal: PORTAL }, parsePasteRequest({ clipboard: copied.clipboard_text, page_id: 'home', allow_scripts: true }), { sourceAccess: access });
    expect(JSON.stringify(pasted.page.blocks)).toContain('console.log');
  });

  it('pastes blocks without scripts as before', async () => {
    const copied = await copyBlocks({ ...ctx(DST), portal: PORTAL }, { page_id: 'home', block_ids: ['left'] });
    expect(copied.scripts).toEqual([]);
    await expect(pasteBlocks({ ...writer(DST), portal: PORTAL }, parsePasteRequest({ clipboard: copied.clipboard_text, page_id: 'home' }), { sourceAccess: async () => ({ orgId: ORG }) }))
      .resolves.toMatchObject({ mode: 'same_site' });
  });
});
