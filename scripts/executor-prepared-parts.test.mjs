// Prepared media metadata parts on the engine (executor.mjs storePreparedParts / readPreparedParts): metadata too
// large for a receipt is kept in parts only for a coordinator that answers `prepared_parts_supported`, and the
// next build reads it back through the claim's grants. Offline: storage and the coordinator are in-memory fakes.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { CLAIM_CAPABILITIES, availablePreparedMediaAssets, readPreparedParts, storePreparedParts } from '../packages/portal/src/lib/builds/executor.mjs';
import { PREPARED_INLINE_BYTES, preparedEntryParts, validateDirectReceipt } from '../packages/portal/src/lib/builds/direct-upload.mjs';
import { preparedEntryKey } from './fixtures/static-publication/media-prepared.mjs';

const sha = value => createHash('sha256').update(value).digest('hex');
/** Prepared metadata as scripts/media.mjs records it: one media item and its variant files per entry. */
function preparedEntries(count, variants = 8) {
  const entries = {};
  for (let i = 0; i < count; i++) entries[sha(`entry-${i}`)] = { media: [{ id: `m${i}`, width: 2400, height: 1600 }],
    files: Array.from({ length: variants }, (_, v) => ({ path: `/media/m${i}-${320 * (v + 1)}.webp`, sha256: sha(`file-${i}-${v}`), size: 1000 + v })) };
  return entries;
}
/** The coordinator's `prepared-part` grants and the build storage behind them. */
function coordinator({ failPut = false } = {}) {
  const objects = new Map(), requests = [];
  return { objects, requests,
    request: async (action, body) => { requests.push({ action, body }); return { url: `https://storage.test/prepared/${body.sha256}.json` }; },
    put: async (url, bytes) => { if (failPut) throw Error('build_transfer_failed'); objects.set(url, Buffer.from(bytes)); },
    grants: () => [...objects.keys()].map(url => ({ sha256: url.match(/([a-f0-9]{64})\.json$/)[1], url: url.replace('https://storage.test/', 'https://read.test/') })),
    get: async (url, limit) => { const bytes = objects.get(url.replace('https://read.test/', 'https://storage.test/')); assert.ok(bytes.length <= limit); return bytes; } };
}

test('engines declare prepared_parts with every claim', () => {
  assert.equal(CLAIM_CAPABILITIES.prepared_parts, true);
});

test('metadata that fits a receipt stays inline: no part is written', async () => {
  const fake = coordinator(), lines = [];
  assert.equal(await storePreparedParts(preparedEntries(10), { ...fake, log: line => lines.push(line) }), undefined);
  assert.equal(await storePreparedParts({}, { ...fake, log: line => lines.push(line) }), undefined);
  assert.deepEqual(fake.requests, []); assert.deepEqual(lines, []);
});

test('metadata above the inline bound is kept in parts and read back whole by the next build', async () => {
  const entries = preparedEntries(6000), fake = coordinator(), lines = [];
  assert.ok(Buffer.byteLength(JSON.stringify(entries)) > PREPARED_INLINE_BYTES);
  const refs = await storePreparedParts(entries, { ...fake, log: line => lines.push(line) });
  assert.deepEqual(refs, preparedEntryParts(entries).refs, 'the parts are the content-addressed split');
  assert.deepEqual(fake.requests.map(request => request.action), refs.map(() => 'prepared-part'));
  assert.deepEqual(fake.requests.map(request => request.body), refs.map(ref => ({ sha256: ref.sha256 })), 'a grant names only the part digest');
  assert.match(lines[0], new RegExp(`^TYPEROLL_PREPARED_METADATA kept as ${refs.length} parts \\(6000 entries`));
  // A receipt carries the references only; the coordinator validates them as it does today.
  const receipt = { format: 1, files: { 'a.html': { sha256: 'c'.repeat(64), size: 1 } }, manifest: { '/a.html': 'd'.repeat(32) }, controls: {}, prepared_parts: refs };
  assert.equal(validateDirectReceipt(receipt), receipt);
  assert.deepEqual({ ...await readPreparedParts(refs, fake.grants(), fake.get) }, entries);
});

test('a part that cannot be kept leaves the metadata out, with the reason in the log, as before', async () => {
  const fake = coordinator({ failPut: true }), lines = [];
  assert.equal(await storePreparedParts(preparedEntries(6000), { ...fake, log: line => lines.push(line) }), undefined);
  assert.match(lines[0], /^TYPEROLL_PREPARED_METADATA not kept \(build_transfer_failed: 6000 entries, \d+ bytes\); the next build prepares those images again$/);
});

test('missing grants or changed parts are refused whole, never partly used', async () => {
  const entries = preparedEntries(6000), fake = coordinator();
  const refs = await storePreparedParts(entries, { ...fake, log: () => {} });
  await assert.rejects(readPreparedParts(refs, undefined, fake.get), /prepared_parts_unavailable/, 'a coordinator that lists no grants');
  await assert.rejects(readPreparedParts(refs, fake.grants().slice(1), fake.get), /prepared_parts_unavailable/);
  const changed = { ...fake, get: async (url, limit) => { const bytes = Buffer.from(await fake.get(url, limit)); bytes[bytes.length - 3] ^= 1; return bytes; } };
  await assert.rejects(readPreparedParts(refs, fake.grants(), changed.get), /invalid_prepared_metadata/);
});

test('the previous receipt\'s joined parts narrow the availability probe to current media, as inline metadata does', async () => {
  const entry = { id: 'm0', sha256: 'e'.repeat(64), mime_type: 'image/jpeg', size_bytes: 10, source_key: 'private/media/site/originals/0.jpg',
    public_key: 'media/site/0.jpg', public_path: '/0.jpg', cdn_url: 'https://site.test/0.jpg', aliases: [] };
  const manifest = { account_id: 'a'.repeat(32), delivery: 'static', website_host: 'site.test', media_host: 'site.test', entries: [entry] };
  const publication = { publication_id: 'b'.repeat(64), media_manifest: manifest, media: [entry], settings: {} };
  const entries = { ...preparedEntries(6000), [preparedEntryKey(publication, manifest, entry)]: { media: [entry], files: [{ path: '/media/0.webp', sha256: 'f'.repeat(64), size: 5 }] } };
  const fake = coordinator(), refs = await storePreparedParts(entries, { ...fake, log: () => {} });
  const target = { account: 'a'.repeat(32), project: 'site' };
  const previous = { format: 1, target, prepared_parts: refs, controls: {},
    files: { 'index.html': { sha256: 'c'.repeat(64), size: 5 }, 'media/0.webp': { sha256: 'f'.repeat(64), size: 5 } }, manifest: { '/index.html': 'd'.repeat(32), '/media/0.webp': '0'.repeat(32) } };
  const media = await fs.readFile(new URL('./fixtures/static-publication/media.mjs', import.meta.url), 'utf8');
  const probe = async joined => {
    const asked = [];
    const available = await availablePreparedMediaAssets(previous, publication, media, async () => ({ jwt: 'jwt', target }), async (_url, init) => {
      asked.push(...JSON.parse(init.body).hashes); return new Response(JSON.stringify({ success: true, result: [] }));
    }, joined);
    return { asked, available: Object.keys(available) };
  };
  assert.deepEqual(await probe(await readPreparedParts(refs, fake.grants(), fake.get)), { asked: ['0'.repeat(32)], available: ['media/0.webp'] });
  // Without the parts (an older coordinator, or a part that cannot be read) the whole previous receipt is probed, as before.
  assert.deepEqual(await probe(undefined), { asked: ['d'.repeat(32), '0'.repeat(32)], available: ['index.html', 'media/0.webp'] });
});

test('executeBuild keeps parts only for a coordinator that answered prepared_parts_supported, and copies them on a retried upload', async () => {
  const source = await fs.readFile(new URL('../packages/portal/src/lib/builds/executor.mjs', import.meta.url), 'utf8');
  const body = source.slice(source.indexOf('export async function executeBuild('));
  assert.match(body, /const preparedParts = job\.prepared_parts_supported === true\s+\? await storePreparedParts\(/);
  assert.equal((body.match(/storePreparedParts\(/g) ?? []).length, 1);
  // The receipt is unchanged without parts: inline metadata up to the bound every engine reads.
  assert.match(body, /if \(preparedParts\) receipt\.prepared_parts = preparedParts;\s+else if \(preparedBytes <= PREPARED_INLINE_BYTES\) receipt\.prepared_entries = preparedEntries;/);
  assert.match(body, /else if \(retried\.index\.prepared_parts\) receipt\.prepared_parts = retried\.index\.prepared_parts;/);
  assert.match(body, /retainUploadArtifact\(\{[^}]*preparedParts,/);
  assert.match(body, /readPreparedParts\(previousAssets\.prepared_parts, job\.asset_cache\.prepared_parts, storageGet\)/);
});
