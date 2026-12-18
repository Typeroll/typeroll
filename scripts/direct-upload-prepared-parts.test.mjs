import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  MAX_PREPARED_PARTS, PREPARED_INLINE_BYTES, PREPARED_PART_BYTES, joinPreparedEntryParts, mediaAvailabilityReceipt, preparedEntryParts,
  preparedMetadataFields, uploadArtifactIndex, validateDirectReceipt, validateUploadArtifactIndex,
} from '../packages/portal/src/lib/builds/direct-upload.mjs';
import { outputDigest } from '../packages/portal/src/lib/builds/contract.mjs';

const hex = (value, length = 64) => createHash('sha256').update(String(value)).digest('hex').slice(0, length);
/** Prepared metadata as scripts/media.mjs records it: one media item and its variant files per entry. */
function preparedEntries(count, variants = 8) {
  const entries = {};
  for (let i = 0; i < count; i++) entries[hex(`entry-${i}`)] = { media: [{ id: `m${i}`, width: 2400, height: 1600 }],
    files: Array.from({ length: variants }, (_, v) => ({ path: `/media/m${i}-${320 * (v + 1)}.webp`, sha256: hex(`file-${i}-${v}`), size: 1000 + v })) };
  return entries;
}
const storeOf = parts => new Map(parts.map(bytes => [createHash('sha256').update(bytes).digest('hex'), bytes]));
const readFrom = (store, reads = []) => async ref => { reads.push(ref.sha256); return store.get(ref.sha256); };

test('prepared metadata far above the inline bound round-trips through content-addressed parts', async () => {
  const entries = preparedEntries(17000);
  assert.ok(Buffer.byteLength(JSON.stringify(entries)) > 4 * PREPARED_INLINE_BYTES, 'fixture is far above the old 4 MiB cap');
  const started = Date.now();
  const { refs, parts } = preparedEntryParts(entries);
  assert.ok(refs.length > 1 && refs.length <= MAX_PREPARED_PARTS);
  for (const [i, ref] of refs.entries()) assert.ok(ref.bytes === parts[i].length && ref.bytes <= PREPARED_PART_BYTES);
  assert.equal(refs.reduce((sum, ref) => sum + ref.entries, 0), 17000);
  const joined = await joinPreparedEntryParts(refs, readFrom(storeOf(parts)));
  assert.deepEqual({ ...joined }, entries, 'nothing is dropped or changed');
  // Content-addressed: the same metadata, in any key order, gives the same parts.
  const reversed = Object.fromEntries(Object.entries(entries).reverse());
  assert.deepEqual(preparedEntryParts(reversed).refs, refs);
  assert.ok(Date.now() - started < 15000);
});

test('a receipt carries part references, old engines ignore them, and reuse works from the joined parts', async () => {
  const entries = preparedEntries(3), { refs, parts } = preparedEntryParts(entries, { partBytes: 2048 });
  assert.ok(refs.length > 1);
  const target = { account: 'a'.repeat(32), project: 'site' };
  const mediaFiles = entries[hex('entry-0')].files;
  const receipt = { format: 1, target, files: { 'index.html': { sha256: 'c'.repeat(64), size: 5 }, ...Object.fromEntries(mediaFiles.map(file => [file.path.slice(1), { sha256: file.sha256, size: file.size }])) },
    manifest: { '/index.html': 'd'.repeat(32), ...Object.fromEntries(mediaFiles.map(file => [file.path, 'b'.repeat(32)])) }, controls: {}, prepared_parts: refs };
  assert.equal(validateDirectReceipt(receipt), receipt);
  // Old engines validate without knowing prepared_parts: an unknown field, so the receipt stays valid and reuse is simply off.
  const { prepared_parts: _, ...asOldEnginesSeeIt } = receipt;
  assert.equal(validateDirectReceipt(asOldEnginesSeeIt).prepared_entries, undefined);
  const joined = await joinPreparedEntryParts(receipt.prepared_parts, readFrom(storeOf(parts)));
  const selected = mediaAvailabilityReceipt(receipt, [{ key: hex('entry-0'), id: 'm0' }], joined);
  assert.deepEqual(Object.keys(selected.files).sort(), mediaFiles.map(file => file.path.slice(1)).sort(), 'only the media, not index.html');
  assert.throws(() => validateDirectReceipt({ ...receipt, prepared_entries: entries }), /invalid_prepared_metadata/, 'inline and parts are exclusive');
});

test('altered, truncated, duplicated or reordered parts are refused, never partly used', async () => {
  const { refs, parts } = preparedEntryParts(preparedEntries(40), { partBytes: 4096 }), store = storeOf(parts);
  const altered = new Map(store); altered.set(refs[1].sha256, Buffer.from(parts[1].toString().replace('m', 'n')));
  await assert.rejects(joinPreparedEntryParts(refs, readFrom(altered)), /invalid_prepared_metadata/);
  await assert.rejects(joinPreparedEntryParts(refs.map((ref, i) => i ? ref : { ...ref, entries: ref.entries + 1 }), readFrom(store)), /invalid_prepared_metadata/);
  await assert.rejects(joinPreparedEntryParts([refs[0], refs[0]], readFrom(store)), /invalid_prepared_metadata/);
  // A part listed under another part's reference: same bytes required, so the swap is refused.
  await assert.rejects(joinPreparedEntryParts([{ ...refs[0], sha256: refs[1].sha256 }], readFrom(store)), /invalid_prepared_metadata/);
  await assert.rejects(joinPreparedEntryParts([], readFrom(store)), /invalid_prepared_metadata/);
});

test('beyond the much larger bound the metadata is refused with a named error, not cut short', () => {
  const entries = preparedEntries(200, 2);
  assert.throws(() => preparedEntryParts(entries, { partBytes: 1024, maxParts: 4 }), /prepared_metadata_limit/);
  const single = { [hex('big')]: { media: [{ id: 'big' }], files: Array.from({ length: 50 }, (_, i) => ({ path: `/media/big-${i}.webp`, sha256: hex(i), size: 1 })) } };
  assert.throws(() => preparedEntryParts(single, { partBytes: 1024 }), /prepared_metadata_limit/, 'one entry larger than a part');
  const tooMany = Array.from({ length: MAX_PREPARED_PARTS + 1 }, (_, i) => ({ sha256: hex(`part-${i}`), bytes: 10, entries: 1 }));
  assert.throws(() => validateDirectReceipt({ format: 1, files: { 'a.html': { sha256: 'c'.repeat(64), size: 1 } }, manifest: { '/a.html': 'd'.repeat(32) }, controls: {}, prepared_parts: tooMany }), /prepared_metadata_limit/);
  assert.throws(() => validateDirectReceipt({ format: 1, files: { 'a.html': { sha256: 'c'.repeat(64), size: 1 } }, manifest: { '/a.html': 'd'.repeat(32) }, controls: {},
    prepared_parts: [{ sha256: hex('x'), bytes: PREPARED_PART_BYTES + 1, entries: 1 }] }), /prepared_metadata_limit/);
  // Inline metadata keeps the bound every installed engine reads, now with its own name.
  const inline = preparedEntries(5000, 8);
  assert.ok(Buffer.byteLength(JSON.stringify(inline)) > PREPARED_INLINE_BYTES);
  assert.throws(() => validateDirectReceipt({ format: 1, files: { 'a.html': { sha256: 'c'.repeat(64), size: 1 } }, manifest: { '/a.html': 'd'.repeat(32) }, controls: {}, prepared_entries: inline }), /prepared_metadata_inline_limit/);
});

const identity = { protocol: 1, org_id: 'org', site_id: 'site', version_id: 'main', job_id: 'job', publication_id: 'p'.repeat(8), source_sha256: 's'.repeat(64),
  commit: 'c'.repeat(40), branch: 'main', node_version: '22' };
const marker = Buffer.from(JSON.stringify({ id: identity.publication_id }));
const files = { 'index.html': { sha256: 'c'.repeat(64), size: 5 }, '.well-known/typeroll/publication.json': { sha256: createHash('sha256').update(marker).digest('hex'), size: marker.length } };
const validation = { version: 1, publication_id: identity.publication_id, source_sha256: 'd'.repeat(64), configuration_sha256: 'e'.repeat(64),
  artifact_tree_sha256: outputDigest(files), checked_pages: 1, passed: true, error_count: 0, warning_count: 0, errors: [], warnings: [] };
const indexOf = prepared => uploadArtifactIndex({ identity, description: { files, controls: {} }, reused: { files: {}, manifest: {} }, validation, marker,
  parts: [{ names: ['index.html', '.well-known/typeroll/publication.json'], sha256: 'f'.repeat(64), bytes: 10 }], ...prepared });

test('an upload artifact index keeps small metadata inline, large metadata as parts, and names what it cannot keep', () => {
  const small = preparedEntries(10);
  assert.deepEqual(indexOf({ preparedEntries: small }).prepared_entries, small);
  const large = preparedEntries(5000);
  const { refs } = preparedEntryParts(large);
  const withParts = indexOf({ preparedEntries: large, preparedParts: refs });
  assert.deepEqual(withParts.prepared_parts, refs); assert.equal(withParts.prepared_entries, undefined); assert.equal(withParts.prepared_omitted, undefined);
  // An engine that stored no parts: recorded with its named code, size and entry count, not silently dropped.
  const omitted = indexOf({ preparedEntries: large });
  assert.equal(omitted.prepared_entries, undefined);
  assert.deepEqual(omitted.prepared_omitted, { code: 'prepared_metadata_inline_limit', entries: 5000, bytes: Buffer.byteLength(JSON.stringify(large)) });
  assert.equal(preparedMetadataFields({ preparedEntries: large }).omitted.code, 'prepared_metadata_inline_limit');
  // The coordinator checks the new fields as strictly as the rest.
  for (const value of [omitted, withParts]) assert.doesNotThrow(() => validateUploadArtifactIndex(JSON.parse(JSON.stringify(value)), identity));
  assert.throws(() => validateUploadArtifactIndex({ ...JSON.parse(JSON.stringify(withParts)), prepared_parts: [{ sha256: 'x', bytes: 1, entries: 1 }] }, identity), /upload_artifact_mismatch/);
  assert.throws(() => validateUploadArtifactIndex({ ...JSON.parse(JSON.stringify(omitted)), prepared_omitted: { code: 'other', entries: 1, bytes: 1 } }, identity), /upload_artifact_mismatch/);
});
