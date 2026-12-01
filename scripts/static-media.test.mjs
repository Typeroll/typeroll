import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { prepareMedia, prepareMediaBatch, mediaTransferGroupSize, boundedAll, VARIANT_CONCURRENCY } from './fixtures/static-publication/media.mjs';
import { mediaReceiptKey } from './fixtures/static-publication/media-receipt.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
import { withMediaFixture } from './lib/test-media-storage.mjs';

test('unchanged publication reads one completion receipt and downloads each required artifact only once', async t => withMediaFixture(async ({ publication, root, entries: [entry] }) => {
  await prepareMediaBatch(publication, root);
  const fetchBefore = globalThis.fetch, reads = [];
  globalThis.fetch = (url, options) => { assert.notEqual(options?.method, 'PUT'); reads.push(new URL(url).pathname.slice(1)); return fetchBefore(url, options); };
  t.mock.method(sharp.prototype, 'metadata', () => { throw Error('unchanged images need no inspection'); });
  t.mock.method(sharp.prototype, 'toBuffer', () => { throw Error('unchanged images need no encoding'); });
  await prepareMediaBatch(publication, root);
  assert.deepEqual(reads, ['grant', mediaReceiptKey(publication.media_manifest, entry)]);
  reads.length = 0;
  const result = await prepareMediaBatch(publication, root, 0, { materialize: true });
  assert.equal(result.files.length, 5);
  assert.deepEqual(result.prepared_entries, {}, 'older engines do not request the optional metadata index');
  assert.equal(reads.length, 7, 'one grant, one completion receipt, original and four variants');
  assert.equal(reads.filter(key => key === entry.source_key).length, 1);
  assert.equal(reads.some(key => key.includes('/prepared/') || key.startsWith(entry.aliases[0].key) || key.endsWith('.receipt.json')), false);
  reads.length = 0;
  await prepareMediaBatch(publication, root, 0, { materialize: true });
  assert.equal(reads.length, 2, 'overlapping retained manifests reuse local verified files');
}, 1, true));

test('completion receipts bind source, storage and destinations but ignore editorial changes', async () => withMediaFixture(async ({ publication, entries: [entry] }) => {
  const manifest = publication.media_manifest, key = mediaReceiptKey(manifest, entry);
  assert.equal(mediaReceiptKey(manifest, { ...entry, title: 'A new title', alt: 'New alt text' }), key);
  for (const changed of [{ ...entry, sha256: 'f'.repeat(64) }, { ...entry, public_path: '/new.png' }, { ...entry, aliases: [] }]) assert.notEqual(mediaReceiptKey(manifest, changed), key);
  assert.notEqual(mediaReceiptKey({ ...manifest, public_bucket: 'other' }, entry), key);
}));

test('interrupted preparation never publishes a completion receipt; cached artifacts still verify on use', async () => withMediaFixture(async ({ publication, root, stored, entries: [entry] }) => {
  const fetchBefore = globalThis.fetch, key = mediaReceiptKey(publication.media_manifest, entry);
  globalThis.fetch = (url, options) => String(url).endsWith('.avif') && options?.method === 'PUT' ? Promise.reject(Error('interrupted')) : fetchBefore(url, options);
  await assert.rejects(() => prepareMediaBatch(publication, root), /media_transfer_interrupted/);
  assert.equal(stored.has(key), false);
  globalThis.fetch = fetchBefore;
  await prepareMediaBatch(publication, root);
  assert.ok(stored.has(key));
  const variant = entry.public_key + `.v2.w320.${entry.sha256.slice(0, 16)}.webp`;
  stored.set(variant, Buffer.from('corrupt'));
  await assert.rejects(() => prepareMediaBatch(publication, root, 0, { materialize: true }), /byte verification/);
  stored.delete(variant);
  await assert.rejects(() => prepareMediaBatch(publication, root, 0, { materialize: true }), /byte verification/);
}, 1, true));

test('completion receipts cannot change artifact scope or silently omit variants', async () => withMediaFixture(async ({ publication, root, stored, entries: [entry] }) => {
  await prepareMediaBatch(publication, root);
  const key = mediaReceiptKey(publication.media_manifest, entry), receipt = JSON.parse(stored.get(key));
  for (const invalid of [{ ...receipt, key: 'other' }, { ...receipt, recipe_sha256: 'other' }, { ...receipt, variants: [] }, { ...receipt, variants: [{ ...receipt.variants[0], format: '../escape' }, receipt.variants[1]] }]) {
    stored.set(key, Buffer.from(JSON.stringify(invalid)));
    await assert.rejects(() => prepareMediaBatch(publication, root), /completion receipt/);
  }
}, 1, true));

test('media published by an earlier image encoder release is reused, not rejected or re-encoded', async t => withMediaFixture(async ({ publication, root, stored, entries: [entry] }) => {
  await prepareMediaBatch(publication, root);
  const completionKey = mediaReceiptKey(publication.media_manifest, entry), earlier = 'e'.repeat(64);
  // Every receipt as a previous sharp release wrote it (Core 0.2.71 used sharp 0.35.4).
  const rewrite = () => { for (const [key, bytes] of stored) if (key === completionKey || key.endsWith('.receipt.json')) stored.set(key, Buffer.from(JSON.stringify({ ...JSON.parse(bytes), recipe_sha256: earlier }))); };
  rewrite();
  t.mock.method(sharp.prototype, 'toBuffer', () => { throw Error('published variants need no encoding'); });
  await prepareMediaBatch(publication, root);
  assert.equal((await prepareMediaBatch(publication, root, 0, { materialize: true })).files.length, 5);
  // Without a completion receipt every variant receipt is checked one by one.
  stored.delete(completionKey);
  await prepareMediaBatch(publication, root);
  assert.equal(JSON.parse(stored.get(entry.public_key + `.v2.w320.${entry.sha256.slice(0, 16)}.webp.receipt.json`)).recipe_sha256, earlier, 'the receipt describing published bytes is kept');
  assert.equal((await prepareMediaBatch(publication, root, 0, { materialize: true })).files.length, 5);
}, 1, true));

test('copies verified static media, preserves aliases and rejects changed immutable bytes', async () => withMediaFixture(async ({ publication, root, stored, entries: [entry] }) => {
  const files = await prepareMedia(publication, root);
  assert.equal(files.length, 5);
  assert.equal(sha(await fs.readFile(path.join(root, '.publication-media/image-0.png'))), entry.sha256);
  assert.equal(publication.media[0].variants.length, 4);
  assert.equal(sha(stored.get(entry.aliases[0].key)), entry.sha256);
  assert.equal(files.some(file => /private|shared|receipt/.test(file.path)), false);
  publication.retained_media_manifests = [publication.media_manifest];
  assert.equal((await prepareMedia(publication, root)).length, 10);
  stored.set(entry.public_key, Buffer.from('different immutable contents'));
  await assert.rejects(() => prepareMedia(publication, root), /different bytes/);
}));

test('resumes a process interruption without encoding finished variants again and verifies their bytes', async t => withMediaFixture(async ({ publication, root, stored, entries: [entry] }) => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    if (String(url).endsWith('.avif') && options?.method === 'PUT') throw new Error('simulated network interruption');
    return originalFetch(url, options);
  };
  await assert.rejects(() => prepareMediaBatch(publication, root), /media_transfer_interrupted/);
  globalThis.fetch = originalFetch;
  // The next process has a fresh filesystem and no local state.
  await fs.rm(path.join(root, '.publication-media'), { recursive: true, force: true });
  const encode = sharp.prototype.toBuffer; let encoded = 0;
  t.mock.method(sharp.prototype, 'toBuffer', function (...args) { encoded++; return encode.apply(this, args); });
  assert.deepEqual(await prepareMediaBatch(publication, root), { cursor: 1, total: 1 });
  // Variants of one image run concurrently, so both WebP variants finished
  // before the AVIF writes failed; only the two AVIF variants need encoding.
  assert.equal(encoded, 2, 'only the unfinished AVIF variants need encoding');
  encoded = 0;
  await prepareMedia(publication, root);
  assert.equal(encoded, 0, 'the final static build reuses verified encodings');
  const variantKey = entry.public_key + `.v2.w320.${entry.sha256.slice(0, 16)}.webp`;
  stored.set(variantKey, Buffer.from('tampered variant'));
  await assert.rejects(() => prepareMedia(publication, root), /byte verification/);
}));

test('prepares 1001 files in bounded batches, resumes the exact cursor and packages every static file', async () => withMediaFixture(async ({ publication, root, writes }) => {
  let cursor = 0, batches = 0;
  while (cursor < 1001) {
    const progress = await prepareMediaBatch(publication, root, cursor);
    assert.equal(progress.total, 1001);
    assert.ok(progress.cursor > cursor && progress.cursor <= cursor + 100);
    cursor = progress.cursor; batches++;
    assert.equal(await fs.stat(path.join(root, '.publication-media')).then(() => true, () => false), false);
  }
  assert.equal(batches, 11);
  assert.equal((await prepareMedia(publication, root)).length, 1001);
  assert.ok([...writes.values()].every(count => count === 1));
  assert.equal(writes.size, 2002, 'one original and one shared alias per file');
  await assert.rejects(() => prepareMediaBatch(publication, root, 1002), /cursor/);
}, 1001));

test('a time budget yields after a completed file and retains old-version manifests in cursor order', async () => withMediaFixture(async ({ publication, root }) => {
  publication.retained_media_manifests = [publication.media_manifest];
  let now = 0;
  const progress = await prepareMediaBatch(publication, root, 0, { budgetMs: 1, clock: () => now++ });
  assert.deepEqual(progress, { cursor: 1, total: 2 });
  assert.deepEqual(await prepareMediaBatch(publication, root, 1), { cursor: 2, total: 2 });
  assert.equal((await prepareMedia(publication, root)).length, 10);
}));

test('retries an interrupted response body and does not retry denied access', async () => withMediaFixture(async ({ publication, root, entries: [entry] }) => {
  const originalFetch = globalThis.fetch; let reads = 0;
  globalThis.fetch = async (url, options) => {
    if (String(url).endsWith(entry.source_key) && ++reads === 1) return new Response(new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array([1, 2])); controller.error(new Error('connection closed')); } }));
    return originalFetch(url, options);
  };
  await prepareMedia(publication, root);
  assert.equal(reads, 2);
  reads = 0;
  globalThis.fetch = async (url, options) => {
    if (String(url).endsWith(entry.source_key)) { reads++; return new Response(null, { status: 403 }); }
    return originalFetch(url, options);
  };
  await assert.rejects(() => prepareMedia(publication, root), /publication access/);
  assert.equal(reads, 1);
}));

test('overlaps preparation and cached materialization with at most sixteen small files and one grant download', async () => withMediaFixture(async ({ publication, root }) => {
  const originalFetch = globalThis.fetch; let active = 0, peak = 0, grants = 0;
  globalThis.fetch = async (url, options) => {
    if (new URL(url).pathname === '/grant') grants++;
    if (new URL(url).pathname.startsWith('/private/')) {
      active++; peak = Math.max(peak, active);
      await new Promise(resolve => setTimeout(resolve, 2));
      active--;
    }
    return originalFetch(url, options);
  };
  await prepareMediaBatch(publication, root);
  assert.ok(peak > 8 && peak <= 16);
  assert.equal(grants, 1);
  peak = 0;
  assert.equal((await prepareMedia(publication, root)).length, 32);
  assert.ok(peak > 8 && peak <= 16);
  assert.equal(active, 0);
}, 32));

test('drains an interrupted parallel group and safely reuses its completed copies on retry', async () => withMediaFixture(async ({ publication, root, entries, stored, writes }) => {
  const originalFetch = globalThis.fetch; let active = 0;
  globalThis.fetch = async (url, options) => {
    if (String(url).endsWith(entries[2].source_key)) return new Response(null, { status: 403 });
    if (new URL(url).pathname.startsWith('/private/')) {
      active++;
      await new Promise(resolve => setTimeout(resolve, 20));
      active--;
    }
    return originalFetch(url, options);
  };
  await assert.rejects(() => prepareMediaBatch(publication, root), /publication access/);
  assert.equal(active, 0, 'a failed batch must not leave sibling transfers running');
  assert.ok(stored.has(entries[4].aliases[0].key), 'the rest of the admitted group finished and verified its copies');
  assert.equal(stored.has(entries[17].public_key), false, 'a failure must not admit another group');
  globalThis.fetch = originalFetch;
  assert.deepEqual(await prepareMediaBatch(publication, root), { cursor: 24, total: 24 });
  assert.ok([...writes.values()].every(count => count === 1), 'a fresh process reuses verified partial work');
}, 24));

test('releases missing and denied response bodies instead of exhausting storage connections', async () => withMediaFixture(async ({ publication, root, entries }) => {
  const originalFetch = globalThis.fetch; let open = 0, closed = 0;
  const errorResponse = status => {
    open++;
    return new Response(new ReadableStream({ cancel() { open--; closed++; } }), { status });
  };
  globalThis.fetch = async (url, options) => {
    if (open >= 5) throw Error('simulated exhausted storage connection pool');
    const response = await originalFetch(url, options);
    return response.status === 404 ? errorResponse(404) : response;
  };
  await prepareMediaBatch(publication, root);
  assert.equal(open, 0);
  assert.equal(closed, 16);
  globalThis.fetch = async (url, options) => String(url).endsWith(entries[0].source_key) ? errorResponse(403) : originalFetch(url, options);
  await assert.rejects(() => prepareMediaBatch(publication, root), /publication access/);
  assert.equal(open, 0);
  assert.equal(closed, 17);
}, 8));

test('background preparation writes only private variants and a later publication reuses them', async () => withMediaFixture(async ({ publication, root, stored, writes, entries: [entry] }) => {
  const progress = await prepareMediaBatch(publication, root, 0, { cacheOnly: true });
  assert.equal(progress.cursor, 1);
  assert.equal(stored.has(entry.public_key), false);
  assert.equal(stored.has(entry.aliases[0].key), false);
  assert.equal([...writes.keys()].every(key => key.startsWith('private/')), true);
  const privateWrites = [...writes.entries()];
  await prepareMedia(publication, root);
  assert.equal(publication.media[0].variants.length, 4);
  for (const [key, count] of privateWrites) assert.equal(writes.get(key), count);
  assert.equal(stored.has(entry.public_key), true);
}));

test('warm publication makes no write attempts and backfills a missing private cache only once', async t => withMediaFixture(async ({ publication, root, stored }) => {
  await prepareMediaBatch(publication, root, 0, { cacheOnly: true });
  await prepareMedia(publication, root);
  const originalFetch = globalThis.fetch; const puts = [];
  globalThis.fetch = async (url, options) => {
    if (options?.method === 'PUT') puts.push(new URL(url).pathname);
    return originalFetch(url, options);
  };
  const toBuffer = sharp.prototype.toBuffer; let encodings = 0;
  t.mock.method(sharp.prototype, 'toBuffer', function (...args) { encodings++; return toBuffer.apply(this, args); });
  await prepareMediaBatch(publication, root);
  assert.equal((await prepareMediaBatch(publication, root, 0, { materialize: true })).files.length, 5);
  assert.deepEqual(puts, [], 'verified private and public variants need no conditional write attempts');
  assert.equal(encodings, 0);

  for (const key of stored.keys()) if (key.includes('/prepared/')) stored.delete(key);
  await prepareMedia(publication, root);
  assert.equal(puts.length, 8, 'backfill the four variants and receipts from verified public bytes');
  assert.ok(puts.every(key => key.startsWith('/private/')));
  assert.equal(encodings, 0);
  puts.length = 0;
  await prepareMedia(publication, root);
  assert.deepEqual(puts, [], 'the next publication reuses the backfilled cache');
}));

test('materializes bounded slices without losing current or retained media metadata', async () => withMediaFixture(async ({ publication, root }) => {
  await prepareMediaBatch(publication, root);
  publication.retained_media_manifests = [structuredClone(publication.media_manifest)];
  const first = await prepareMediaBatch(publication, root, 0, { maxEntries: 1, materialize: true });
  assert.equal(first.cursor, 1); assert.equal(first.total, 2); assert.equal(first.files.length, 5); assert.equal(first.media.length, 0);
  const second = await prepareMediaBatch(publication, root, 1, { maxEntries: 1, materialize: true });
  assert.equal(second.cursor, 2); assert.equal(second.files.length, 5); assert.equal(second.media.length, 1); assert.equal(second.media[0].variants.length, 4);
}));

test('final materialization reads only source originals and verified public variants', async t => withMediaFixture(async ({ publication, root, entries: [entry] }) => {
  await prepareMediaBatch(publication, root);
  const originalFetch = globalThis.fetch; const reads = [];
  globalThis.fetch = async (url, options) => {
    const key = new URL(url).pathname.slice(1);
    assert.notEqual(options?.method, 'PUT', 'materialization must not write to storage');
    assert.equal(key.includes('/prepared/') || key.startsWith(entry.aliases[0].key) || key === entry.public_key, false, 'do not repeat private-cache or alias preparation');
    reads.push(key); return originalFetch(url, options);
  };
  t.mock.method(sharp.prototype, 'toBuffer', () => { throw Error('materialization must not encode'); });
  const result = await prepareMediaBatch(publication, root, 0, { materialize: true });
  assert.equal(result.files.length, 5); assert.equal(result.media[0].variants.length, 4);
  assert.equal(reads.length, 10, 'one grant, one original, four receipts and four variants');
  for (const file of result.files) assert.ok((await fs.stat(file.source)).size > 0);
}));

test('final materialization rejects a missing or corrupt prepared variant without repairing storage', async () => withMediaFixture(async ({ publication, root, stored, entries: [entry] }) => {
  await prepareMediaBatch(publication, root);
  const key = entry.public_key + `.v2.w320.${entry.sha256.slice(0, 16)}.webp`;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (url, options) => { assert.notEqual(options?.method, 'PUT'); return originalFetch(url, options); };
  stored.set(key, Buffer.from('corrupt variant'));
  await assert.rejects(() => prepareMediaBatch(publication, root, 0, { materialize: true }), /byte verification/);
  stored.delete(key);
  await assert.rejects(() => prepareMediaBatch(publication, root, 0, { materialize: true }), /Prepared media is unavailable/);
}));


test('storage groups overlap small files and reserve bounded memory for large or unknown files', () => {
  const small = Array.from({ length: 1000 }, () => ({ size_bytes: 150000 }));
  assert.equal(mediaTransferGroupSize(small, 0, 8), 8);
  assert.equal(mediaTransferGroupSize(small, 998, 8), 2);
  assert.equal(mediaTransferGroupSize(Array.from({ length: 8 }, () => ({ size_bytes: 25 * 1024 * 1024 })), 0, 8), 2);
  assert.equal(mediaTransferGroupSize(Array.from({ length: 8 }, () => ({})), 0, 8), 2);
  assert.equal(mediaTransferGroupSize(small.map(entry => ({ entry })), 0, 3), 3);
});


test('storage throttling reduces subsequent groups and healthy transfers restore capacity', async () => {
  const adaptive = await import('./fixtures/static-publication/media.mjs?adaptive-test');
  await withMediaFixture(async ({ publication, root }) => {
    const fetchBefore = globalThis.fetch; let throttled = false, active = 0, peak = 0;
    globalThis.fetch = async (url, options) => {
      if (new URL(url).pathname.startsWith('/private/')) {
        if (!throttled) { throttled = true; return new Response(null, { status: 429, headers: { 'Retry-After': '0' } }); }
        active++; peak = Math.max(peak, active);
        await new Promise(resolve => setTimeout(resolve, 2)); active--;
      }
      return fetchBefore(url, options);
    };
    assert.deepEqual(await adaptive.prepareMediaBatch(publication, root), { cursor: 12, total: 12 });
    assert.equal(peak, 8);
    assert.equal(adaptive.mediaTransferGroupSize(publication.media_manifest.entries, 0), 8);
  }, 12);
  await withMediaFixture(async ({ publication, root }) => {
    const first = await adaptive.prepareMediaBatch(publication, root);
    await adaptive.prepareMediaBatch(publication, root, first.cursor);
    assert.equal(adaptive.mediaTransferGroupSize(publication.media_manifest.entries, 0), 16);
  }, 160);
});

test('hosted unchanged images reuse hashes without downloading originals or variants', async t => withMediaFixture(async ({ publication, root, entries: [entry] }) => {
  await prepareMediaBatch(publication, root);
  const cold = await prepareMediaBatch(publication, root, 0, { materialize: true });
  const reusableFiles = Object.fromEntries(await Promise.all(cold.files.map(async file => {
    const bytes = await fs.readFile(file.source); return [file.path.slice(1), { sha256: sha(bytes), size: bytes.length }];
  })));
  await fs.rm(path.join(root, '.publication-media'), { recursive: true, force: true });
  const originalFetch = globalThis.fetch, reads = [];
  globalThis.fetch = (url, options) => { assert.notEqual(options?.method, 'PUT'); reads.push(new URL(url).pathname.slice(1)); return originalFetch(url, options); };
  t.mock.method(sharp.prototype, 'toBuffer', () => { throw Error('must reuse encoded images'); });
  const warm = await prepareMediaBatch(publication, root, 0, { materialize: true, reusableFiles });
  assert.equal(warm.files.length, 5); assert.ok(warm.files.every(file => file.reused && !file.source));
  assert.deepEqual(warm.media, cold.media);
  assert.deepEqual(reads, ['grant', mediaReceiptKey(publication.media_manifest, entry)]);
  assert.equal(await fs.stat(path.join(root, '.publication-media')).then(() => true, () => false), false);
  // Evicted provider object: only that file is materialized, all others stay remote.
  const missing = cold.files.find(file => file.path.endsWith('.avif'));
  const missingHash = reusableFiles[missing.path.slice(1)].sha256;
  delete reusableFiles[missing.path.slice(1)]; reads.length = 0;
  const repaired = await prepareMediaBatch(publication, root, 0, { materialize: true, reusableFiles });
  assert.equal(repaired.files.filter(file => !file.reused).length, 1);
  assert.equal(sha(await fs.readFile(repaired.files.find(file => !file.reused).source)), missingHash);
  assert.equal(reads.length, 3); assert.equal(reads.at(-1), entry.public_key + missing.path.slice(entry.public_path.length));
  // A changed source digest is a miss even when its output path matches.
  reusableFiles[entry.public_path.slice(1)].sha256 = '0'.repeat(64); reads.length = 0;
  const changed = await prepareMediaBatch(publication, root, 0, { materialize: true, reusableFiles });
  assert.ok(changed.files.some(file => file.path === entry.public_path && !file.reused));
  assert.ok(reads.includes(entry.source_key));
}, 1, true));

for (const sourceWidth of [160, 320, 640, 750, 1024, 2100]) test(`native variants retain the full ${sourceWidth}px source without upscaling`, async () => withMediaFixture(async ({ publication, root, stored }) => {
  await prepareMedia(publication, root);
  for (const format of ['webp', 'avif']) {
    const variants=publication.media[0].variants.filter(v=>v.format===format);
    assert.equal(Math.max(...variants.map(v=>v.width)),sourceWidth);
    assert.equal(new Set(variants.map(v=>v.width)).size,variants.length);
    for (const variant of variants) {
      const bytes=stored.get(publication.media_manifest.site_prefix + new URL(variant.cdn_url).pathname);
      assert.ok(bytes);
      assert.equal((await sharp(bytes).metadata()).width,variant.width);
      assert.ok(variant.width <= sourceWidth);
    }
  }
}, 1, true, sourceWidth));

test('v1 completion and derivative caches cannot satisfy the full-width v2 recipe', async () => withMediaFixture(async ({ publication, root, stored, entries:[entry] }) => {
  const oldKey=mediaReceiptKey(publication.media_manifest,entry).replace('.prepared-v2.','.prepared-v1.');
  stored.set(oldKey,Buffer.from('{"format":1,"variants":[]}'));
  const oldVariant=entry.public_key + `.v1.w640.${entry.sha256.slice(0,16)}.avif`;
  stored.set(oldVariant,Buffer.from('old cache must not be read'));
  const originalFetch=globalThis.fetch, reads=[];
  globalThis.fetch=(url,options)=>{ reads.push(new URL(url).pathname);return originalFetch(url,options); };
  await prepareMedia(publication,root);
  assert.equal(reads.some(key=>key.includes('.v1.') || key.includes('.prepared-v1.') || key.includes('/prepared/v1/')),false);
  assert.equal(publication.media[0].variants.at(-1).width,750);
  assert.ok(publication.media[0].variants.every(v=>v.cdn_url.includes('.v2.')));
  assert.equal(stored.get(oldVariant).toString(),'old cache must not be read');
},1,true,750));

test('unchanged media retries a grant timeout locally without encoding or restarting the batch', async t => withMediaFixture(async ({ publication, root }) => {
  await prepareMediaBatch(publication, root);
  const originalFetch = globalThis.fetch; let grants = 0;
  const notices = [];
  t.mock.method(console, 'warn', line => notices.push(line));
  globalThis.fetch = (url, options) => {
    if (String(url).endsWith('/grant') && ++grants === 1) throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    return originalFetch(url, options);
  };
  t.mock.method(sharp.prototype, 'toBuffer', () => { throw Error('unchanged media must not be encoded'); });
  const progress = await prepareMediaBatch(publication, root);
  assert.equal(progress.cursor, 1); assert.equal(grants, 2);
  assert.match(notices[0], /step=read_grant media="image-0" file="\/image-0.png"/);
}, 1, true));

test('a truncated cached variant body retries that object and keeps other prepared bytes', async t => withMediaFixture(async ({ publication, root, entries: [entry] }) => {
  await prepareMediaBatch(publication, root, 0, { cacheOnly: true });
  const originalFetch = globalThis.fetch; let reads = 0;
  const key = `private/${publication.media_manifest.site_prefix}/prepared/v2/${entry.sha256}/w320.webp`;
  globalThis.fetch = (url, options) => {
    if (new URL(url).pathname.slice(1) === key && options?.method !== 'PUT' && ++reads === 1)
      return Promise.resolve(new Response(new ReadableStream({ start(controller) { controller.error(new TypeError('terminated')); } })));
    return originalFetch(url, options);
  };
  t.mock.method(sharp.prototype, 'toBuffer', () => { throw Error('cached variants must not be encoded'); });
  await prepareMediaBatch(publication, root);
  assert.equal(reads, 2);
}, 1, true));

test('access denial is not retried and reports a bounded file/operation locator without grant secrets', async t => withMediaFixture(async ({ publication, root }) => {
  const originalFetch = globalThis.fetch; let reads = 0;
  const failures = []; t.mock.method(console, 'error', line => failures.push(line));
  globalThis.fetch = (url, options) => {
    if (String(url).includes('/originals/')) { reads++; return Promise.resolve(new Response(null, { status: 403 })); }
    return originalFetch(url, options);
  };
  await assert.rejects(() => prepareMediaBatch(publication, root), /HTTP 403/);
  assert.equal(reads, 1);
  assert.match(failures[0], /step=read_object media="image-0" file="\/image-0.png"/);
  assert.doesNotMatch(failures.join(' '), /https:|cloudflarestorage|private\/|token=|Signature=/);
}, 1, true));

test('exhausted grant retries stop after three attempts with the same media identity', async t => withMediaFixture(async ({ publication, root }) => {
  let attempts = 0; const failures = [];
  t.mock.method(console, 'error', line => failures.push(line));
  globalThis.fetch = async () => { attempts++; return new Response(null, { status: 503 }); };
  await assert.rejects(() => prepareMediaBatch(publication, root), /media_transfer_interrupted/);
  assert.equal(attempts, 3); assert.match(failures[0], /step=read_grant.*attempts=3/);
}, 1, true));

test('domain retirement keeps the old media path in the replacement site output', async () => withMediaFixture(async ({ publication, root, entries: [entry] }) => {
  await prepareMedia(publication, root);
  const previous = structuredClone(publication.media_manifest);
  const oldPath = previous.entries[0].public_path;
  publication.site_url = 'https://new.example.com';
  publication.retained_media_manifests = [previous];
  publication.media_manifest = { ...previous, website_host: 'new.example.com', media_host: 'new.example.com', delivery: 'static',
    entries: [{ ...entry, public_path: '/new-media/image.png', cdn_url: 'https://new.example.com/new-media/image.png' }] };
  const files = await prepareMedia(publication, root);
  assert.ok(files.some(file => file.path === oldPath), '301 of the old media URL reaches the retained path on the new host');
  assert.ok(files.some(file => file.path === '/new-media/image.png'));
}));

test('site icons materialize only their original when the remaining image artifacts can be reused', async t => withMediaFixture(async ({ publication, root, entries: [entry], stored }) => {
  publication.settings = { favicon: 'https://portal.example/api/sites/test/media/image/content' };
  publication.reference_mapping = { media: [[publication.settings.favicon, entry.cdn_url]] };
  await prepareMediaBatch(publication, root);
  const receipt = JSON.parse(stored.get(mediaReceiptKey(publication.media_manifest, entry)));
  const reusableFiles = Object.fromEntries([{ path: entry.public_path, sha256: entry.sha256, size: entry.size_bytes }, ...receipt.variants.map(v => ({ path: entry.public_path + `.v2.${v.width === receipt.width ? 'original' : 'w' + v.width}.${entry.sha256.slice(0, 16)}.${v.format}`, sha256: v.sha256, size: v.size_bytes }))].map(f => [f.path.slice(1), f]));
  t.mock.method(sharp.prototype, 'toBuffer', () => { throw Error('Existing source images must not be re-encoded'); });
  const result = await prepareMediaBatch(publication, root, 0, { materialize: true, reusableFiles });
  assert.equal(result.files.filter(f => !f.reused).length, 1);
  assert.equal(result.files.find(f => !f.reused).path, entry.public_path);
  assert.equal(result.files.filter(f => f.reused).length, 4);
}, 1, true));

test('a first publication after background preparation promotes cached variants concurrently without encoding', async t => withMediaFixture(async ({ publication, root, writes }) => {
  // Background preparation fills only the private cache.
  await prepareMediaBatch(publication, root, 0, { cacheOnly: true });
  assert.equal([...writes.keys()].filter(key => !key.startsWith('private/')).length, 0, 'preparation publishes nothing');
  const encode = sharp.prototype.toBuffer; let encoded = 0;
  t.mock.method(sharp.prototype, 'toBuffer', function (...args) { encoded++; return encode.apply(this, args); });
  const fixtureFetch = globalThis.fetch; let inFlight = 0, peak = 0, requests = 0;
  globalThis.fetch = async (url, options) => {
    inFlight++; requests++; peak = Math.max(peak, inFlight);
    try { await new Promise(resolve => setTimeout(resolve, 5)); return await fixtureFetch(url, options); }
    finally { inFlight--; }
  };
  assert.deepEqual(await prepareMediaBatch(publication, root), { cursor: 1, total: 1 });
  globalThis.fetch = fixtureFetch;
  assert.equal(encoded, 0, 'every variant comes from the private cache');
  // One image: the original and 8 variants are promoted at once, not one
  // variant after another, so latency no longer multiplies by the variant count.
  assert.ok(peak >= Math.min(VARIANT_CONCURRENCY, 8), `expected all 8 variants in flight together, peak was ${peak}`);
  assert.ok(requests > 0);
}, 1, true, 1100));

test('boundedAll keeps order, limits concurrency and drains in-flight tasks before failing', async () => {
  let running = 0, peak = 0;
  const task = (value, fail = false) => async () => {
    running++; peak = Math.max(peak, running);
    await new Promise(resolve => setTimeout(resolve, 5));
    running--;
    if (fail) throw new Error(`failed ${value}`);
    return value;
  };
  assert.deepEqual(await boundedAll([task(1), task(2), task(3), task(4), task(5)], 2), [1, 2, 3, 4, 5]);
  assert.equal(peak, 2);
  running = 0;
  const started = [];
  const tracked = (value, fail) => async () => { started.push(value); return task(value, fail)(); };
  await assert.rejects(() => boundedAll([tracked(1, true), tracked(2), tracked(3), tracked(4)], 2), /failed 1/);
  assert.equal(running, 0, 'no task is still running when the error is thrown');
  assert.ok(!started.includes(4), 'no new task starts after a failure');
});

for (const publicPath of ['/photo.png', '/photo-2.png', '/2024/05/Höstlöv.png']) test(`materializes readable media and the old alias at ${publicPath}`, async () => withMediaFixture(async ({ publication, root, stored, entries: [entry] }) => {
  const files = await prepareMedia(publication, root);
  const file = files.find(file => file.path === publicPath);
  assert.ok(file, 'the exact root or nested path is present in the static output');
  assert.equal(sha(await fs.readFile(file.source)), entry.sha256);
  assert.equal(sha(stored.get(entry.public_key)), entry.sha256);
  assert.equal(sha(stored.get(entry.aliases[0].key)), entry.sha256);
  stored.set(entry.public_key, Buffer.from('another version'));
  await assert.rejects(() => prepareMedia(publication, root), /different bytes/);
}, 1, false, 640, [publicPath]));

test('warm publication reuses prepared metadata without grants or receipt reads and repairs missing Pages assets', async () => withMediaFixture(async ({ publication, root }) => {
  await prepareMediaBatch(publication, root);
  const first = await prepareMediaBatch(publication, root, 0, { materialize: true, captureMetadata: true });
  const reusableFiles = Object.fromEntries(Object.values(first.prepared_entries).flatMap(entry => entry.files).map(file => [file.path.slice(1), { sha256: file.sha256, size: file.size }]));
  const before = globalThis.fetch; let reads = 0;
  globalThis.fetch = (...args) => { reads++; return before(...args); };
  const next = await prepareMediaBatch(publication, root, 0, { materialize: true, preparedEntries: first.prepared_entries, reusableFiles });
  assert.equal(reads, 0); assert.equal(next.files.length, first.files.length); assert.ok(next.files.every(file => file.reused));
  assert.deepEqual(next.media, first.media);
  const editorial = structuredClone(publication); editorial.media_manifest.entries[0].alt = 'Updated accessible description';
  const updated = await prepareMediaBatch(editorial, root, 0, { materialize: true, preparedEntries: first.prepared_entries, reusableFiles });
  assert.equal(reads, 0); assert.equal(updated.media[0].alt, 'Updated accessible description');
  delete reusableFiles[first.files[0].path.slice(1)];
  const repaired = await prepareMediaBatch(publication, root, 0, { materialize: true, preparedEntries: first.prepared_entries, reusableFiles });
  assert.ok(reads > 0); assert.equal(repaired.files.length, first.files.length);
  const changed = structuredClone(publication); changed.media_manifest.entries[0].public_path = '/new-path.png';
  reads = 0;
  const moved = await prepareMediaBatch(changed, root, 0, { materialize: true, preparedEntries: first.prepared_entries, reusableFiles });
  assert.ok(moved.files.some(file => file.path === '/new-path.png' && !file.reused));
  assert.ok(reads > 0, 'new paths cannot inherit another entry’s prepared metadata');
}, 1, true));

for (const selection of ['frozen flag', 'Page metadata']) test(`new raster share selection from ${selection} materializes its local derivative after a warm build`, async () => withMediaFixture(async ({ publication, root, entries: [entry] }) => {
  publication.media_manifest.delivery = 'r2';
  await prepareMediaBatch(publication, root);
  const first = await prepareMediaBatch(publication, root, 0, { materialize: true, captureMetadata: true });
  assert.equal(first.files.length, 0, 'an ordinary remote image needs no local output');
  const selected = structuredClone(publication);
  if (selection === 'frozen flag') selected.media_manifest.entries[0].share_source = true;
  else selected.pages = [{ og_image: entry.cdn_url }];
  const next = await prepareMediaBatch(selected, root, 0, { materialize: true, preparedEntries: first.prepared_entries });
  assert.equal(next.metadata_reused, 0, 'a newly selected share image must prepare its new rendering role');
  const local = next.files.find(file => file.local_only);
  assert.ok(local?.source, 'the offline renderer receives verified local bytes for the share derivative');
  assert.ok((await fs.stat(local.source)).size > 0);
}, 1, true, 2100));
