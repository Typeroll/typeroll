import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { createHash } from 'node:crypto';
import { prepareMedia, prepareMediaBatch } from './fixtures/static-publication/media.mjs';
import { mediaReceiptKey } from './fixtures/static-publication/media-receipt.mjs';
import { MEDIA_RECIPE_VERSION, MEDIA_VARIANT_SLOTS, mediaVariantSuffix, shareCopyTarget } from './fixtures/static-publication/media-recipe.mjs';
import { writeShareImages } from './fixtures/static-publication/share-images.mjs';
import { createShareFallbackPlan } from './fixtures/static-publication/share-fallback.mjs';

// Share copies of images on a separate media host go through the ordinary
// media stage: exact R2 grants, immutable keys, receipts and reuse.
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const account = 'a'.repeat(32), prefix = 'media/abcdefghij', origin = `https://${account}.r2.cloudflarestorage.com`;
const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="200" height="40" viewBox="0 0 200 40"><rect width="200" height="40" fill="#c60075"/></svg>');

async function withShareFixture(run, { grantShare = true, rejectPut = () => false } = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'share-copies-'));
  const fetchBefore = globalThis.fetch, envBefore = process.env.TYPEROLL_BUILD_MEDIA_ACCESS;
  const photo = await sharp({ create: { width: 2400, height: 1600, channels: 3, background: '#3366aa' } }).png().toBuffer();
  const stored = new Map(), writes = [], objects = {}, prepared = {}, originals = {};
  const entries = [
    { id: 'logo', mime_type: 'image/svg+xml', bytes: svg, name: 'logo.svg' },
    { id: 'photo', mime_type: 'image/png', bytes: photo, name: 'photo.png' },
  ].map(({ id, mime_type, bytes, name }) => {
    const sourceKey = `private/${prefix}/originals/${name}`;
    stored.set(sourceKey, bytes); originals[sourceKey] = `${origin}/${sourceKey}`;
    return { id, mime_type, source_key: sourceKey, public_key: `${prefix}/${name}`, public_path: `/${name}`, cdn_url: `https://media.site.test/${name}`,
      sha256: sha(bytes), size_bytes: bytes.length, aliases: [{ url: `https://media.shared.test/${prefix}/${name}`, key: `${prefix}/${name}` }], share_source: true };
  });
  const manifest = { delivery: 'r2', account_id: account, original_bucket: 'private', public_bucket: 'public', site_prefix: prefix,
    website_host: 'www.site.test', media_host: 'media.site.test', share_background: '#102030', entries };
  const grant = key => ({ get: `${origin}/${key}`, put: `${origin}/${key}`, headers: {} });
  const grantEntry = entry => {
    objects[entry.public_key] = grant(entry.public_key);
    objects[mediaReceiptKey(manifest, entry)] = grant(mediaReceiptKey(manifest, entry));
    if (entry.mime_type === 'image/png') for (const slot of MEDIA_VARIANT_SLOTS) for (const format of ['webp', 'avif']) {
      const suffix = mediaVariantSuffix(slot, entry.sha256, format);
      objects[entry.public_key + suffix] = grant(entry.public_key + suffix);
      objects[entry.public_key + suffix + '.receipt.json'] = grant(entry.public_key + suffix + '.receipt.json');
      for (const tail of ['', '.receipt.json']) { const key = `private/${prefix}/prepared/${MEDIA_RECIPE_VERSION}/${entry.sha256}/${slot}.${format}${tail}`; prepared[key] = grant(key); }
    }
    const share = shareCopyTarget(manifest, entry);
    if (grantShare) { objects[share.key] = grant(share.key); objects[share.receipt_key] = grant(share.receipt_key); }
  };
  for (const entry of entries) grantEntry(entry);
  let grants;
  const refreshGrants = () => {
    grants = Buffer.from(JSON.stringify({ publication_id: 'frozen', expires_at: Date.now() + 60_000, account_id: account, original_bucket: 'private', public_bucket: 'public', originals, objects, prepared }));
    process.env.TYPEROLL_BUILD_MEDIA_ACCESS = JSON.stringify({ grant_url: `${origin}/grant`, sha256: sha(grants) });
  };
  refreshGrants();
  const replacePhoto = bytes => {
    const entry = entries[1], name = 'replacement-photo.png';
    Object.assign(entry, { source_key: `private/${prefix}/originals/${name}`, public_key: `${prefix}/${name}`, public_path: `/${name}`,
      cdn_url: `https://media.site.test/${name}`, sha256: sha(bytes), size_bytes: bytes.length,
      aliases: [{ url: `https://media.shared.test/${prefix}/${name}`, key: `${prefix}/${name}` }] });
    stored.set(entry.source_key, bytes); originals[entry.source_key] = `${origin}/${entry.source_key}`;
    grantEntry(entry); refreshGrants();
  };
  globalThis.fetch = async (address, options = {}) => {
    const key = new URL(address).pathname.slice(1);
    if (key === 'grant') return new Response(grants);
    if (options.method === 'PUT') {
      if (rejectPut(key)) return new Response(null, { status: 403 });
      if (stored.has(key)) return new Response(null, { status: 412 });
      stored.set(key, Buffer.from(options.body)); writes.push(key); return new Response(null);
    }
    return stored.has(key) ? new Response(stored.get(key)) : new Response(null, { status: 404 });
  };
  const publication = () => ({ publication_id: 'frozen', site_url: 'https://www.site.test', settings: { colors: { background: '#123' } }, contentTypes: [], pages: [],
    media: entries.map(entry => ({ id: entry.id, cdn_url: entry.cdn_url, mime_type: entry.mime_type, size_bytes: entry.size_bytes })), media_manifest: manifest });
  try { await run({ publication, manifest, entries, stored, writes, root, replacePhoto }); }
  finally {
    globalThis.fetch = fetchBefore;
    if (envBefore === undefined) delete process.env.TYPEROLL_BUILD_MEDIA_ACCESS; else process.env.TYPEROLL_BUILD_MEDIA_ACCESS = envBefore;
    await fs.rm(root, { recursive: true, force: true });
  }
}

const withFallbackPlan = publication => {
  const plan = createShareFallbackPlan(publication.media_manifest, '');
  assert.ok(plan);
  publication.media_manifest = { ...publication.media_manifest, share_fallback: plan };
  return publication;
};

test('a proven remote-share plan reuses unchanged image metadata without downloading fallback bytes', () => withShareFixture(async ({ publication, root }) => {
  await prepareMediaBatch(publication(), root);
  const first = await prepareMediaBatch(withFallbackPlan(publication()), root, 0, { materialize: true, captureMetadata: true });
  assert.equal(first.files.length, 0, 'cold bytes are verified without retaining unused local fallback files');
  assert.equal(Object.keys(first.prepared_entries).length, 2);
  assert.ok(first.media.every(item => item.share_copy));
  const fetchBefore = globalThis.fetch;
  globalThis.fetch = () => { throw Error('unchanged remote metadata needs no object reads'); };
  try {
    const next = withFallbackPlan(publication());
    next.pages = [{ id: 'home', title: 'Only this body changed' }];
    const prepared = await prepareMediaBatch(next, root, 0, { materialize: true, captureMetadata: true, preparedEntries: first.prepared_entries });
    assert.equal(prepared.metadata_reused, 2);
    assert.deepEqual(prepared.files, []);
    next.media = prepared.media;
    const dist = path.join(root, 'planned-dist'); await fs.mkdir(dist);
    for (const [index, item] of next.media.entries()) await fs.writeFile(path.join(dist, `${index}.html`),
      `<meta property="og:image" content="${item.cdn_url}"><meta name="twitter:image" content="${item.cdn_url}">`);
    await writeShareImages(dist, next, () => assert.fail('remote copies need no original bytes'),
      () => assert.fail('remote copies need no variant bytes'), () => assert.fail('proven capacity needs no local fallback'));
    for (const [index, item] of next.media.entries()) assert.ok((await fs.readFile(path.join(dist, `${index}.html`), 'utf8')).includes(item.share_copy.url));
    assert.equal((await fs.readFile(path.join(dist, '_redirects'), 'utf8')).trim().split('\n').length, 2);
  } finally { globalThis.fetch = fetchBefore; }
}));

test('changing one share-image address verifies that image while reusing the other image', () => withShareFixture(async ({ publication, root }) => {
  await prepareMediaBatch(publication(), root);
  const first = await prepareMediaBatch(withFallbackPlan(publication()), root, 0, { materialize: true, captureMetadata: true });
  const next = publication(); next.media_manifest = structuredClone(next.media_manifest);
  next.media_manifest.entries[1].cdn_url = 'https://media.site.test/new-photo.png';
  next.media[1].cdn_url = next.media_manifest.entries[1].cdn_url;
  withFallbackPlan(next);
  const fetchBefore = globalThis.fetch, reads = [];
  globalThis.fetch = (url, options) => { reads.push(new URL(url).pathname.slice(1)); return fetchBefore(url, options); };
  try {
    const result = await prepareMediaBatch(next, root, 0, { materialize: true, captureMetadata: true, preparedEntries: first.prepared_entries });
    assert.equal(result.metadata_reused, 1);
    assert.equal(result.files.length, 0);
    assert.ok(reads.some(key => key.includes('photo.png.share-')));
    assert.ok(!reads.some(key => key.includes('logo.svg')), 'the unchanged image performs no receipt or body reads');
    assert.ok(result.media.find(item => item.id === 'photo').share_copy.url.startsWith('https://media.site.test/new-photo.png.share-'));
  } finally { globalThis.fetch = fetchBefore; }
}));

test('replacing one image prepares its new bytes and reuses the unchanged share image', () => withShareFixture(async ({ publication, root, replacePhoto }) => {
  await prepareMediaBatch(publication(), root);
  const first = await prepareMediaBatch(withFallbackPlan(publication()), root, 0, { materialize: true, captureMetadata: true });
  replacePhoto(await sharp({ create: { width: 2400, height: 1600, channels: 3, background: '#bb7711' } }).png().toBuffer());
  await prepareMediaBatch(publication(), root);
  const fetchBefore = globalThis.fetch, reads = [];
  globalThis.fetch = (url, options) => { reads.push(new URL(url).pathname.slice(1)); return fetchBefore(url, options); };
  try {
    const result = await prepareMediaBatch(withFallbackPlan(publication()), root, 0, { materialize: true, preparedEntries: first.prepared_entries });
    assert.equal(result.metadata_reused, 1);
    assert.deepEqual(result.files, []);
    assert.ok(reads.some(key => key.includes('replacement-photo.png.share-')));
    assert.ok(!reads.some(key => key.includes('logo.svg')));
    assert.notEqual(result.media.find(item => item.id === 'photo').share_copy.sha256, first.media.find(item => item.id === 'photo').share_copy.sha256);
  } finally { globalThis.fetch = fetchBefore; }
}));

test('a proven plan still rejects missing or corrupted copies without trusted prior metadata', () => withShareFixture(async ({ publication, manifest, entries, stored, root }) => {
  await prepareMediaBatch(publication(), root);
  const target = shareCopyTarget(manifest, entries[1]), original = stored.get(target.key);
  stored.delete(target.key);
  await assert.rejects(prepareMediaBatch(withFallbackPlan(publication()), root, 0, { materialize: true }), /byte verification/);
  stored.set(target.key, Buffer.from('tampered'));
  await assert.rejects(prepareMediaBatch(withFallbackPlan(publication()), root, 0, { materialize: true }), /byte verification/);
  stored.set(target.key, original);
}));

test('offline rendering refuses a share plan when the actual redirect file exceeds its proven bound', () => withShareFixture(async ({ publication, root }) => {
  await prepareMediaBatch(publication(), root);
  const next = withFallbackPlan(publication());
  const prepared = await prepareMediaBatch(next, root, 0, { materialize: true }); next.media = prepared.media;
  const dist = path.join(root, 'changed-dist'); await fs.mkdir(dist);
  await fs.writeFile(path.join(dist, '_redirects'), '/unexpected /target 301\n');
  await assert.rejects(writeShareImages(dist, next, () => null), /share_fallback_plan_changed/);
}));

test('cached share metadata with another target falls back to fresh verification', () => withShareFixture(async ({ publication, root }) => {
  await prepareMediaBatch(publication(), root);
  const first = await prepareMediaBatch(withFallbackPlan(publication()), root, 0, { materialize: true, captureMetadata: true });
  const cached = structuredClone(first.prepared_entries);
  const photo = Object.values(cached).find(entry => entry.media[0].id === 'photo');
  photo.media[0].share_copy.url = 'https://other.example.test/forged.jpg';
  const result = await prepareMediaBatch(withFallbackPlan(publication()), root, 0, { materialize: true, preparedEntries: cached });
  assert.equal(result.metadata_reused, 1);
  assert.ok(result.media.find(item => item.id === 'photo').share_copy.url.startsWith('https://media.site.test/'));
}));

test('an older engine materialization call uses the frozen plan without requesting the metadata cache', () => withShareFixture(async ({ publication, root }) => {
  await prepareMediaBatch(publication(), root);
  const pub = withFallbackPlan(publication());
  const result = await prepareMediaBatch(pub, root, 0, { materialize: true });
  assert.deepEqual(result.prepared_entries, {});
  assert.deepEqual(result.files, []);
  pub.media = result.media;
  const dist = path.join(root, 'older-engine-dist'); await fs.mkdir(dist);
  await fs.writeFile(path.join(dist, 'index.html'), `<meta property="og:image" content="${pub.media[1].cdn_url}">`);
  await writeShareImages(dist, pub, () => assert.fail('a verified remote copy supplies the page'),
    () => assert.fail('no original variant is needed'), () => assert.fail('no local fallback is needed'));
  assert.ok((await fs.readFile(path.join(dist, 'index.html'), 'utf8')).includes(pub.media[1].share_copy.url));
}));

test('a later full redirect budget materializes fallback bytes instead of trusting an empty-file cache', () => withShareFixture(async ({ publication, root }) => {
  await prepareMediaBatch(publication(), root);
  const first = await prepareMediaBatch(withFallbackPlan(publication()), root, 0, { materialize: true, captureMetadata: true });
  const pub = withFallbackPlan(publication()); pub.media_manifest.share_fallback.static_redirects = 2000;
  const result = await prepareMediaBatch(pub, root, 0, { materialize: true, preparedEntries: first.prepared_entries });
  assert.equal(result.metadata_reused, 0);
  assert.equal(result.files.length, 2);
  assert.ok(result.files.every(file => file.local_only && file.source));
  pub.media = result.media;
  const dist = path.join(root, 'exhausted-cached-dist'); await fs.mkdir(dist);
  const redirects = Array.from({ length: 2000 }, (_, i) => `/old${i} /target 301`).join('\n');
  await fs.writeFile(path.join(dist, '_redirects'), redirects);
  for (const [index, item] of pub.media.entries()) await fs.writeFile(path.join(dist, `${index}.html`), `<meta property="og:image" content="${item.cdn_url}">`);
  await writeShareImages(dist, pub, () => null, () => null, async copy => {
    const file = result.files.find(file => file.share_copy_sha256 === copy.sha256);
    return file ? fs.readFile(file.source) : null;
  });
  assert.equal(await fs.readFile(path.join(dist, '_redirects'), 'utf8'), redirects);
  for (const [index, item] of pub.media.entries()) {
    const copy = `/_assets/share/share-${item.share_copy.sha256.slice(0, 20)}.${index ? 'jpg' : 'png'}`;
    assert.ok((await fs.readFile(path.join(dist, `${index}.html`), 'utf8')).includes(copy));
    assert.equal(sha(await fs.readFile(path.join(dist, copy))), item.share_copy.sha256);
  }
}));

test('the media stage stores share copies on the media host with receipts, and reuses them unchanged', () => withShareFixture(async ({ publication, manifest, entries, stored, writes, root }) => {
  const first = publication();
  const files = await prepareMedia(first, root);
  const [logo, photo] = entries.map(entry => shareCopyTarget(manifest, entry));
  assert.equal(logo.url, `https://media.site.test/logo.svg.share-s1.card.${entries[0].sha256.slice(0, 16)}.102030.png`);
  assert.match(photo.url, /^https:\/\/media\.site\.test\/photo\.png\.share-s1\.photo\.[a-f0-9]{16}\.jpg$/);
  const card = stored.get(logo.key), jpeg = stored.get(photo.key);
  assert.deepEqual([(await sharp(card).metadata()).width, (await sharp(card).metadata()).height], [1200, 630]);
  assert.equal((await sharp(jpeg).metadata()).format, 'jpeg');
  assert.equal((await sharp(jpeg).metadata()).width, 1200);
  assert.ok(jpeg.length < 300_000);
  assert.deepEqual(JSON.parse(stored.get(logo.receipt_key)), { format: 1, recipe: 's1', kind: 'card', source_sha256: entries[0].sha256, mime_type: 'image/png', sha256: sha(card), size_bytes: card.length, width: 1200, height: 630 });
  assert.deepEqual(first.media.find(item => item.id === 'logo').share_copy, { kind: 'card', url: logo.url, mime_type: 'image/png', width: 1200, height: 630, sha256: sha(card), size_bytes: card.length });
  assert.equal(first.media.find(item => item.id === 'photo').share_copy.mime_type, 'image/jpeg');
  // Nothing about the copy is published on the website.
  assert.ok(!files.some(file => !file.local_only && /share/.test(file.path)));
  // An unchanged image reuses its copy: no write, same reference.
  writes.length = 0;
  const second = publication();
  await prepareMedia(second, root);
  assert.deepEqual(writes.filter(key => key.includes('.share-')), []);
  assert.deepEqual(second.media.find(item => item.id === 'logo').share_copy, first.media.find(item => item.id === 'logo').share_copy);
}));

test('a batched build stores copies while preparing and reads them back while materializing', () => withShareFixture(async ({ publication, manifest, entries, stored, root }) => {
  const preparing = publication();
  let cursor = 0;
  while (cursor < entries.length) cursor = (await prepareMediaBatch(preparing, root, cursor, { maxEntries: 1 })).cursor;
  assert.ok(stored.has(shareCopyTarget(manifest, entries[0]).key));
  const materializing = publication();
  const result = await prepareMediaBatch(materializing, root, 0, { materialize: true });
  assert.equal(result.media.find(item => item.id === 'logo').share_copy.url, shareCopyTarget(manifest, entries[0]).url);
}));

test('warm share copies verify their own bytes without downloading unused source images or variants', t => withShareFixture(async ({ publication, manifest, entries, root }) => {
  await prepareMediaBatch(publication(), root);
  await fs.rm(path.join(root, '.publication-media'), { recursive: true, force: true });
  const logs = []; t.mock.method(console, 'log', line => logs.push(line));
  const fetchBefore = globalThis.fetch, reads = [];
  globalThis.fetch = (url, options) => { assert.notEqual(options?.method, 'PUT'); reads.push(new URL(url).pathname.slice(1)); return fetchBefore(url, options); };
  const result = await prepareMediaBatch(publication(), root, 0, { materialize: true });
  const expected = ['grant', ...entries.flatMap(entry => {
    const target = shareCopyTarget(manifest, entry);
    return [mediaReceiptKey(manifest, entry), target.receipt_key, target.key];
  })];
  assert.deepEqual(reads.sort(), expected.sort(), 'only completion/share receipts and the final share bytes are read');
  const metric = JSON.parse(logs.find(line => line.startsWith('TYPEROLL_MEDIA_IO ')).slice('TYPEROLL_MEDIA_IO '.length));
  assert.equal(metric.share_sources_avoided, 2);
  for (const role of ['completion_receipt', 'share_receipt', 'share_copy']) {
    assert.equal(metric.roles[role].reads, 2);
    assert.ok(metric.roles[role].bytes > 0);
    assert.ok(Number.isSafeInteger(metric.roles[role].ms) && metric.roles[role].ms >= 0);
  }
  assert.ok(logs.every(line => !line.includes('https:') && !line.includes('logo') && !line.includes('photo')));
  assert.equal(result.files.length, 2);
  for (const file of result.files) {
    assert.equal(file.local_only, true);
    assert.equal(sha(await fs.readFile(file.source)), file.share_copy_sha256);
  }
}));

test('warm materialization refuses a missing or corrupted stored share copy', () => withShareFixture(async ({ publication, manifest, entries, stored, root }) => {
  await prepareMediaBatch(publication(), root);
  const target = shareCopyTarget(manifest, entries[1]), original = stored.get(target.key);
  stored.delete(target.key);
  await assert.rejects(prepareMediaBatch(publication(), root, 0, { materialize: true }), /byte verification/);
  stored.set(target.key, Buffer.from('tampered'));
  await assert.rejects(prepareMediaBatch(publication(), root, 0, { materialize: true }), /byte verification/);
  stored.set(target.key, original);
}));

test('the offline website fallback reuses verified stored share bytes when redirect capacity is exhausted', () => withShareFixture(async ({ publication, root }) => {
  await prepareMediaBatch(publication(), root);
  const pub = publication();
  const prepared = await prepareMediaBatch(pub, root, 0, { materialize: true });
  pub.media = prepared.media;
  const dist = path.join(root, 'dist'); await fs.mkdir(dist);
  const full = Array.from({ length: 2000 }, (_, index) => `/r${index} /t 301`).join('\n');
  await fs.writeFile(path.join(dist, '_redirects'), full);
  for (const [index, item] of pub.media.entries()) {
    const name = index ? 'photo.html' : 'index.html';
    await fs.writeFile(path.join(dist, name), `<html><head><meta property="og:image" content="${item.cdn_url}"><meta name="twitter:image" content="${item.cdn_url}"></head></html>`);
  }
  const result = await writeShareImages(dist, pub,
    async () => { throw Error('The original must not be downloaded or rendered again'); },
    async () => { throw Error('The WebP must not be downloaded or rendered again'); },
    async copy => fs.readFile(prepared.files.find(file => file.share_copy_sha256 === copy.sha256).source));
  assert.deepEqual(result, { pages: 2, images: 2 });
  for (const [index, item] of pub.media.entries()) {
    const extension = index ? 'jpg' : 'png', relative = `/_assets/share/share-${item.share_copy.sha256.slice(0, 20)}.${extension}`;
    assert.equal(sha(await fs.readFile(path.join(dist, relative))), item.share_copy.sha256);
    assert.ok((await fs.readFile(path.join(dist, index ? 'photo.html' : 'index.html'), 'utf8')).includes(new URL(relative, pub.site_url).href));
  }
  assert.equal(await fs.readFile(path.join(dist, '_redirects'), 'utf8'), full);
}));

test('a copy stored before an interrupted receipt is described, never rendered again', () => withShareFixture(async ({ publication, manifest, entries, stored, root }) => {
  const target = shareCopyTarget(manifest, entries[0]);
  const earlier = await sharp({ create: { width: 1200, height: 630, channels: 3, background: '#000000' } }).png().toBuffer();
  stored.set(target.key, earlier);
  const pub = publication();
  await prepareMedia(pub, root);
  assert.equal(JSON.parse(stored.get(target.receipt_key)).sha256, sha(earlier));
  assert.equal(pub.media.find(item => item.id === 'logo').share_copy.sha256, sha(earlier));
}));

test('a failed copy upload stops the build so the previous publication stays live', () => withShareFixture(async ({ publication, root }) => {
  await assert.rejects(prepareMedia(publication(), root), /Media storage rejected access/);
}, { rejectPut: key => key.includes('.share-') }));

test('without exact grants for a copy the page keeps its website copy', () => withShareFixture(async ({ publication, root }) => {
  const pub = publication();
  await prepareMedia(pub, root);
  assert.ok(pub.media.every(item => !item.share_copy));
}, { grantShare: false }));

test('pages reference the media-host copy with consistent tags; the earlier website address redirects to it', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'share-render-'));
  try {
    const copy = { kind: 'card', url: 'https://media.site.test/logo.svg.share-s1.card.0123456789abcdef.102030.png', mime_type: 'image/png', width: 1200, height: 630, sha256: 'e'.repeat(64), size_bytes: 1000 };
    const photo = { kind: 'photo', url: 'https://media.site.test/photo.png.share-s1.photo.0123456789abcdef.jpg', mime_type: 'image/jpeg', width: 1200, height: 800, sha256: 'f'.repeat(64), size_bytes: 2000 };
    const entries = [{ id: 'logo', mime_type: 'image/svg+xml', cdn_url: 'https://media.site.test/logo.svg', public_path: '/logo.svg', aliases: [], share_source: true },
      { id: 'photo', mime_type: 'image/png', cdn_url: 'https://media.site.test/photo.png', public_path: '/photo.png', aliases: [], share_source: true }];
    const pub = { site_url: 'https://www.site.test', settings: {}, contentTypes: [], pages: [], media_manifest: { delivery: 'r2', media_host: 'media.site.test', website_host: 'www.site.test', entries },
      media: [{ id: 'logo', cdn_url: entries[0].cdn_url, mime_type: 'image/svg+xml', share_copy: copy },
        { id: 'photo', cdn_url: entries[1].cdn_url, mime_type: 'image/png', size_bytes: 4_000_000, width: 2400, share_copy: photo, variants: [] }] };
    const page = image => `<html><head><meta property="og:image" content="${image}"><meta property="og:image:type" content="image/svg+xml"><meta name="twitter:image" content="${image}"></head></html>`;
    await fs.writeFile(path.join(dir, 'index.html'), page(entries[0].cdn_url));
    await fs.mkdir(path.join(dir, 'p'));
    await fs.writeFile(path.join(dir, 'p/index.html'), page(entries[1].cdn_url));
    await fs.writeFile(path.join(dir, '_redirects'), '/old /new 301');
    const result = await writeShareImages(dir, pub, async () => { throw new Error('no local render'); }, async () => { throw new Error('no local render'); });
    assert.deepEqual(result, { pages: 2, images: 2 });
    const html = await fs.readFile(path.join(dir, 'index.html'), 'utf8');
    assert.ok(html.includes(`<meta property="og:image" content="${copy.url}"><meta property="og:image:type" content="image/png"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630">`));
    assert.ok(html.includes(`<meta name="twitter:image" content="${copy.url}">`));
    const other = await fs.readFile(path.join(dir, 'p/index.html'), 'utf8');
    assert.match(other, /og:image:type" content="image\/jpeg"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="800"/);
    await assert.rejects(fs.access(path.join(dir, '_assets')));
    assert.equal(await fs.readFile(path.join(dir, '_redirects'), 'utf8'),
      `/old /new 301\n/_assets/share/share-${'e'.repeat(20)}.png ${copy.url} 301\n/_assets/share/share-${'f'.repeat(20)}.jpg ${photo.url} 301\n`);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('with the redirect budget spent, a page keeps the website copy so earlier addresses still answer', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'share-budget-'));
  try {
    const entries = [{ id: 'logo', mime_type: 'image/svg+xml', cdn_url: 'https://media.site.test/logo.svg', public_path: '/logo.svg', aliases: [], share_source: true }];
    const pub = { site_url: 'https://www.site.test', settings: {}, contentTypes: [], pages: [], media_manifest: { delivery: 'r2', media_host: 'media.site.test', website_host: 'www.site.test', entries },
      media: [{ id: 'logo', cdn_url: entries[0].cdn_url, mime_type: 'image/svg+xml', share_copy: { kind: 'card', url: 'https://media.site.test/x.png', mime_type: 'image/png', width: 1200, height: 630, sha256: 'e'.repeat(64), size_bytes: 1 } }] };
    await fs.writeFile(path.join(dir, 'index.html'), `<html><head><meta property="og:image" content="${entries[0].cdn_url}"><meta name="twitter:image" content="${entries[0].cdn_url}"></head></html>`);
    const full = Array.from({ length: 2000 }, (_, index) => `/r${index} /t 301`).join('\n');
    await fs.writeFile(path.join(dir, '_redirects'), full);
    await writeShareImages(dir, pub, async () => svg);
    assert.match(await fs.readFile(path.join(dir, 'index.html'), 'utf8'), /og:image" content="https:\/\/www\.site\.test\/_assets\/share\/share-[a-f0-9]{20}\.png"/);
    assert.equal(await fs.readFile(path.join(dir, '_redirects'), 'utf8'), full);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('without a separate media host the existing website delivery is kept', () => {
  const entry = { id: 'logo', mime_type: 'image/svg+xml', cdn_url: 'https://www.site.test/media/logo.svg', public_key: `${prefix}/media/logo.svg`, sha256: 'a'.repeat(64), share_source: true };
  assert.equal(shareCopyTarget({ delivery: 'static', media_host: 'www.site.test', website_host: 'www.site.test' }, entry), null);
  assert.ok(shareCopyTarget({ delivery: 'r2', media_host: 'media.shared.test', website_host: 'www.site.test' }, entry));
  assert.equal(shareCopyTarget({ delivery: 'r2', media_host: 'media.shared.test', website_host: 'www.site.test' }, { ...entry, share_source: undefined }), null);
});
