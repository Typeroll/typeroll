import test from 'node:test';
import assert from 'node:assert/strict';
import { gunzipSync, gzipSync } from 'node:zlib';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRenderCacheEncoder, encodeRenderCache, inspectRenderCache, readRenderCache, hydrateRouteReceipt, validCacheEntry, digest, MAX_RENDER_CACHE_BYTES, RENDER_CACHE_FORMAT, RENDER_CACHE_INPUT_FILE } from '../packages/site-template/src/lib/publication-render-cache.mjs';
import { readRenderCacheInput } from '../packages/site-template/src/lib/publication-route-cache.mjs';
import { renderCacheReport } from '../packages/portal/src/lib/builds/render-cache-report.mjs';
import { renderReport } from '../packages/portal/src/lib/builds/contract.mjs';
const cache = routes => ({ format: RENDER_CACHE_FORMAT, routes });

test('compresses a raw cache beyond the old 32 MiB ceiling and restores every route', () => {
  const html = 'x'.repeat(180000);
  const value = cache(Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`/article-${i}/`, { html }])));
  assert.ok(Buffer.byteLength(JSON.stringify(value)) > MAX_RENDER_CACHE_BYTES);
  const encoded = encodeRenderCache(value);
  assert.ok(encoded.bytes.length < 100000);
  assert.equal(encoded.retained_routes, 200);
  assert.deepEqual(readRenderCache(encoded.bytes), value);
});
test('holds what pages have in common once, and gives every page back byte for byte', () => {
  const head = `<html><head><style>${'.card{color:#123456}'.repeat(5000)}</style></head><body><header>${'<a href="/sida/">Sida å</a>'.repeat(500)}</header>`;
  const pages = Object.fromEntries(Array.from({ length: 2000 }, (_, i) => { const html = `${head}<main><h1>Nyhet ${i}</h1></main><footer>Slut</footer></body></html>`;
    return [`/nyhet-${i}/`, { html, sha256: digest(html), fingerprint: `f${i}`, dependencies: [], dependencyHash: digest([]) }]; }));
  const encoded = encodeRenderCache(cache(pages)), restored = readRenderCache(encoded.bytes);
  assert.equal(encoded.retained_routes, 2000, '220 MB of pages fit in a 128 MB budget');
  assert.ok(encoded.decoded_bytes < 2_000_000);
  for (const [pathname, entry] of Object.entries(pages)) assert.ok(validCacheEntry(restored.routes[pathname], entry.fingerprint) && restored.routes[pathname].html === entry.html);
});
test('a damaged part or reference makes the route render again instead of failing the build', () => {
  const html = '<main>One</main>', entry = { html, sha256: digest(html), fingerprint: 'f', dependencies: [], dependencyHash: digest([]) };
  const stored = JSON.parse(gunzipSync(encodeRenderCache(cache({ '/a/': entry })).bytes));
  const valid = value => { const read = readRenderCache(Buffer.from(JSON.stringify(value))); return read && validCacheEntry(read.routes['/a/'], 'f'); };
  assert.ok(valid(stored));
  for (const indexes of [[0, 99], ['0'], [-1], Array(3_000_000).fill(0)]) assert.ok(!valid({ ...stored, routes: { '/a/': { ...stored.routes['/a/'], html: indexes } } }));
  assert.ok(!valid({ ...stored, parts: ['<main>Two</main>'] }));
  assert.ok(!valid({ ...stored, parts: {} }));
});
test('reads existing JSON, rejects corruption and bounds gzip inflation', () => {
  const value = cache({ '/a/': { html: '<p>Safe</p>' } });
  assert.deepEqual(readRenderCache(Buffer.from(JSON.stringify(value))), value);
  assert.equal(inspectRenderCache(Buffer.from('{broken')).read, 'invalid');
  assert.equal(inspectRenderCache(Buffer.from(JSON.stringify({ ...value, format: -1 }))).read, 'format_mismatch');
  assert.equal(inspectRenderCache(gzipSync(Buffer.from('x'.repeat(10000))), { maxDecodedBytes: 1024 }).read, 'too_large');
});
test('keeps a bounded useful subset instead of discarding every route', () => {
  const value = cache(Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`/${i}/`, { html: String.fromCharCode(97 + i).repeat(1000) }])));
  const encoded = encodeRenderCache(value, { maxDecodedBytes: 4096 });
  assert.ok(encoded.retained_routes > 0 && encoded.retained_routes < 20);
  assert.equal(encoded.retained_routes + encoded.omitted_routes, 20);
  assert.equal(Object.keys(readRenderCache(encoded.bytes).routes).length, encoded.retained_routes);
});
test('reports only bounded cache diagnostics and never provider URLs or content', () => {
  const diagnostic = renderCacheReport({ read: 'hit', save: 'partial', retained_routes: 200, omitted_routes: 3,
    invalidations: ['renderer_changed', 'https://private.invalid/t?secret'], error: 'private content', url: 'secret', stored_bytes: -1 });
  assert.deepEqual(diagnostic, { read: 'hit', save: 'partial', retained_routes: 200, omitted_routes: 3, invalidations: ['renderer_changed'] });
  assert.deepEqual(renderReport({ format: 1, mode: 'full', rendered: 1, reused: 0, total: 1, removed: 0, reason: 'no_valid_cache', cache: diagnostic }).cache, diagnostic);
});

test('compact unchanged receipts restore only the exact cached route and snapshot', () => {
  const html = '<h1>Verified cached bytes</h1>', dependencies = [{ kind: 'page', id: 'one', sha256: 'a'.repeat(64) }];
  const entry = { html, sha256: digest(html), dependencies, dependencyHash: digest(dependencies), fingerprint: 'b'.repeat(64) };
  const snapshot = 'c'.repeat(64), source = cache({ '/one/': entry });
  const receipt = { pathname: '/one/', reused: true, reason: 'unchanged', cache_reference: {
    snapshot_sha256: snapshot, html_sha256: entry.sha256, fingerprint: entry.fingerprint, dependency_hash: entry.dependencyHash,
  } };
  assert.deepEqual(hydrateRouteReceipt(receipt, source, snapshot), { ...entry, pathname: '/one/', reused: true, reason: 'unchanged' });
  assert.equal(hydrateRouteReceipt({ ...receipt, html: 'source-supplied replacement', dependencies: [] }, source, snapshot).html, html);
  for (const [invalid, cacheInput, snapshotInput] of [
    [receipt, null, snapshot], [receipt, source, null], [receipt, source, 'd'.repeat(64)],
    [{ ...receipt, pathname: '/two/' }, source, snapshot], [{ ...receipt, reused: false }, source, snapshot],
    [{ ...receipt, reason: 'origins_rebased' }, source, snapshot],
    [{ ...receipt, cache_reference: { ...receipt.cache_reference, html_sha256: 'd'.repeat(64) } }, source, snapshot],
    [{ ...receipt, cache_reference: { ...receipt.cache_reference, fingerprint: 'd'.repeat(64) } }, source, snapshot],
    [{ ...receipt, cache_reference: { ...receipt.cache_reference, dependency_hash: 'd'.repeat(64) } }, source, snapshot],
    [receipt, cache({ '/one/': { ...entry, html: 'corrupted cached bytes' } }), snapshot],
    [receipt, cache({ '/one/': { ...entry, dependencies: [] } }), snapshot],
  ]) assert.throws(() => hydrateRouteReceipt(invalid, cacheInput, snapshotInput), /verified snapshot/);
  const fresh = { pathname: '/one/', reused: false, html: 'new render' };
  assert.equal(hydrateRouteReceipt(fresh, source, snapshot), fresh, 'fresh and legacy full receipts retain their existing path');
});

test('bounded encoder serializes an owned route once and keeps its exact captured bytes', () => {
  let serialized = 0;
  const entry = { html: '<p>Original Unicode å</p>', toJSON() { serialized++; return { html: this.html }; } };
  const encoder = createRenderCacheEncoder({ format: RENDER_CACHE_FORMAT, origins: ['https://site.test'], routes: { ignored: {} } });
  assert.equal(encoder.addRoute('/one/', entry), true);
  entry.html = 'mutation after capture';
  const result = encoder.encode();
  assert.equal(serialized, 1, 'budgeting and final encoding share the captured serialization');
  assert.deepEqual(readRenderCache(result.bytes), { format: RENDER_CACHE_FORMAT, origins: ['https://site.test'], routes: { '/one/': { html: '<p>Original Unicode å</p>' } } });
  assert.equal(result.decoded_bytes, gunzipSync(result.bytes).length);
  assert.throws(() => encoder.addRoute('/one/', {}), /Duplicate/);
});

test('bounded encoder counts escaping and UTF-8 rather than trusting HTML length', () => {
  const encoder = createRenderCacheEncoder({ format: RENDER_CACHE_FORMAT }, { maxDecodedBytes: 120 });
  assert.equal(encoder.addRoute('/å/', { html: '"\n'.repeat(100) }), false);
  assert.equal(encoder.addRoute('/b/', { html: 'å' }), true);
  const result = encoder.encode();
  assert.equal(result.retained_routes, 1); assert.equal(result.omitted_routes, 1);
  assert.ok(result.decoded_bytes <= 120);
  assert.deepEqual(readRenderCache(result.bytes).routes, { '/b/': { html: 'å' } });
  assert.equal(createRenderCacheEncoder({ format: RENDER_CACHE_FORMAT, oversized: 'x'.repeat(200) }, { maxDecodedBytes: 120 }).encode(), null);
});

test('Astro reads only the bounded exact compressed snapshot, with legacy inline compatibility', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tr-render-cache-input-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const directory = path.join(root, 'render-cache'); await fs.mkdir(directory);
  const value = cache({ '/a/': { html: 'Verified cached HTML '.repeat(100) } });
  const bytes = encodeRenderCache(value).bytes, snapshot = path.join(root, RENDER_CACHE_INPUT_FILE);
  const descriptor = { plan: { globalKey: 'same' }, cache: null, cache_file: RENDER_CACHE_INPUT_FILE, cache_snapshot_sha256: digest(bytes) };
  const input = async v => fs.writeFile(path.join(directory, 'input.json'), JSON.stringify(v));
  await input(descriptor); await fs.writeFile(snapshot, bytes);
  assert.deepEqual((await readRenderCacheInput(directory)).cache, value);
  assert.ok(Buffer.byteLength(JSON.stringify(descriptor)) < Buffer.byteLength(JSON.stringify({ plan: descriptor.plan, cache: value })));
  for (const damaged of [Buffer.from('corrupt'), encodeRenderCache(cache({ '/a/': { html: 'Other valid snapshot' } })).bytes]) {
    await fs.writeFile(snapshot, damaged);
    const cold = await readRenderCacheInput(directory); assert.equal(cold.cache, null); assert.equal(cold.cache_snapshot_sha256, null);
  }
  await fs.writeFile(snapshot, gzipSync(Buffer.from('{broken')));
  await input({ ...descriptor, cache_snapshot_sha256: digest(await fs.readFile(snapshot)) });
  assert.equal((await readRenderCacheInput(directory)).cache, null);
  await fs.rm(snapshot); await input(descriptor);
  assert.equal((await readRenderCacheInput(directory)).cache, null);
  const other = path.join(root, 'foreign.gz'); await fs.writeFile(other, bytes); await fs.symlink(other, snapshot);
  assert.equal((await readRenderCacheInput(directory)).cache, null, 'a symlink cannot substitute the frozen input');
  await fs.rm(snapshot); await fs.writeFile(snapshot, bytes);
  await input({ ...descriptor, cache_file: '../foreign.gz' });
  assert.equal((await readRenderCacheInput(directory)).cache, null);
  await input({ plan: descriptor.plan, cache: value, cache_snapshot_sha256: digest(bytes) });
  assert.deepEqual((await readRenderCacheInput(directory)).cache, value, 'existing inline cache input remains usable');
});
