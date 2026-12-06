// Replace the file behind a library item: the item keeps its identity and
// descriptions, takes the verified upload's content, and the upload's record
// goes. Old private objects go unless something else still needs them; the
// next publication gives changed bytes a new public name instead of reusing
// a URL that caches keep for a year.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { APIRoute } from 'astro';
import { paths, type Media } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';

const ORG = 'orgone';
const SITE = 'mysite';
const PREFIX = 'media/abc1234567';
const OLD = 'a'.repeat(64);
const NEW = 'b'.repeat(64);
const ACCOUNT = 'f'.repeat(32);
let permission = 'write';
let deleted: string[] = [];
let removed: string[] = [];
let privateKeys: string[] = [];
let preparationRequests: string[] = [];

beforeEach(async () => {
  makeTmpFixtures();
  await resetDatastore();
  vi.resetModules();
  permission = 'write';
  deleted = []; removed = []; privateKeys = []; preparationRequests = [];
  vi.doMock('../../lib/access', async () => {
    const actual = await vi.importActual<typeof import('../../lib/access')>('../../lib/access');
    return {
      ...actual,
      requireSiteAccess: vi.fn(async (_cookies: unknown, siteId: string | undefined) => siteId === SITE
        ? { ok: true as const, value: { session: { orgId: ORG, userId: 'u1' }, site: { id: SITE }, owner_org_id: ORG, permission } }
        : { ok: false as const, response: actual.json({ error: 'Not found' }, 404) }),
    };
  });
  // Private originals are deleted through the storage client of their recorded location.
  vi.doMock('../../lib/publishing/media-storage', async () => {
    const actual = await vi.importActual<typeof import('../../lib/publishing/media-storage')>('../../lib/publishing/media-storage');
    return { ...actual, storageClient: vi.fn(async () => ({ send: async (command: { kind?: string; input: { Key: string } }) => { if (command.kind === 'delete') deleted.push(command.input.Key); }, destroy() {} })) };
  });
  vi.doMock('../../lib/media/preparation', async () => {
    const actual = await vi.importActual<typeof import('../../lib/media/preparation')>('../../lib/media/preparation');
    return { ...actual, requestMediaPreparation: vi.fn(async (_org: string, _site: string, id: string) => { preparationRequests.push(id); return true; }) };
  });
  const { publicCopyRuntime } = await import('../../lib/media/public-copies');
  publicCopyRuntime.storage = async () => ({
    public_bucket: 'public-bucket', original_bucket: 'private-bucket',
    list: async (bucket: string, prefix: string) => bucket === 'private-bucket' ? privateKeys.filter(key => key.startsWith(prefix)) : [],
    remove: async (_bucket: string, key: string) => { removed.push(key); },
  });
  publicCopyRuntime.purger = async () => { throw new Error('A file replacement never purges caches'); };
});

const storage = (sha: string, name: string, state: 'ready' | 'uploading' = 'ready') => ({
  provider: 'organization_r2' as const, account_id: ACCOUNT, bucket: 'private-bucket', key: `private/${PREFIX}/originals/${sha}/${name}`,
  generation: '1', state, grant_expires_at: '',
});
const cdn = (id: string) => `https://cms.example.test/api/sites/${SITE}/media/${id}/content`;
const mediaPath = (id: string) => `${paths.media(ORG, SITE)}/${id}`;

async function seed(original: Partial<Media> = {}, upload: Partial<Media> = {}) {
  const { getStore } = await import('../../lib/datastore');
  const store = getStore();
  await store.setDoc(paths.site(ORG, SITE), { name: 'Site', media_id: 'abc1234567' });
  await store.setDoc(mediaPath('heroimage01'), {
    filename: 'hero.jpg', mime_type: 'image/jpeg', cdn_url: cdn('heroimage01'), r2_key: storage(OLD, 'hero.jpg').key, storage: storage(OLD, 'hero.jpg'),
    sha256: OLD, size_bytes: 100, width: 100, height: 50, alt_text: 'The hall', title: 'Hall', caption: 'Our hall in spring',
    public_path: '/hero.jpg', created_at: '2026-01-01T00:00:00.000Z', demo: true,
    preparation: { state: 'ready', source_sha256: OLD, recipe: 'v3' }, prepared_width: 100, ...original,
  });
  await store.setDoc(mediaPath('uploadfile1'), {
    filename: 'IMG_2044.jpg', mime_type: 'image/jpeg', cdn_url: cdn('uploadfile1'), r2_key: storage(NEW, 'IMG_2044.jpg').key, storage: storage(NEW, 'IMG_2044.jpg'),
    sha256: NEW, size_bytes: 200, width: 200, height: 100, alt_text: 'Upload alt', created_at: '2026-12-06T10:00:00.000Z', uploaded_by: 'u1', ...upload,
  });
  privateKeys = [storage(OLD, 'hero.jpg').key, storage(NEW, 'IMG_2044.jpg').key,
    `private/${PREFIX}/prepared/v3/${OLD}/w640.webp`, `private/${PREFIX}/prepared/v3/${OLD}/original.webp`, `private/${PREFIX}/prepared/v3/${NEW}/w640.webp`];
  return store;
}

async function replace(id: string, body: unknown) {
  const route = (await import('../../pages/api/sites/[siteId]/media/[mediaId]/replace-file')).POST as APIRoute;
  const response = await route({ request: new Request('http://localhost/x', { method: 'POST', body: JSON.stringify(body) }), params: { siteId: SITE, mediaId: id }, cookies: {}, locals: {} } as never);
  return { status: response.status, body: await response.json() as Record<string, any> };
}

describe('replacing the file behind a library item', () => {
  it('keeps identity and descriptions, takes the new content and removes the upload record', async () => {
    const store = await seed();
    const done = await replace('heroimage01', { upload_media_id: 'uploadfile1' });
    expect(done.status).toBe(200);
    expect(done.body).toMatchObject({
      id: 'heroimage01', filename: 'hero.jpg', cdn_url: cdn('heroimage01'), public_path: '/hero.jpg', alt_text: 'The hall', title: 'Hall',
      caption: 'Our hall in spring', created_at: '2026-01-01T00:00:00.000Z',
      sha256: NEW, size_bytes: 200, width: 200, height: 100, mime_type: 'image/jpeg', storage: storage(NEW, 'IMG_2044.jpg'), r2_key: storage(NEW, 'IMG_2044.jpg').key,
    });
    // State of the old bytes does not describe the new ones.
    expect(done.body.preparation).toBeUndefined();
    expect(done.body.prepared_width).toBeUndefined();
    expect(done.body.demo).toBeUndefined();
    expect(typeof done.body.updated_at).toBe('string');
    expect(done.body.file_replacement).toMatchObject({ previous_sha256: OLD, state: 'removed', private_objects: { deleted: 1, failed: [], kept: [] } });
    const saved = await store.getDoc<Media>(mediaPath('heroimage01'));
    expect(saved).toMatchObject({ sha256: NEW, alt_text: 'The hall', file_operation: null });
    expect(await store.getDoc(mediaPath('uploadfile1'))).toBeNull();
    // The old original and its prepared images go; the new bytes stay.
    expect(deleted).toEqual([storage(OLD, 'hero.jpg').key]);
    expect(removed.sort()).toEqual([`private/${PREFIX}/prepared/v3/${OLD}/original.webp`, `private/${PREFIX}/prepared/v3/${OLD}/w640.webp`]);
    expect(preparationRequests).toEqual(['heroimage01']);
  });

  it('keeps old objects another record still uses', async () => {
    const store = await seed();
    await store.setDoc(mediaPath('twinimage01'), { filename: 'hero.jpg', mime_type: 'image/jpeg', cdn_url: cdn('twinimage01'), storage: storage(OLD, 'hero.jpg'), r2_key: storage(OLD, 'hero.jpg').key, sha256: OLD, created_at: '2026-01-02T00:00:00.000Z' });
    const done = await replace('heroimage01', { upload_media_id: 'uploadfile1' });
    expect(done.status).toBe(200);
    expect(deleted).toEqual([]);
    expect(removed).toEqual([]);
    expect(done.body.file_replacement.private_objects.kept).toEqual([{ key: storage(OLD, 'hero.jpg').key, source: 'storage', referenced_by: 'twinimage01' }]);
    expect(done.body.file_replacement.prepared_variants.protected).toHaveLength(2);
  });

  it('keeps the old original while earlier publications may still need it, and never touches published copies', async () => {
    await seed({ public_path_allocation: { base_path: '/hero.jpg', path: '/hero.jpg', sha256: OLD }, published_url: 'https://media.example.test/hero.jpg' });
    const done = await replace('heroimage01', { upload_media_id: 'uploadfile1' });
    expect(done.status).toBe(200);
    expect(done.body.file_replacement.state).toBe('kept_for_publications');
    expect(done.body).toMatchObject({ published_url: 'https://media.example.test/hero.jpg', public_path: '/hero.jpg', sha256: NEW });
    expect(deleted).toEqual([]);
    expect(removed).toEqual([]);
  });

  it('refuses a concurrent change instead of losing it', async () => {
    const store = await seed();
    const commit = store.compareAndReplaceDoc.bind(store);
    vi.spyOn(store, 'compareAndReplaceDoc').mockImplementationOnce(async (...args) => {
      await store.updateDoc(mediaPath('heroimage01'), { title: 'Edited meanwhile' });
      return commit(...args);
    });
    const refused = await replace('heroimage01', { upload_media_id: 'uploadfile1' });
    expect(refused).toMatchObject({ status: 409, body: { code: 'media_revision_conflict' } });
    expect(await store.getDoc<Media>(mediaPath('heroimage01'))).toMatchObject({ sha256: OLD, title: 'Edited meanwhile', storage: storage(OLD, 'hero.jpg') });
    expect(await store.getDoc(mediaPath('uploadfile1'))).not.toBeNull();
    expect(deleted).toEqual([]);
  });

  it('refuses invalid requests with stable codes', async () => {
    const store = await seed();
    expect(await replace('heroimage01', {})).toMatchObject({ status: 400, body: { code: 'upload_media_id_required' } });
    expect(await replace('heroimage01', { upload_media_id: 'heroimage01' })).toMatchObject({ status: 400, body: { code: 'media_replace_same_file' } });
    expect(await replace('heroimage01', { upload_media_id: '../other' })).toMatchObject({ status: 400, body: { code: 'invalid_media_id' } });
    expect(await replace('missingfile', { upload_media_id: 'uploadfile1' })).toMatchObject({ status: 404, body: { code: 'media_not_found' } });
    expect(await replace('heroimage01', { upload_media_id: 'missingfile' })).toMatchObject({ status: 404, body: { code: 'media_not_found' } });
    permission = 'read';
    expect((await replace('heroimage01', { upload_media_id: 'uploadfile1' })).status).toBe(403);
    permission = 'write';

    await store.updateDoc(mediaPath('uploadfile1'), { mime_type: 'image/png' });
    expect(await replace('heroimage01', { upload_media_id: 'uploadfile1' })).toMatchObject({ status: 409, body: { code: 'media_type_mismatch' } });
    await store.updateDoc(mediaPath('uploadfile1'), { mime_type: 'image/jpeg; charset=binary', storage: storage(NEW, 'IMG_2044.jpg', 'uploading') });
    expect(await replace('heroimage01', { upload_media_id: 'uploadfile1' })).toMatchObject({ status: 409, body: { code: 'media_not_ready' } });
    await store.updateDoc(mediaPath('uploadfile1'), { storage: storage(NEW, 'IMG_2044.jpg') });

    await store.updateDoc(mediaPath('heroimage01'), { replacement_media_id: 'otherfile01' });
    expect(await replace('heroimage01', { upload_media_id: 'uploadfile1' })).toMatchObject({ status: 409, body: { code: 'media_replaced' } });
    await store.updateDoc(mediaPath('heroimage01'), { replacement_media_id: null });

    // The upload's record is deleted, so it must not be a file pages already use.
    await store.setDoc(`${paths.pages(ORG, SITE)}/home`, { title: 'Home', blocks: [{ type: 'image', data: { src: cdn('uploadfile1') } }] });
    expect(await replace('heroimage01', { upload_media_id: 'uploadfile1' })).toMatchObject({ status: 409, body: { code: 'media_upload_in_use' } });
    await store.deleteDoc(`${paths.pages(ORG, SITE)}/home`);

    // A file in the platform's public bucket is its own public address.
    await store.setDoc(mediaPath('legacyfile1'), { filename: 'old.jpg', mime_type: 'image/jpeg', cdn_url: 'https://cdn.example.test/media/x/old.jpg', r2_key: 'media/x/old.jpg', created_at: '2025-01-01T00:00:00.000Z' });
    expect(await replace('legacyfile1', { upload_media_id: 'uploadfile1' })).toMatchObject({ status: 409, body: { code: 'media_storage_unsupported' } });

    // Nothing above changed either record.
    expect(await store.getDoc<Media>(mediaPath('heroimage01'))).toMatchObject({ sha256: OLD, file_operation: null });
    expect(await store.getDoc(mediaPath('uploadfile1'))).not.toBeNull();
    expect(deleted).toEqual([]);
  });
});

describe('the next publication after a replacement', () => {
  // Public media objects are written once, served `immutable` for a year and
  // bound to their sha256 by a permanent path claim. New bytes therefore get
  // a new public name and every reference moves there; the old URL keeps its
  // old bytes, so no URL changes content and no cache purge is needed.
  it('gives changed bytes a new public name and keeps an unchanged file at its name', async () => {
    const { allocatePublicMediaPaths } = await import('../../lib/media/public-path');
    const store = await seed();
    await store.setDoc(mediaPath('otherphoto1'), { filename: 'other.jpg', mime_type: 'image/jpeg', cdn_url: cdn('otherphoto1'), storage: storage('c'.repeat(64), 'other.jpg'), sha256: 'c'.repeat(64), created_at: '2026-01-03T00:00:00.000Z' });
    const library = () => store.listDocs<Media>(paths.media(ORG, SITE));
    const published = await allocatePublicMediaPaths(ORG, SITE, (await library()).filter(item => item.id !== 'uploadfile1'), await library());
    expect(published.get('heroimage01')?.public_path).toBe('/hero.jpg');
    expect(published.get('otherphoto1')?.public_path).toBe('/other.jpg');

    expect((await replace('heroimage01', { upload_media_id: 'uploadfile1' })).status).toBe(200);
    const next = await allocatePublicMediaPaths(ORG, SITE, await library(), await library());
    expect(next.get('heroimage01')).toMatchObject({ public_path: '/hero-2.jpg', public_path_history: [{ path: '/hero.jpg', sha256: OLD }] });
    expect(next.get('otherphoto1')?.public_path).toBe('/other.jpg');
  });

  it('reserves the live name of a file published before names were allocated', async () => {
    const { allocatePublicMediaPaths } = await import('../../lib/media/public-path');
    const store = await seed({ published_url: 'https://media.example.test/hero.jpg', published_path: '/hero.jpg' });
    expect((await replace('heroimage01', { upload_media_id: 'uploadfile1' })).status).toBe(200);
    expect((await store.getDoc<Media>(mediaPath('heroimage01')))?.public_path_history).toEqual([{ path: '/hero.jpg', sha256: OLD }]);
    const library = await store.listDocs<Media>(paths.media(ORG, SITE));
    expect((await allocatePublicMediaPaths(ORG, SITE, library, library)).get('heroimage01')?.public_path).toBe('/hero-2.jpg');
  });

  it('keeps the name when the same bytes are uploaded again', async () => {
    const { allocatePublicMediaPaths } = await import('../../lib/media/public-path');
    const store = await seed({ public_path_allocation: { base_path: '/hero.jpg', path: '/hero.jpg', sha256: OLD } },
      { sha256: OLD, storage: storage(OLD, 'hero.jpg'), r2_key: storage(OLD, 'hero.jpg').key });
    const done = await replace('heroimage01', { upload_media_id: 'uploadfile1' });
    expect(done.status).toBe(200);
    expect(deleted).toEqual([]);
    const library = await store.listDocs<Media>(paths.media(ORG, SITE));
    expect((await allocatePublicMediaPaths(ORG, SITE, library, library)).get('heroimage01')?.public_path).toBe('/hero.jpg');
  });
});

describe('the API sibling', () => {
  it('needs write access and takes only upload_media_id', async () => {
    vi.doMock('../../lib/api-auth', async () => {
      const actual = await vi.importActual<typeof import('../../lib/api-auth')>('../../lib/api-auth');
      return { ...actual, requireApiKey: vi.fn(async (request: Request) => ({ ok: true as const, value: { orgId: ORG, siteId: SITE, permission, request } })), apiResponse: (_ctx: unknown, data: unknown, status = 200) => new Response(JSON.stringify(data), { status }) };
    });
    await seed();
    const route = (await import('../../pages/api/v1/sites/[siteId]/media/[mediaId]/replace-file')).POST as APIRoute;
    const call = async (body: unknown) => {
      const response = await route({ request: new Request('http://localhost/x', { method: 'POST', body: JSON.stringify(body) }), params: { siteId: SITE, mediaId: 'heroimage01' } } as never);
      return { status: response.status, body: await response.json() as Record<string, any> };
    };
    expect((await call({ upload_media_id: 'uploadfile1', dry_run: true })).status).toBe(400);
    permission = 'read';
    expect((await call({ upload_media_id: 'uploadfile1' })).status).toBe(403);
    permission = 'write';
    expect(await call({ upload_media_id: 'uploadfile1' })).toMatchObject({ status: 200, body: { id: 'heroimage01', sha256: NEW, filename: 'hero.jpg' } });
  });
});
