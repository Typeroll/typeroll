import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { createHash } from 'node:crypto';
import { prepareMedia, prepareMediaBatch, PREPARED_ENTRY_KEY_FORMAT } from './fixtures/static-publication/media.mjs';
import { preparedEntryKey, preparedMediaReuse } from './fixtures/static-publication/media-prepared.mjs';
import { mediaPreparationScope } from './fixtures/static-publication/media-preparation.mjs';
import { mediaReceiptKey } from './fixtures/static-publication/media-receipt.mjs';
import { MEDIA_RECIPE_VERSION, MEDIA_VARIANT_WIDTHS, MEDIA_VARIANT_SLOTS, LOGO_RECIPE_VERSION, LOGO_VARIANT_WIDTHS, logoVariantSuffix, logoVariantTarget,
  logoVariantWidths, mediaVariantSuffix, preparedImageReceiptKey, validLogoVariantReceipt, validPreparedLogoVariants } from './fixtures/static-publication/media-recipe.mjs';

// The site logo gets its own small variants (render version 37) beside the
// ordinary ones: exact grants, immutable source-bound keys, one receipt, and
// no change to any other image's keys or preparation.
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const account = 'a'.repeat(32), prefix = 'media/abcdefghij', origin = `https://${account}.r2.cloudflarestorage.com`;

async function withLogoFixture(run, { logoWidth = 600, delivery = 'r2', grantLogo = true } = {}) {
  const root = await fs.mkdtemp(path.join(process.env.TMPDIR || os.tmpdir(), 'logo-variants-'));
  const fetchBefore = globalThis.fetch, envBefore = process.env.TYPEROLL_BUILD_MEDIA_ACCESS;
  const logo = await sharp({ create: { width: logoWidth, height: Math.round(logoWidth / 4), channels: 4, background: '#c60075' } }).png().toBuffer();
  const photo = await sharp({ create: { width: 800, height: 600, channels: 3, background: '#3366aa' } }).jpeg().toBuffer();
  const stored = new Map(), writes = [], objects = {}, prepared = {}, originals = {};
  const mediaHost = delivery === 'static' ? 'www.site.test' : 'media.site.test';
  const entries = [
    { id: 'logo', mime_type: 'image/png', bytes: logo, name: 'logo.png', logo_source: true },
    { id: 'photo', mime_type: 'image/jpeg', bytes: photo, name: 'photo.jpg' },
  ].map(({ id, mime_type, bytes, name, logo_source }) => {
    const sourceKey = `private/${prefix}/originals/${name}`;
    stored.set(sourceKey, bytes); originals[sourceKey] = `${origin}/${sourceKey}`;
    return { id, mime_type, source_key: sourceKey, public_key: `${prefix}/${name}`, public_path: `/media/${name}`, cdn_url: `https://${mediaHost}/media/${name}`,
      sha256: sha(bytes), size_bytes: bytes.length, aliases: [], media_recipe: 'v3', ...(logo_source ? { logo_source } : {}) };
  });
  const manifest = { delivery, media_recipe: 'v3', account_id: account, original_bucket: 'private', public_bucket: 'public', site_prefix: prefix,
    website_host: 'www.site.test', media_host: mediaHost, entries };
  const grant = key => ({ get: `${origin}/${key}`, put: `${origin}/${key}`, headers: {} });
  for (const entry of entries) {
    objects[entry.public_key] = grant(entry.public_key);
    objects[mediaReceiptKey(manifest, entry)] = grant(mediaReceiptKey(manifest, entry));
    for (const slot of MEDIA_VARIANT_SLOTS) for (const format of ['webp', 'avif']) {
      const suffix = mediaVariantSuffix(slot, entry.sha256, format, 'v3');
      objects[entry.public_key + suffix] = grant(entry.public_key + suffix);
      objects[entry.public_key + suffix + '.receipt.json'] = grant(entry.public_key + suffix + '.receipt.json');
      for (const tail of ['', '.receipt.json']) { const key = `private/${prefix}/prepared/v3/${entry.sha256}/${slot}.${format}${tail}`; prepared[key] = grant(key); }
    }
    const metadata = preparedImageReceiptKey(prefix, entry.sha256, 'v3', entry.mime_type); prepared[metadata] = grant(metadata);
    const target = logoVariantTarget(manifest, entry);
    if (target && grantLogo) for (const key of [target.receipt_key, ...target.variants.map(variant => variant.key)]) objects[key] = grant(key);
  }
  const grants = Buffer.from(JSON.stringify({ publication_id: 'frozen', expires_at: Date.now() + 60_000, account_id: account, original_bucket: 'private', public_bucket: 'public', originals, objects, prepared }));
  process.env.TYPEROLL_BUILD_MEDIA_ACCESS = JSON.stringify({ grant_url: `${origin}/grant`, sha256: sha(grants) });
  globalThis.fetch = async (address, options = {}) => {
    const key = new URL(address).pathname.slice(1);
    if (key === 'grant') return new Response(grants);
    if (options.method === 'PUT') {
      if (stored.has(key)) return new Response(null, { status: 412 });
      stored.set(key, Buffer.from(options.body)); writes.push(key); return new Response(null);
    }
    return stored.has(key) ? new Response(stored.get(key)) : new Response(null, { status: 404 });
  };
  const publication = () => ({ publication_id: 'frozen', site_url: 'https://www.site.test', settings: {}, contentTypes: [], pages: [],
    media: entries.map(entry => ({ id: entry.id, cdn_url: entry.cdn_url, mime_type: entry.mime_type, size_bytes: entry.size_bytes })), media_manifest: manifest });
  try { await run({ publication, manifest, entries, stored, writes, root }); }
  finally {
    globalThis.fetch = fetchBefore;
    if (envBefore === undefined) delete process.env.TYPEROLL_BUILD_MEDIA_ACCESS; else process.env.TYPEROLL_BUILD_MEDIA_ACCESS = envBefore;
    await fs.rm(root, { recursive: true, force: true });
  }
}

test('logo variants are a separate role: the media recipe and its widths are unchanged', () => {
  assert.equal(MEDIA_RECIPE_VERSION, 'v3');
  assert.deepEqual(MEDIA_VARIANT_WIDTHS, [320, 640, 1024, 1920]);
  assert.equal(LOGO_RECIPE_VERSION, 'l1');
  assert.deepEqual(LOGO_VARIANT_WIDTHS, [80, 160, 240]);
  assert.equal(PREPARED_ENTRY_KEY_FORMAT, 4);
  const hash = 'ab'.repeat(32);
  assert.equal(logoVariantSuffix(80, hash, 'webp'), `.logo-l1.w80.${hash.slice(0, 16)}.webp`);
  assert.throws(() => logoVariantSuffix(320, hash, 'webp'), /Invalid logo variant/);
  assert.throws(() => logoVariantSuffix(80, hash, 'jpeg'), /Invalid logo variant/);
  // Never upscaled: only widths smaller than the prepared image.
  assert.deepEqual(logoVariantWidths(600), [80, 160, 240]);
  assert.deepEqual(logoVariantWidths(160), [80]);
  assert.deepEqual(logoVariantWidths(80), []);
  assert.deepEqual(logoVariantWidths(undefined), []);
});

test('only a v3 raster site logo has logo variant targets', () => {
  const manifest = { media_recipe: 'v3' };
  const entry = { logo_source: true, mime_type: 'image/png', sha256: 'c'.repeat(64), public_key: 'media/site/logo.png', cdn_url: 'https://m.test/logo.png' };
  const target = logoVariantTarget(manifest, entry);
  assert.equal(target.receipt_key, `media/site/logo.png.logo-l1.${'c'.repeat(16)}.receipt.json`);
  assert.deepEqual(target.variants.map(variant => variant.key), [80, 160, 240].flatMap(width => ['webp', 'avif'].map(format => `media/site/logo.png.logo-l1.w${width}.${'c'.repeat(16)}.${format}`)));
  assert.equal(logoVariantTarget(manifest, { ...entry, logo_source: undefined }), null);
  assert.equal(logoVariantTarget(manifest, { ...entry, mime_type: 'image/svg+xml' }), null);
  assert.equal(logoVariantTarget({ media_recipe: 'v2' }, entry), null);
  assert.equal(logoVariantTarget({}, entry), null);
});

test('marking the logo leaves every other entry\'s prepared-entry key and preparation scope unchanged', () => {
  const manifest = { media_recipe: 'v3', account_id: account, original_bucket: 'private', public_bucket: 'public', site_prefix: prefix,
    delivery: 'r2', website_host: 'www.site.test', media_host: 'media.site.test', entries: [] };
  const plain = { id: 'photo', source_key: `private/${prefix}/originals/photo.jpg`, sha256: 'd'.repeat(64), size_bytes: 10, mime_type: 'image/jpeg',
    public_key: `${prefix}/photo.jpg`, public_path: '/photo.jpg', cdn_url: 'https://media.site.test/photo.jpg', aliases: [] };
  const logo = { ...plain, id: 'logo', sha256: 'e'.repeat(64), public_key: `${prefix}/logo.png`, public_path: '/logo.png', cdn_url: 'https://media.site.test/logo.png', mime_type: 'image/png' };
  const before = { publication_id: 'p', media_manifest: { ...manifest, entries: [plain, logo] }, retained_media_manifests: [] };
  const after = { publication_id: 'p', media_manifest: { ...manifest, entries: [plain, { ...logo, logo_source: true }] }, retained_media_manifests: [] };
  assert.equal(preparedEntryKey(after, after.media_manifest, plain, false), preparedEntryKey(before, before.media_manifest, plain, false));
  assert.notEqual(preparedEntryKey(after, after.media_manifest, after.media_manifest.entries[1], false), preparedEntryKey(before, before.media_manifest, logo, false));
  // The completion receipt, which proves the ordinary variants, keeps its key.
  assert.equal(mediaReceiptKey(after.media_manifest, after.media_manifest.entries[1]), mediaReceiptKey(before.media_manifest, logo));
  // A publication without a marked logo keeps its preparation scope; marking one prepares again once.
  const keys = before.media_manifest.entries.map(entry => mediaReceiptKey(before.media_manifest, entry)).sort();
  assert.equal(mediaPreparationScope(before).scope, createHash('sha256').update(JSON.stringify(keys)).digest('hex'));
  assert.notEqual(mediaPreparationScope(after).scope, mediaPreparationScope(before).scope);
  assert.equal(mediaPreparationScope(after).total, mediaPreparationScope(before).total);
});

test('a cold publication prepares the logo variants once, with a receipt, and a warm one reuses them', () => withLogoFixture(async ({ publication, manifest, entries, stored, writes, root }) => {
  const first = publication();
  await prepareMedia(first, root);
  const target = logoVariantTarget(manifest, entries[0]);
  for (const variant of target.variants) assert.ok(stored.has(variant.key), variant.key);
  const receipt = JSON.parse(stored.get(target.receipt_key));
  assert.ok(validLogoVariantReceipt(receipt, entries[0].sha256, 600));
  const logo = first.media.find(item => item.id === 'logo');
  assert.deepEqual(logo.logo_variants.map(variant => `${variant.width}.${variant.format}`), ['80.webp', '80.avif', '160.webp', '160.avif', '240.webp', '240.avif']);
  assert.ok(logo.logo_variants.every(variant => variant.cdn_url.startsWith('https://media.site.test/media/logo.png.logo-l1.w') && /^[a-f0-9]{64}$/.test(variant.sha256)));
  for (const variant of logo.logo_variants) {
    const metadata = await sharp(stored.get(target.variants.find(candidate => candidate.url === variant.cdn_url).key)).metadata();
    assert.equal(metadata.width, variant.width);
    assert.equal(metadata.format, variant.format === 'avif' ? 'heif' : 'webp');
  }
  assert.ok(validPreparedLogoVariants(manifest, entries[0], logo));
  // Another image gets no logo variants and no logo objects.
  assert.equal(first.media.find(item => item.id === 'photo').logo_variants, undefined);
  assert.ok(!writes.some(key => key.includes('photo.jpg.logo-')));

  writes.length = 0;
  const second = publication();
  await prepareMedia(second, root);
  assert.deepEqual(writes, [], 'an unchanged logo is never encoded or written again');
  assert.deepEqual(second.media.find(item => item.id === 'logo').logo_variants, logo.logo_variants);
}));

test('a narrow logo gets only smaller variants and a logo narrower than 80 px gets none', async () => {
  await withLogoFixture(async ({ publication, root }) => {
    const pub = publication(); await prepareMedia(pub, root);
    assert.deepEqual(pub.media.find(item => item.id === 'logo').logo_variants.map(variant => variant.width), [80, 80]);
  }, { logoWidth: 120 });
  await withLogoFixture(async ({ publication, root, writes }) => {
    const pub = publication(); await prepareMedia(pub, root);
    assert.equal(pub.media.find(item => item.id === 'logo').logo_variants, undefined);
    assert.ok(!writes.some(key => key.includes('.logo-')));
  }, { logoWidth: 64 });
});

test('without exact grants the logo keeps its markup and the publication succeeds', () => withLogoFixture(async ({ publication, root, writes }) => {
  const pub = publication(); await prepareMedia(pub, root);
  assert.equal(pub.media.find(item => item.id === 'logo').logo_variants, undefined);
  assert.ok(!writes.some(key => key.includes('.logo-')));
}, { grantLogo: false }));

test('a website that serves its own media publishes the logo variants beside the logo', () => withLogoFixture(async ({ publication, root }) => {
  const pub = publication();
  const files = await prepareMedia(pub, root);
  const logo = pub.media.find(item => item.id === 'logo');
  for (const variant of logo.logo_variants) {
    const local = new URL(variant.cdn_url).pathname;
    const file = files.find(candidate => candidate.path === local);
    assert.ok(file && !file.local_only, local);
    assert.equal(sha(await fs.readFile(file.source)), variant.sha256);
  }
}, { delivery: 'static' }));

test('a corrupted logo variant fails verification instead of being referenced', () => withLogoFixture(async ({ publication, manifest, entries, stored, root }) => {
  await prepareMedia(publication(), root);
  const target = logoVariantTarget(manifest, entries[0]);
  stored.set(target.variants[0].key, Buffer.from('tampered'));
  await assert.rejects(prepareMedia(publication(), root), /byte verification/);
}));

test('batched preparation writes the logo variants and final materialization only reads them', () => withLogoFixture(async ({ publication, manifest, entries, writes, root }) => {
  await prepareMediaBatch(publication(), root);
  const target = logoVariantTarget(manifest, entries[0]);
  assert.ok(target.variants.every(variant => writes.includes(variant.key)) && writes.includes(target.receipt_key));
  writes.length = 0;
  const pub = publication();
  const result = await prepareMediaBatch(pub, root, 0, { materialize: true, captureMetadata: true });
  assert.deepEqual(writes, []);
  const logo = result.media.find(item => item.id === 'logo');
  assert.equal(logo.logo_variants.length, 6);
  // Recorded metadata is reused only with the exact logo variants.
  const key = preparedEntryKey(pub, manifest, entries[0]);
  assert.ok(result.prepared_entries[key]);
  const reusable = Object.fromEntries(result.files.map(file => [file.path.slice(1), { sha256: file.sha256, size: file.size }]));
  assert.equal(preparedMediaReuse(pub, manifest, entries[0], reusable, result.prepared_entries).reusable, true);
  const missing = structuredClone(result.prepared_entries); delete missing[key].media[0].logo_variants;
  assert.equal(preparedMediaReuse(pub, manifest, entries[0], reusable, missing).reusable, false);
  const reused = await prepareMediaBatch(publication(), root, 0, { materialize: true, preparedEntries: result.prepared_entries, reusableFiles: reusable });
  assert.equal(reused.metadata_reused, 2);
  assert.deepEqual(reused.media.find(item => item.id === 'logo').logo_variants, logo.logo_variants);
}));
