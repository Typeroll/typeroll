import { afterEach, expect, it, vi } from 'vitest';
import { S3Client } from '../../lib/net/s3';
import { createBuildMediaGrants } from '../../lib/publishing/r2-build-grants';
import { mediaReceiptKey } from '../../../../../scripts/fixtures/static-publication/media-receipt.mjs';

afterEach(() => vi.restoreAllMocks());

it('issues read-only materialization grants without private variant writes or historical aliases', async () => {
  const client = new S3Client({ region: 'auto', endpoint: 'https://example.r2.cloudflarestorage.com', forcePathStyle: true, credentials: { accessKeyId: 'synthetic', secretAccessKey: 'synthetic' } });
  let grant: any;
  vi.spyOn(client, 'send').mockImplementation(async (command: any) => { grant = JSON.parse(command.input.Body.toString()); return {}; });
  const sign = vi.spyOn(client, 'presign');
  const entry = { source_key: 'private/media/site/originals/a.png', public_key: 'media/site/a.png', public_path: '/a.png', sha256: 'a'.repeat(64), mime_type: 'image/png', aliases: [{ key: 'media/site/old.png' }] };
  const manifest = { account_id: 'a'.repeat(32), site_prefix: 'media/site', original_bucket: 'private', public_bucket: 'public', entries: [entry] };
  await createBuildMediaGrants(client, manifest, 'b'.repeat(64));
  const coldSignatures = sign.mock.calls.length, coldBytes = Buffer.byteLength(JSON.stringify(grant)); sign.mockClear();
  await createBuildMediaGrants(client, manifest, 'b'.repeat(64), 21600, true);
  expect(grant.prepared).toEqual({});
  expect(Object.keys(grant.objects)).toHaveLength(12); // Original, ten variants and the durable completion receipt.
  expect(grant.objects[mediaReceiptKey(manifest, entry)]).toEqual({ get: expect.any(String) });
  expect(Object.values(grant.objects).every((value: any) => Object.keys(value).join() === 'get')).toBe(true);
  expect(Object.keys(grant.objects).some(key => key.includes('/old.png'))).toBe(false);
  expect(sign.mock.calls.length).toBeLessThan(coldSignatures / 4);
  expect(Buffer.byteLength(JSON.stringify(grant))).toBeLessThan(coldBytes / 4);
  client.destroy();
});

it('grants the exact completion receipt and keeps private preparation unpublished', async () => {
  const client = new S3Client({ region: 'auto', endpoint: 'https://example.r2.cloudflarestorage.com', forcePathStyle: true, credentials: { accessKeyId: 'synthetic', secretAccessKey: 'synthetic' } });
  let grant: any;
  vi.spyOn(client, 'send').mockImplementation(async (command: any) => { grant = JSON.parse(command.input.Body.toString()); return {}; });
  const entry = { source_key: 'private/media/site/originals/a.png', public_key: 'media/site/a.png', public_path: '/a.png', sha256: 'a'.repeat(64), mime_type: 'image/png', aliases: [{ key: 'media/site/old.png', url: 'https://media.example.com/old.png' }] };
  const manifest = { account_id: 'a'.repeat(32), site_prefix: 'media/site', original_bucket: 'private', public_bucket: 'public', entries: [entry] };
  try {
    await createBuildMediaGrants(client, manifest, 'b'.repeat(64));
    const key = mediaReceiptKey(manifest, entry);
    expect(Object.keys(grant.objects).filter(key => key.includes('.prepared-v2.'))).toEqual([key]);
    expect(grant.objects[entry.public_key + '.v2.original.' + entry.sha256.slice(0, 16) + '.avif']).toBeDefined();
    expect(Object.keys(grant.prepared).some(key => key.endsWith('/original.avif'))).toBe(true);
    expect(Object.keys(grant.objects).some(key => key.includes('.v1.'))).toBe(false);
    expect(grant.objects[key].headers['if-none-match']).toBe('*');
    expect(new URL(grant.objects[key].get).pathname).toBe('/public/' + key);
    await createBuildMediaGrants(client, { ...manifest, cache_only: true }, 'b'.repeat(64));
    expect(grant.objects).toEqual({});
  } finally { client.destroy(); }
});

it('grants the exact share copy and receipt of a share image on a separate media host, and nothing on the website host', async () => {
  const client = new S3Client({ region: 'auto', endpoint: 'https://example.r2.cloudflarestorage.com', forcePathStyle: true, credentials: { accessKeyId: 'synthetic', secretAccessKey: 'synthetic' } });
  let grant: any;
  vi.spyOn(client, 'send').mockImplementation(async (command: any) => { grant = JSON.parse(command.input.Body.toString()); return {}; });
  const entry = { source_key: 'private/media/site/originals/logo.svg', public_key: 'media/site/logo.svg', public_path: '/logo.svg', cdn_url: 'https://media.example.com/logo.svg',
    sha256: 'a'.repeat(64), mime_type: 'image/svg+xml', share_source: true, aliases: [{ key: 'media/site/old/logo.svg', url: 'https://media.shared.example/old/logo.svg' }] };
  const manifest = { delivery: 'r2', media_host: 'media.example.com', website_host: 'www.example.com', share_background: '#fbfaf6', account_id: 'a'.repeat(32), site_prefix: 'media/site', original_bucket: 'private', public_bucket: 'public', entries: [entry] };
  const suffix = `.share-s1.card.${'a'.repeat(16)}.fbfaf6.png`;
  try {
    await createBuildMediaGrants(client, manifest, 'b'.repeat(64));
    expect(Object.keys(grant.objects).filter(key => key.includes('.share-')).sort()).toEqual([
      entry.public_key + suffix, entry.public_key + suffix + '.receipt.json', 'media/site/old/logo.svg' + suffix].sort());
    expect(grant.objects[entry.public_key + suffix].headers).toMatchObject({ 'content-type': 'image/png', 'if-none-match': '*' });
    await createBuildMediaGrants(client, { ...manifest, delivery: 'static', media_host: 'www.example.com' }, 'b'.repeat(64));
    expect(Object.keys(grant.objects).some(key => key.includes('.share-'))).toBe(false);
  } finally { client.destroy(); }
});

it('grants the exact logo variants and receipt of the site logo, under its own key only, and nothing for other images', async () => {
  const client = new S3Client({ region: 'auto', endpoint: 'https://example.r2.cloudflarestorage.com', forcePathStyle: true, credentials: { accessKeyId: 'synthetic', secretAccessKey: 'synthetic' } });
  let grant: any;
  vi.spyOn(client, 'send').mockImplementation(async (command: any) => { grant = JSON.parse(command.input.Body.toString()); return {}; });
  const entry = { source_key: 'private/media/site/originals/logo.png', public_key: 'media/site/logo.png', public_path: '/logo.png', cdn_url: 'https://media.example.com/logo.png',
    sha256: 'a'.repeat(64), mime_type: 'image/png', logo_source: true, aliases: [{ key: 'media/site/old/logo.png', url: 'https://media.shared.example/old/logo.png' }] };
  const photo = { ...entry, source_key: 'private/media/site/originals/photo.png', public_key: 'media/site/photo.png', public_path: '/photo.png', cdn_url: 'https://media.example.com/photo.png',
    sha256: 'c'.repeat(64), logo_source: undefined, aliases: [] };
  const manifest = { delivery: 'r2', media_recipe: 'v3', media_host: 'media.example.com', website_host: 'www.example.com', account_id: 'a'.repeat(32), site_prefix: 'media/site', original_bucket: 'private', public_bucket: 'public', entries: [entry, photo] };
  const hash = 'a'.repeat(16);
  const expected = [...[80, 160, 240].flatMap(width => ['webp', 'avif'].map(format => `media/site/logo.png.logo-l1.w${width}.${hash}.${format}`)), `media/site/logo.png.logo-l1.${hash}.receipt.json`];
  try {
    await createBuildMediaGrants(client, manifest, 'b'.repeat(64));
    const logoKeys = Object.keys(grant.objects).filter(key => key.includes('.logo-'));
    expect(logoKeys.sort()).toEqual(expected.sort());
    expect(grant.objects['media/site/logo.png.logo-l1.w80.' + hash + '.avif'].headers).toMatchObject({ 'content-type': 'image/avif', 'if-none-match': '*', 'cache-control': 'public, max-age=31536000, immutable' });
    expect(grant.objects[`media/site/logo.png.logo-l1.${hash}.receipt.json`].headers).toMatchObject({ 'content-type': 'application/json' });
    // The ordinary variants are granted exactly as before: ten with receipts for each image, and the logo's alias copies.
    expect(Object.keys(grant.objects).filter(key => key.includes('.v3.'))).toHaveLength(50);
    // Final materialization reads the receipt and copies; it writes nothing.
    await createBuildMediaGrants(client, manifest, 'b'.repeat(64), 21600, true);
    expect(Object.keys(grant.objects).filter(key => key.includes('.logo-')).sort()).toEqual(expected.sort());
    expect(expected.every(key => Object.keys(grant.objects[key]).join() === 'get')).toBe(true);
    await createBuildMediaGrants(client, { ...manifest, media_recipe: undefined }, 'b'.repeat(64));
    expect(Object.keys(grant.objects).some(key => key.includes('.logo-'))).toBe(false);
  } finally { client.destroy(); }
});

it('grants the exact mid variants and receipt of a marked image, under its own key only, and nothing for unmarked images', async () => {
  const client = new S3Client({ region: 'auto', endpoint: 'https://example.r2.cloudflarestorage.com', forcePathStyle: true, credentials: { accessKeyId: 'synthetic', secretAccessKey: 'synthetic' } });
  let grant: any;
  vi.spyOn(client, 'send').mockImplementation(async (command: any) => { grant = JSON.parse(command.input.Body.toString()); return {}; });
  const entry = { source_key: 'private/media/site/originals/hero.jpg', public_key: 'media/site/hero.jpg', public_path: '/hero.jpg', cdn_url: 'https://media.example.com/hero.jpg',
    sha256: 'a'.repeat(64), mime_type: 'image/jpeg', mid_source: true, aliases: [{ key: 'media/site/old/hero.jpg', url: 'https://media.shared.example/old/hero.jpg' }] };
  const unmarked = { ...entry, source_key: 'private/media/site/originals/photo.jpg', public_key: 'media/site/photo.jpg', public_path: '/photo.jpg', cdn_url: 'https://media.example.com/photo.jpg',
    sha256: 'c'.repeat(64), mid_source: undefined, aliases: [] };
  const vector = { ...unmarked, source_key: 'private/media/site/originals/mark.svg', public_key: 'media/site/mark.svg', public_path: '/mark.svg', cdn_url: 'https://media.example.com/mark.svg',
    sha256: 'd'.repeat(64), mime_type: 'image/svg+xml', mid_source: true };
  const manifest = { delivery: 'r2', media_recipe: 'v3', media_host: 'media.example.com', website_host: 'www.example.com', account_id: 'a'.repeat(32), site_prefix: 'media/site', original_bucket: 'private', public_bucket: 'public', entries: [entry, unmarked, vector] };
  const hash = 'a'.repeat(16);
  const expected = [...['webp', 'avif'].map(format => `media/site/hero.jpg.mid-m1.w768.${hash}.${format}`), `media/site/hero.jpg.mid-m1.${hash}.receipt.json`];
  try {
    await createBuildMediaGrants(client, manifest, 'b'.repeat(64));
    expect(Object.keys(grant.objects).filter(key => key.includes('.mid-')).sort()).toEqual(expected.sort());
    expect(grant.objects[`media/site/hero.jpg.mid-m1.w768.${hash}.avif`].headers).toMatchObject({ 'content-type': 'image/avif', 'if-none-match': '*', 'cache-control': 'public, max-age=31536000, immutable' });
    expect(grant.objects[`media/site/hero.jpg.mid-m1.${hash}.receipt.json`].headers).toMatchObject({ 'content-type': 'application/json' });
    // The ordinary variants are granted exactly as before: ten with receipts for each raster image, and the alias copies of the first.
    expect(Object.keys(grant.objects).filter(key => key.includes('.v3.'))).toHaveLength(50);
    // Final materialization reads the receipt and copies; it writes nothing.
    await createBuildMediaGrants(client, manifest, 'b'.repeat(64), 21600, true);
    expect(Object.keys(grant.objects).filter(key => key.includes('.mid-')).sort()).toEqual(expected.sort());
    expect(expected.every(key => Object.keys(grant.objects[key]).join() === 'get')).toBe(true);
    await createBuildMediaGrants(client, { ...manifest, media_recipe: undefined }, 'b'.repeat(64));
    expect(Object.keys(grant.objects).some(key => key.includes('.mid-'))).toBe(false);
  } finally { client.destroy(); }
});

it('grants each entry with its own manifest and refuses manifests from another storage target', async () => {
  const client = new S3Client({ region: 'auto', endpoint: 'https://example.r2.cloudflarestorage.com', forcePathStyle: true, credentials: { accessKeyId: 'synthetic', secretAccessKey: 'synthetic' } });
  let grant: any;
  vi.spyOn(client, 'send').mockImplementation(async (command: any) => { grant = JSON.parse(command.input.Body.toString()); return {}; });
  const storage = { account_id: 'a'.repeat(32), site_prefix: 'media/site', original_bucket: 'private', public_bucket: 'public' };
  const logo = (name: string) => ({ source_key: `private/media/site/originals/${name}.svg`, public_key: `media/site/${name}.svg`, public_path: `/${name}.svg`,
    cdn_url: `https://media.example.com/${name}.svg`, sha256: (name === 'old' ? 'a' : 'c').repeat(64), mime_type: 'image/svg+xml', share_source: true });
  const retained = { ...storage, delivery: 'static', website_host: 'www.example.com', entries: [logo('old')] };
  const current = { ...storage, delivery: 'r2', media_host: 'media.example.com', website_host: 'www.example.com', share_background: '#fbfaf6', entries: [logo('new')] };
  try {
    await createBuildMediaGrants(client, [retained, current], 'b'.repeat(64));
    const separate = await createBuildMediaGrants(client, current, 'b'.repeat(64)).then(() => grant);
    await createBuildMediaGrants(client, [retained, current], 'b'.repeat(64));
    for (const [manifest, entry] of [[retained, retained.entries[0]], [current, current.entries[0]]] as const) {
      expect(grant.objects[mediaReceiptKey(manifest, entry)]).toBeDefined();
      expect(grant.originals[entry.source_key]).toBeDefined();
    }
    // The current manifest's share copy is granted only for its own entry.
    const shares = Object.keys(grant.objects).filter(key => key.includes('.share-'));
    expect(shares.length).toBeGreaterThan(0);
    expect(shares.every(key => key.startsWith('media/site/new.svg'))).toBe(true);
    expect(shares.sort()).toEqual(Object.keys(separate.objects).filter(key => key.includes('.share-')).sort());
    await expect(createBuildMediaGrants(client, [current, { ...retained, public_bucket: 'other' }], 'b'.repeat(64))).rejects.toThrow('Invalid media grant scope');
  } finally { client.destroy(); }
});

it('keeps retained v2 objects exact and grants the v3 summary only in the private preparation bucket', async () => {
  const client = new S3Client({ region: 'auto', endpoint: 'https://example.r2.cloudflarestorage.com', forcePathStyle: true, credentials: { accessKeyId: 'synthetic', secretAccessKey: 'synthetic' } });
  let grant: any;
  vi.spyOn(client, 'send').mockImplementation(async (command: any) => { grant = JSON.parse(command.input.Body.toString()); return {}; });
  const entry = { source_key: 'private/media/site/originals/a.png', public_key: 'media/site/a.png', public_path: '/a.png', sha256: 'a'.repeat(64), mime_type: 'image/png', aliases: [] };
  const legacy = { account_id: 'a'.repeat(32), site_prefix: 'media/site', original_bucket: 'private', public_bucket: 'public', entries: [entry] };
  const current = { ...legacy, media_recipe: 'v3' };
  try {
    await createBuildMediaGrants(client, [legacy, current], 'b'.repeat(64));
    expect(grant.objects[mediaReceiptKey(legacy, entry)]).toBeDefined();
    expect(grant.objects[mediaReceiptKey(current, entry)]).toBeDefined();
    for (const version of ['v2', 'v3']) expect(grant.objects[`${entry.public_key}.${version}.original.${entry.sha256.slice(0, 16)}.avif`]).toBeDefined();
    const key = `private/media/site/prepared/v3/${entry.sha256}/metadata.png.json`;
    expect(new URL(grant.prepared[key].get).pathname).toBe('/private/' + key);
    expect(grant.prepared[key].headers['if-none-match']).toBe('*');
    expect(Object.keys(grant.objects).some(key => key.includes('metadata.json'))).toBe(false);
    await createBuildMediaGrants(client, current, 'b'.repeat(64), 21600, true);
    expect(grant.prepared).toEqual({});
    expect(Object.values(grant.objects).every((value: any) => !value.put)).toBe(true);
    await createBuildMediaGrants(client, { ...current, cache_only: true }, 'b'.repeat(64));
    expect(grant.objects).toEqual({}); expect(grant.prepared[key]).toBeDefined();
    expect(Object.keys(grant.prepared).some(key => key.includes('/prepared/v2/')), 'new uploads never receive speculative legacy grants').toBe(false);
    await createBuildMediaGrants(client, { ...current, entries: [{ ...entry, legacy_prepared_source: { source_sha256: entry.sha256 } }] }, 'b'.repeat(64));
    const legacyGrants = Object.entries(grant.prepared).filter(([key]) => key.includes('/prepared/v2/'));
    expect(legacyGrants).toHaveLength(20);
    expect(legacyGrants.every(([, value]) => Object.keys(value as object).join() === 'get')).toBe(true);
  } finally { client.destroy(); }
});

it('grants an Office document as a download on the media host, and its receipt without one', async () => {
  const client = new S3Client({ region: 'auto', endpoint: 'https://example.r2.cloudflarestorage.com', forcePathStyle: true, credentials: { accessKeyId: 'synthetic', secretAccessKey: 'synthetic' } });
  let grant: any;
  vi.spyOn(client, 'send').mockImplementation(async (command: any) => { grant = JSON.parse(command.input.Body.toString()); return {}; });
  const type = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  const entry = { source_key: 'private/media/site/originals/plan.docx', public_key: 'media/site/plan.docx', public_path: '/plan.docx', sha256: 'a'.repeat(64), mime_type: type, aliases: [] };
  const pdf = { ...entry, source_key: 'private/media/site/originals/menu.pdf', public_key: 'media/site/menu.pdf', public_path: '/menu.pdf', sha256: 'c'.repeat(64), mime_type: 'application/pdf' };
  const manifest = { account_id: 'a'.repeat(32), site_prefix: 'media/site', original_bucket: 'private', public_bucket: 'public', entries: [entry, pdf] };
  try {
    await createBuildMediaGrants(client, manifest, 'b'.repeat(64));
    const document = grant.objects[entry.public_key];
    expect(document.headers).toEqual({ 'content-type': type, 'cache-control': 'public, max-age=31536000, immutable', 'if-none-match': '*', 'content-disposition': 'attachment' });
    expect(new URL(document.put).searchParams.get('X-Amz-SignedHeaders')).toContain('content-disposition');
    expect(Object.keys(grant.objects)).toHaveLength(4); // Each file and its completion receipt; no image variants.
    expect(grant.objects[mediaReceiptKey(manifest, entry)].headers['content-disposition']).toBeUndefined();
    expect(grant.objects[pdf.public_key].headers['content-disposition']).toBeUndefined();
  } finally { client.destroy(); }
});
