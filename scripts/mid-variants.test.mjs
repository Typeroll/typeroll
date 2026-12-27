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
import { MEDIA_RECIPE_VERSION, MEDIA_RECIPE_VERSIONS, MEDIA_VARIANT_WIDTHS, MEDIA_VARIANT_SLOTS, LOGO_RECIPE_VERSION, LOGO_VARIANT_WIDTHS, MID_RECIPE_VERSION, MID_VARIANT_WIDTH,
  MID_VARIANT_MIN_WIDTH, MID_VARIANT_QUALITY, mediaVariantCandidates, mediaVariantSuffix, midVariantSuffix, midVariantTarget, midVariantWidths, logoVariantTarget, preparedImageReceiptKey,
  validMidVariantReceipt, validPreparedMidVariants, validPreparedImageReceipt } from './fixtures/static-publication/media-recipe.mjs';

// An image at least 1024 px wide gets one more copy, 768 px wide, beside its
// ordinary variants: exact grants, immutable source-bound keys, one receipt,
// and no change to any ordinary variant, receipt or address.
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const account = 'a'.repeat(32), prefix = 'media/abcdefghij', origin = `https://${account}.r2.cloudflarestorage.com`;
const flat = (width, height, background = '#3366aa') => sharp({ create: { width, height, channels: 3, background } });

/** `images`: [id, name, mime, bytes]. `marked`: whether the portal marked the entries (`mid_source`). */
async function withMidFixture(run, { images, delivery = 'r2', grantMid = true, marked = true } = {}) {
  const root = await fs.mkdtemp(path.join(process.env.TMPDIR || os.tmpdir(), 'mid-variants-'));
  const fetchBefore = globalThis.fetch, envBefore = process.env.TYPEROLL_BUILD_MEDIA_ACCESS;
  images ??= [['wide', 'wide.jpg', 'image/jpeg', await flat(2100, 1400).jpeg().toBuffer()], ['narrow', 'narrow.jpg', 'image/jpeg', await flat(1000, 600, '#aa6633').jpeg().toBuffer()]];
  const stored = new Map(), writes = [];
  const mediaHost = delivery === 'static' ? 'www.site.test' : 'media.site.test';
  const base = images.map(([id, name, mime_type, bytes]) => {
    const sourceKey = `private/${prefix}/originals/${name}`;
    stored.set(sourceKey, bytes);
    return { id, mime_type, source_key: sourceKey, public_key: `${prefix}/${name}`, public_path: `/media/${name}`, cdn_url: `https://${mediaHost}/media/${name}`,
      sha256: sha(bytes), size_bytes: bytes.length, aliases: [{ key: `${prefix}/old/${name}`, url: `https://${mediaHost}/old/${name}` }], media_recipe: 'v3' };
  });
  const grant = key => ({ get: `${origin}/${key}`, put: `${origin}/${key}`, headers: {} });
  let grants;
  /** A publication of the same library; `mid` false is what a release before the mid recipe froze. */
  const publication = (mid = marked) => {
    const entries = base.map(entry => ({ ...entry, ...(mid ? { mid_source: true } : {}) }));
    const manifest = { delivery, media_recipe: 'v3', account_id: account, original_bucket: 'private', public_bucket: 'public', site_prefix: prefix,
      website_host: 'www.site.test', media_host: mediaHost, entries };
    const objects = {}, prepared = {}, originals = {};
    for (const entry of entries) {
      originals[entry.source_key] = `${origin}/${entry.source_key}`;
      for (const key of [entry.public_key, ...entry.aliases.map(alias => alias.key)]) {
        objects[key] = grant(key);
        for (const slot of MEDIA_VARIANT_SLOTS) for (const format of ['webp', 'avif']) objects[key + mediaVariantSuffix(slot, entry.sha256, format, 'v3')] = grant(key + mediaVariantSuffix(slot, entry.sha256, format, 'v3'));
      }
      objects[mediaReceiptKey(manifest, entry)] = grant(mediaReceiptKey(manifest, entry));
      for (const slot of MEDIA_VARIANT_SLOTS) for (const format of ['webp', 'avif']) {
        const receipt = entry.public_key + mediaVariantSuffix(slot, entry.sha256, format, 'v3') + '.receipt.json';
        objects[receipt] = grant(receipt);
        for (const tail of ['', '.receipt.json']) { const key = `private/${prefix}/prepared/v3/${entry.sha256}/${slot}.${format}${tail}`; prepared[key] = grant(key); }
      }
      const metadata = preparedImageReceiptKey(prefix, entry.sha256, 'v3', entry.mime_type); prepared[metadata] = grant(metadata);
      const target = midVariantTarget(manifest, entry);
      if (target && grantMid) for (const key of [target.receipt_key, ...target.variants.map(variant => variant.key)]) objects[key] = grant(key);
    }
    grants = Buffer.from(JSON.stringify({ publication_id: 'frozen', expires_at: Date.now() + 60_000, account_id: account, original_bucket: 'private', public_bucket: 'public', originals, objects, prepared }));
    process.env.TYPEROLL_BUILD_MEDIA_ACCESS = JSON.stringify({ grant_url: `${origin}/grant`, sha256: sha(grants) });
    return { publication_id: 'frozen', site_url: 'https://www.site.test', settings: {}, contentTypes: [], pages: [],
      media: entries.map(entry => ({ id: entry.id, cdn_url: entry.cdn_url, mime_type: entry.mime_type, size_bytes: entry.size_bytes })), media_manifest: manifest };
  };
  globalThis.fetch = async (address, options = {}) => {
    const key = new URL(address).pathname.slice(1);
    if (key === 'grant') return new Response(grants);
    if (options.method === 'PUT') {
      if (stored.has(key)) return new Response(null, { status: 412 });
      stored.set(key, Buffer.from(options.body)); writes.push(key); return new Response(null);
    }
    return stored.has(key) ? new Response(stored.get(key)) : new Response(null, { status: 404 });
  };
  try { await run({ publication, stored, writes, root }); }
  finally {
    globalThis.fetch = fetchBefore;
    if (envBefore === undefined) delete process.env.TYPEROLL_BUILD_MEDIA_ACCESS; else process.env.TYPEROLL_BUILD_MEDIA_ACCESS = envBefore;
    await fs.rm(root, { recursive: true, force: true });
  }
}
const item = (publication, id) => publication.media.find(candidate => candidate.id === id);
const entryOf = (publication, id) => publication.media_manifest.entries.find(candidate => candidate.id === id);

test('mid variants are a separate role: the media recipe, its widths and slots, and the logo recipe are unchanged', () => {
  assert.equal(MEDIA_RECIPE_VERSION, 'v3');
  assert.deepEqual(MEDIA_RECIPE_VERSIONS, ['v2', 'v3']);
  assert.deepEqual(MEDIA_VARIANT_WIDTHS, [320, 640, 1024, 1920]);
  assert.deepEqual(MEDIA_VARIANT_SLOTS, ['w320', 'w640', 'w1024', 'w1920', 'original']);
  assert.deepEqual(mediaVariantCandidates(2100).map(candidate => candidate.slot), ['w320', 'w640', 'w1024', 'w1920', 'original']);
  assert.equal(LOGO_RECIPE_VERSION, 'l1');
  assert.deepEqual(LOGO_VARIANT_WIDTHS, [80, 160, 240]);
  assert.equal(MID_RECIPE_VERSION, 'm1');
  assert.equal(MID_VARIANT_WIDTH, 768);
  assert.equal(MID_VARIANT_MIN_WIDTH, 1024);
  assert.deepEqual(MID_VARIANT_QUALITY, { webp: 80, avif: 60 });
  assert.equal(PREPARED_ENTRY_KEY_FORMAT, 5);
  const hash = 'ab'.repeat(32);
  assert.equal(midVariantSuffix(hash, 'avif'), `.mid-m1.w768.${hash.slice(0, 16)}.avif`);
  assert.throws(() => midVariantSuffix(hash, 'jpeg'), /Invalid mid variant/);
  assert.throws(() => midVariantSuffix('abc', 'webp'), /Invalid mid variant/);
  // The ordinary suffix does not accept the new width: w768 is not a v3 slot.
  assert.throws(() => mediaVariantSuffix('w768', hash, 'webp'), /Invalid media variant/);
});

test('the rule: a 768 px copy only for an image at least 1024 px wide', () => {
  // From 1024 px the ordinary list goes 640w, 1024w, and the copy sits between them.
  for (const width of [1024, 1025, 1920, 2100, 6000]) assert.deepEqual(midVariantWidths(width), [768], String(width));
  // Narrower: the image's own width already follows 640w. Never the same picture again (768, 800), never upscaled (640).
  for (const width of [1023, 1000, 800, 769, 768, 767, 640, 1, 0, -5, 1024.5, NaN, undefined, null, '2100']) assert.deepEqual(midVariantWidths(width), [], String(width));
  // An ordinary list of an image that gets the copy never holds 768 itself, and has a candidate on each side.
  for (const width of [1024, 1500, 2100]) {
    const widths = mediaVariantCandidates(width).map(candidate => candidate.width);
    assert.ok(!widths.includes(768) && widths.includes(640) && widths.some(candidate => candidate >= 1024), String(width));
  }
});

test('only a marked v3 raster image has mid variant targets, under its own key', () => {
  const manifest = { media_recipe: 'v3' };
  const entry = { mid_source: true, mime_type: 'image/jpeg', sha256: 'c'.repeat(64), public_key: 'media/site/photo.jpg', cdn_url: 'https://m.test/photo.jpg' };
  const target = midVariantTarget(manifest, entry);
  assert.equal(target.receipt_key, `media/site/photo.jpg.mid-m1.${'c'.repeat(16)}.receipt.json`);
  assert.deepEqual(target.variants.map(variant => [variant.key, variant.url, variant.width, variant.mime_type]), ['webp', 'avif'].map(format =>
    [`media/site/photo.jpg.mid-m1.w768.${'c'.repeat(16)}.${format}`, `https://m.test/photo.jpg.mid-m1.w768.${'c'.repeat(16)}.${format}`, 768, `image/${format}`]));
  assert.equal(midVariantTarget(manifest, { ...entry, mid_source: undefined }), null);
  assert.equal(midVariantTarget(manifest, { ...entry, mime_type: 'image/svg+xml' }), null);
  assert.equal(midVariantTarget(manifest, { ...entry, mime_type: 'application/pdf' }), null);
  assert.equal(midVariantTarget(manifest, { ...entry, sha256: 'abc' }), null);
  assert.equal(midVariantTarget({ media_recipe: 'v2' }, entry), null);
  assert.equal(midVariantTarget({}, entry), null);
  // A marked site logo has both roles, each with its own objects.
  const logo = { ...entry, logo_source: true };
  const keys = [...midVariantTarget(manifest, logo).variants, ...logoVariantTarget(manifest, logo).variants].map(variant => variant.key);
  assert.equal(new Set(keys).size, 8);
});

test('a receipt is valid only for the exact source, width and both formats', () => {
  const hash = 'd'.repeat(64), variants = ['webp', 'avif'].map(format => ({ width: 768, format, sha256: 'e'.repeat(64), size_bytes: 10 }));
  const receipt = { format: 1, recipe: 'm1', source_sha256: hash, width: 2100, variants };
  assert.equal(validMidVariantReceipt(receipt, hash, 2100), true);
  for (const broken of [{ ...receipt, recipe: 'l1' }, { ...receipt, source_sha256: 'f'.repeat(64) }, { ...receipt, width: 2000 }, { ...receipt, variants: variants.slice(0, 1) },
    { ...receipt, variants: [...variants].reverse() }, { ...receipt, variants: variants.map(variant => ({ ...variant, width: 1024 })) }, { ...receipt, variants: variants.map(variant => ({ ...variant, size_bytes: 0 })) },
    { ...receipt, variants: variants.map(({ sha256: _sha, ...variant }) => variant) }, null]) assert.equal(validMidVariantReceipt(broken, hash, 2100), false);
  // No receipt is valid for an image that gets no copy.
  assert.equal(validMidVariantReceipt({ ...receipt, width: 1000 }, hash, 1000), false);
  const manifest = { media_recipe: 'v3' }, entry = { mid_source: true, mime_type: 'image/jpeg', sha256: hash, public_key: 'k', cdn_url: 'https://m.test/p.jpg' };
  const prepared = variants.map(variant => ({ ...variant, cdn_url: `https://m.test/p.jpg.mid-m1.w768.${hash.slice(0, 16)}.${variant.format}` }));
  assert.equal(validPreparedMidVariants(manifest, entry, { width: 2100, mid_variants: prepared }), true);
  assert.equal(validPreparedMidVariants(manifest, entry, { width: 2100 }), false);
  assert.equal(validPreparedMidVariants(manifest, entry, { width: 2100, mid_variants: prepared.map(variant => ({ ...variant, cdn_url: variant.cdn_url.replace('p.jpg', 'q.jpg') })) }), false);
  // Narrow, animated and unmarked images need none, and must carry none.
  assert.equal(validPreparedMidVariants(manifest, entry, { width: 1000 }), true);
  assert.equal(validPreparedMidVariants(manifest, entry, { width: 2100, animated: true }), true);
  assert.equal(validPreparedMidVariants(manifest, { ...entry, mid_source: undefined }, { width: 2100 }), true);
  assert.equal(validPreparedMidVariants(manifest, entry, { width: 1000, mid_variants: prepared }), false);
});

test('an unmarked entry keeps its prepared-entry key and preparation scope; a marked one prepares again once', () => {
  const manifest = { media_recipe: 'v3', account_id: account, original_bucket: 'private', public_bucket: 'public', site_prefix: prefix,
    delivery: 'r2', website_host: 'www.site.test', media_host: 'media.site.test', entries: [] };
  const photo = { id: 'photo', source_key: `private/${prefix}/originals/photo.jpg`, sha256: 'd'.repeat(64), size_bytes: 10, mime_type: 'image/jpeg',
    public_key: `${prefix}/photo.jpg`, public_path: '/photo.jpg', cdn_url: 'https://media.site.test/photo.jpg', aliases: [] };
  const guide = { ...photo, id: 'guide', sha256: 'e'.repeat(64), public_key: `${prefix}/guide.pdf`, public_path: '/guide.pdf', cdn_url: 'https://media.site.test/guide.pdf', mime_type: 'application/pdf' };
  const before = { publication_id: 'p', media_manifest: { ...manifest, entries: [photo, guide] }, retained_media_manifests: [] };
  const after = { publication_id: 'p', media_manifest: { ...manifest, entries: [{ ...photo, mid_source: true }, guide] }, retained_media_manifests: [] };
  assert.equal(preparedEntryKey(after, after.media_manifest, guide, false), preparedEntryKey(before, before.media_manifest, guide, false));
  assert.notEqual(preparedEntryKey(after, after.media_manifest, after.media_manifest.entries[0], false), preparedEntryKey(before, before.media_manifest, photo, false));
  // The completion receipt, which proves the ordinary variants, keeps its key.
  assert.equal(mediaReceiptKey(after.media_manifest, after.media_manifest.entries[0]), mediaReceiptKey(before.media_manifest, photo));
  const keys = before.media_manifest.entries.map(entry => mediaReceiptKey(before.media_manifest, entry)).sort();
  assert.equal(mediaPreparationScope(before).scope, createHash('sha256').update(JSON.stringify(keys)).digest('hex'));
  assert.notEqual(mediaPreparationScope(after).scope, mediaPreparationScope(before).scope);
  assert.equal(mediaPreparationScope(after).total, mediaPreparationScope(before).total);
  assert.equal(mediaPreparationScope(after).recipe, 'v3');
});

test('a cold publication prepares the mid variant once, with a receipt, and a warm one reuses it', () => withMidFixture(async ({ publication, stored, writes, root }) => {
  const first = publication();
  await prepareMedia(first, root);
  const manifest = first.media_manifest, entry = entryOf(first, 'wide'), target = midVariantTarget(manifest, entry);
  for (const variant of target.variants) assert.ok(stored.has(variant.key), variant.key);
  assert.ok(validMidVariantReceipt(JSON.parse(stored.get(target.receipt_key)), entry.sha256, 2100));
  const wide = item(first, 'wide');
  assert.deepEqual(wide.mid_variants.map(variant => `${variant.width}.${variant.format}`), ['768.webp', '768.avif']);
  for (const variant of wide.mid_variants) {
    assert.equal(variant.cdn_url, `https://media.site.test/media/wide.jpg.mid-m1.w768.${entry.sha256.slice(0, 16)}.${variant.format}`);
    const bytes = stored.get(target.variants.find(candidate => candidate.url === variant.cdn_url).key), metadata = await sharp(bytes).metadata();
    assert.deepEqual([metadata.width, metadata.height, metadata.format], [768, 512, variant.format === 'avif' ? 'heif' : 'webp']);
    assert.deepEqual([variant.sha256, variant.size_bytes], [sha(bytes), bytes.length]);
  }
  assert.ok(validPreparedMidVariants(manifest, entry, wide));
  // The ordinary variants are exactly what they were: no 768 among them.
  assert.deepEqual([...new Set(wide.variants.map(variant => variant.width))], [320, 640, 1024, 1920, 2100]);
  assert.ok(wide.variants.every(variant => /\.v3\.(?:w320|w640|w1024|w1920|original)\.[a-f0-9]{16}\.(?:webp|avif)$/.test(variant.cdn_url)));
  // The copy is smaller than the 1024 px variant it spares.
  for (const format of ['webp', 'avif']) assert.ok(wide.mid_variants.find(variant => variant.format === format).size_bytes <= wide.variants.find(variant => variant.format === format && variant.width === 1024).size_bytes);
  // A 1000 px image gets none, and no object of the role. Aliases get none either: pages name no alias of a mid variant.
  assert.equal(item(first, 'narrow').mid_variants, undefined);
  assert.deepEqual(writes.filter(key => key.includes('.mid-')).sort(), [target.receipt_key, ...target.variants.map(variant => variant.key)].sort());

  writes.length = 0;
  const second = publication();
  await prepareMedia(second, root);
  assert.deepEqual(writes, [], 'an unchanged image is never encoded or written again');
  assert.deepEqual(item(second, 'wide').mid_variants, wide.mid_variants);
  assert.deepEqual(item(second, 'wide').variants, wide.variants);
}));

test('a library published before the mid recipe keeps every object and address; the next publication adds only mid objects', () => withMidFixture(async ({ publication, stored, writes, root }) => {
  // What a release before the recipe froze: no entry is marked.
  const before = publication(false);
  await prepareMedia(before, root);
  assert.ok(!writes.some(key => key.includes('.mid-')));
  assert.ok(before.media.every(media => media.mid_variants === undefined));
  const snapshot = new Map(stored);
  writes.length = 0;
  const after = publication(true);
  await prepareMedia(after, root);
  assert.ok(writes.length === 3 && writes.every(key => key.includes('/wide.jpg.mid-m1.')), JSON.stringify(writes));
  for (const [key, bytes] of snapshot) assert.ok(stored.get(key).equals(bytes), `${key} is unchanged`);
  for (const id of ['wide', 'narrow']) assert.deepEqual(item(after, id).variants, item(before, id).variants, `${id} keeps its variants, addresses and bytes`);
  // The receipts an earlier release wrote are still valid for it, and it publishes the same library without the copy.
  writes.length = 0;
  const older = publication(false);
  await prepareMedia(older, root);
  assert.deepEqual(writes, []);
  assert.deepEqual(item(older, 'wide').variants, item(before, 'wide').variants);
  assert.equal(item(older, 'wide').mid_variants, undefined);
}));

test('the threshold follows the prepared width: exactly 1024 px gets the copy, 1023 px and narrower do not', async () => {
  const images = await Promise.all([[1024, 'exact'], [1023, 'below'], [800, 'small'], [768, 'same'], [300, 'tiny']].map(async ([width, id]) =>
    [id, `${id}.png`, 'image/png', await flat(width, Math.round(width / 2), '#225588').png().toBuffer()]));
  await withMidFixture(async ({ publication, writes, root }) => {
    const pub = publication(); await prepareMedia(pub, root);
    assert.deepEqual(item(pub, 'exact').mid_variants.map(variant => variant.width), [768, 768]);
    // At exactly 1024 px the original is the 1024w candidate; the copy sits between 640w and it.
    assert.deepEqual([...new Set(item(pub, 'exact').variants.map(variant => variant.width))], [320, 640, 1024]);
    for (const id of ['below', 'small', 'same', 'tiny']) assert.equal(item(pub, id).mid_variants, undefined, id);
    assert.ok(writes.filter(key => key.includes('.mid-')).every(key => key.includes('/exact.png.mid-m1.')));
  }, { images });
});

test('the copy is rotated like the v3 variants, and the rule uses the width after rotation', async () => {
  // Orientation 6: stored 1600 x 900, shown 900 x 1600; and stored 900 x 1600, shown 1600 x 900.
  const images = [['tall', 'tall.jpg', 'image/jpeg', await flat(1600, 900).withMetadata({ orientation: 6 }).jpeg().toBuffer()],
    ['turned', 'turned.jpg', 'image/jpeg', await flat(900, 1600).withMetadata({ orientation: 6 }).jpeg().toBuffer()]];
  await withMidFixture(async ({ publication, stored, root }) => {
    const pub = publication(); await prepareMedia(pub, root);
    assert.equal(item(pub, 'tall').width, 900);
    assert.equal(item(pub, 'tall').mid_variants, undefined);
    const turned = item(pub, 'turned');
    assert.equal(turned.width, 1600);
    const target = midVariantTarget(pub.media_manifest, entryOf(pub, 'turned'));
    for (const variant of target.variants) {
      const metadata = await sharp(stored.get(variant.key)).metadata();
      assert.deepEqual([metadata.width, metadata.height], [768, 432], variant.key);
      assert.ok(!metadata.orientation || metadata.orientation === 1);
    }
    // Same shape as the prepared v3 variant next to it.
    const neighbour = turned.variants.find(variant => variant.width === 1024 && variant.format === 'webp');
    const bytes = stored.get(entryOf(pub, 'turned').public_key + neighbour.cdn_url.slice(entryOf(pub, 'turned').cdn_url.length)), shape = await sharp(bytes).metadata();
    assert.deepEqual([shape.width, shape.height], [1024, 576]);
  }, { images });
});

test('without the mark or without exact grants the image keeps its ordinary variants and the publication succeeds', async () => {
  for (const options of [{ grantMid: false }, { marked: false }]) await withMidFixture(async ({ publication, root, writes }) => {
    const pub = publication(); await prepareMedia(pub, root);
    assert.equal(item(pub, 'wide').mid_variants, undefined);
    assert.equal(item(pub, 'wide').variants.length, 10);
    assert.ok(!writes.some(key => key.includes('.mid-')));
  }, options);
});

test('a website that serves its own media publishes the mid variants beside the image', () => withMidFixture(async ({ publication, root }) => {
  const pub = publication();
  const files = await prepareMedia(pub, root);
  const wide = item(pub, 'wide');
  assert.equal(wide.mid_variants.length, 2);
  for (const variant of wide.mid_variants) {
    const local = new URL(variant.cdn_url).pathname;
    const file = files.find(candidate => candidate.path === local);
    assert.ok(file && !file.local_only, local);
    assert.equal(sha(await fs.readFile(file.source)), variant.sha256);
  }
  assert.ok(!files.some(file => file.path.includes('/narrow.jpg.mid-')));
}, { delivery: 'static' }));

test('a corrupted mid variant or receipt fails verification instead of being referenced', () => withMidFixture(async ({ publication, stored, root }) => {
  const first = publication(); await prepareMedia(first, root);
  const target = midVariantTarget(first.media_manifest, entryOf(first, 'wide'));
  const original = stored.get(target.variants[0].key);
  stored.set(target.variants[0].key, Buffer.from('tampered'));
  await assert.rejects(prepareMedia(publication(), root), /byte verification/);
  stored.set(target.variants[0].key, original);
  const receipt = JSON.parse(stored.get(target.receipt_key));
  stored.set(target.receipt_key, Buffer.from(JSON.stringify({ ...receipt, width: 2000 })));
  await assert.rejects(prepareMedia(publication(), root), /Invalid mid variant receipt/);
}));

test('batched preparation writes the mid variants and final materialization only reads them', () => withMidFixture(async ({ publication, writes, root }) => {
  const prepared = publication();
  await prepareMediaBatch(prepared, root);
  const target = midVariantTarget(prepared.media_manifest, entryOf(prepared, 'wide'));
  assert.ok(target.variants.every(variant => writes.includes(variant.key)) && writes.includes(target.receipt_key));
  writes.length = 0;
  const pub = publication(), manifest = pub.media_manifest, entry = entryOf(pub, 'wide');
  const result = await prepareMediaBatch(pub, root, 0, { materialize: true, captureMetadata: true });
  assert.deepEqual(writes, []);
  const wide = result.media.find(media => media.id === 'wide');
  assert.equal(wide.mid_variants.length, 2);
  // The prepared image receipt of the ordinary recipe is what it was: no 768 in it.
  assert.equal(result.media.find(media => media.id === 'narrow').mid_variants, undefined);
  // Recorded metadata is reused only with the exact mid variants.
  const key = preparedEntryKey(pub, manifest, entry);
  assert.ok(result.prepared_entries[key]);
  const reusable = Object.fromEntries(result.files.map(file => [file.path.slice(1), { sha256: file.sha256, size: file.size }]));
  assert.equal(preparedMediaReuse(pub, manifest, entry, reusable, result.prepared_entries).reusable, true);
  const missing = structuredClone(result.prepared_entries); delete missing[key].media[0].mid_variants;
  assert.equal(preparedMediaReuse(pub, manifest, entry, reusable, missing).reusable, false);
  const reused = await prepareMediaBatch(publication(), root, 0, { materialize: true, preparedEntries: result.prepared_entries, reusableFiles: reusable });
  assert.equal(reused.metadata_reused, 2);
  assert.deepEqual(reused.media.find(media => media.id === 'wide').mid_variants, wide.mid_variants);
}));

test('the prepared image receipt of the v3 recipe still lists exactly the ordinary variants', () => {
  const hash = 'a'.repeat(64);
  const variants = mediaVariantCandidates(2100).flatMap(({ width, slot }) => ['webp', 'avif'].map(format => ({ width, slot, format, sha256: 'b'.repeat(64), size_bytes: 10 })));
  const receipt = { format: 1, recipe: 'v3', source_sha256: hash, recipe_sha256: 'c'.repeat(64), width: 2100, height: 1400, source_width: 2100, source_height: 1400, pages: 1, animated: false,
    mime_type: 'image/jpeg', source_format: 'jpeg', variants };
  assert.equal(validPreparedImageReceipt(receipt, hash, 'v3', 'image/jpeg'), true);
  const extra = [...variants.slice(0, 4), { width: 768, slot: 'w768', format: 'webp', sha256: 'b'.repeat(64), size_bytes: 10 }, ...variants.slice(4)];
  assert.equal(validPreparedImageReceipt({ ...receipt, variants: extra }, hash, 'v3', 'image/jpeg'), false);
});
