import { beforeEach, expect, it, vi } from 'vitest';
import { paths } from '@typeroll/shared';
import { getStore } from '../../lib/datastore';
import { digest } from '../../lib/publishing/providers.mjs';
import { readSnapshot, readSnapshotFields, saveSnapshot, snapshotChunkPath, snapshotDigest, SNAPSHOT_CHUNK_LIMIT, FORMAT_1_UP_TO_CHUNKS, type SnapshotReference } from '../../lib/publishing/publication-snapshot';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';

const args = { orgId: 'org', siteId: 'site', jobId: 'job' };
beforeEach(async () => { makeTmpFixtures(); await resetDatastore(); });

/** Writes a snapshot as Core 0.3.133 and earlier did (format 1, or the older job-scoped layout). */
async function saveLegacySnapshot(value: unknown, format: 0 | 1 = 1): Promise<SnapshotReference> {
  const serialized = JSON.stringify(value), chunks = Math.ceil(serialized.length / 120_000);
  const reference: SnapshotReference = { snapshot_chunks: chunks, snapshot_digest: digest(serialized), ...(format ? { snapshot_format: format } : {}) };
  for (let i = 0; i < chunks; i++) await getStore().setDoc(snapshotChunkPath(args, reference, i), { data: serialized.slice(i * 120_000, (i + 1) * 120_000) });
  return reference;
}

async function storedChunks(reference: SnapshotReference) {
  const chunks: string[] = [];
  for (let i = 0; i < reference.snapshot_chunks; i++) chunks.push((await getStore().getDoc<{ data: string }>(snapshotChunkPath(args, reference, i)))!.data);
  return chunks;
}

const mediaEntry = (index: number) => ({ id: `media-${index}`, filename: `photo-${index}.jpg`, cdn_url: `https://media.example/photo-${index}.jpg`, public_path: `media/photo-${index}.jpg`,
  width: 2400, height: 1600, alt_text: `Photo ${index} – åäö 😀`, aliases: [{ url: `https://old.example/wp-content/uploads/photo-${index}.jpg` }],
  variants: [320, 640, 1280, 1920].map(width => ({ width, cdn_url: `https://media.example/photo-${index}-${width}.webp`, key: `variants/photo-${index}-${width}.webp` })) });

it('hashes chunks like the joined text, also when a chunk ends inside a surrogate pair', () => {
  const text = `{"a":"${'x'.repeat(10)}😀 – ”${'y'.repeat(7)}😀"}`;
  for (let size = 1; size <= text.length; size++) {
    const parts = Array.from({ length: Math.ceil(text.length / size) }, (_, index) => text.slice(index * size, (index + 1) * size));
    expect(snapshotDigest(parts)).toBe(digest(text));
  }
  expect(snapshotDigest([])).toBe(digest(''));
});

it('still reads a format 1 snapshot whose chunk boundary splits a character', async () => {
  // Format 1 cut every 120,000 UTF-16 code units; `{"text":"` is 9 of them.
  const value = { text: `${'a'.repeat(120_000 - 9 - 1)}😀 and a two-byte – text` };
  const serialized = JSON.stringify(value);
  expect(serialized.charCodeAt(119_999)).toBeGreaterThanOrEqual(0xd800);
  expect(serialized.charCodeAt(119_999)).toBeLessThanOrEqual(0xdbff);
  const reference = await saveLegacySnapshot(value);
  expect(reference.snapshot_chunks).toBe(2);
  expect(await readSnapshot(args, reference)).toEqual(value);
});

it('still reads the job-scoped snapshots written before format 1', async () => {
  const value = { pages: [{ id: 'home' }] };
  const reference = await saveLegacySnapshot(value, 0);
  expect(snapshotChunkPath(args, reference, 0)).toBe(`${paths.deploy('org', 'site', 'job')}/snapshot_chunks/0000`);
  expect(await readSnapshot(args, reference)).toEqual(value);
});

it('refuses a changed or missing format 1 chunk', async () => {
  const value = { pages: Array.from({ length: 2015 }, (_, index) => ({ id: `page-${index}`, html: `<p>Page ${index} – ${'text '.repeat(40)}</p>` })) };
  const reference = await saveLegacySnapshot(value);
  expect(reference.snapshot_chunks).toBeGreaterThan(1);
  expect((await readSnapshot(args, reference)).pages).toHaveLength(2015);
  const chunk = `${paths.deploy('org', 'site', 'job')}/snapshot_versions/${reference.snapshot_digest}/chunks/0001`;
  const saved = (await getStore().getDoc<{ data: string }>(chunk))!;
  await getStore().setDoc(chunk, { data: `${saved.data.slice(0, -1)}${saved.data.endsWith('#') ? '$' : '#'}` });
  await expect(readSnapshot(args, reference)).rejects.toMatchObject({ code: 'publication_snapshot_integrity' });
  await getStore().deleteDoc(chunk);
  await expect(readSnapshot(args, reference)).rejects.toMatchObject({ code: 'publication_snapshot_incomplete' });
});

it('writes format 2 and reads back a value that serializes byte for byte the same', async () => {
  const media = Array.from({ length: 40 }, (_, index) => mediaEntry(index));
  const value: Record<string, unknown> = {
    version_id: 'main', skipped: undefined, published_at: new Date('2026-12-17T10:00:00Z'), '10': 'integer-like key', __proto__key: 1,
    site: { name: 'Site – ”quoted”', domain: 'example.com', nested: { deep: [1, 2, { three: 3 }] }, empty: {}, list: [] },
    pages: Array.from({ length: 300 }, (_, index) => ({ id: `page-${index}`, html: `<p>${'Text 😀 – '.repeat(index % 50)}</p>\n\u2028`, fields: { order: index, gone: undefined } })),
    sparse: [1, undefined, () => 1, null],
    media,
    media_manifest: { delivery: 'r2', media_host: 'media.example', entries: structuredClone(media) },
    source_impact_snapshot: { protocol: 2, entries: Array.from({ length: 500 }, (_, index) => ({ kind: 'page', id: `page-${index}`, digest: 'f'.repeat(64) })) },
    empty_list: [], nothing: null, text: '😀'.repeat(70_000),
  };
  Object.defineProperty(value, '__proto__', { value: { own: true }, enumerable: true, configurable: true, writable: true });
  const reference = await saveSnapshot(args, value, { format: 2 });
  expect(reference).toEqual({ snapshot_chunks: expect.any(Number), snapshot_digest: expect.stringMatching(/^[a-f0-9]{64}$/), snapshot_format: 2 });
  expect(reference.snapshot_chunks).toBeGreaterThan(2);
  const read = await readSnapshot(args, reference);
  expect(JSON.stringify(read)).toBe(JSON.stringify(value));
  expect(Object.getPrototypeOf(read)).toBe(Object.prototype);
  expect(Object.hasOwn(read, '__proto__')).toBe(true);
  expect(read.media_manifest.entries).toEqual(media);
  // A retried freeze of the same content is idempotent.
  expect(await saveSnapshot(args, JSON.parse(JSON.stringify(value)), { format: 2 })).toEqual(reference);
  // No chunk ends inside a surrogate pair.
  for (const chunk of await storedChunks(reference)) {
    const last = chunk.charCodeAt(chunk.length - 1);
    expect(last >= 0xd800 && last <= 0xdbff).toBe(false);
  }
});

it('stores the media list once when the manifest entries hold the same content', async () => {
  const media = Array.from({ length: 2000 }, (_, index) => mediaEntry(index)), mediaCharacters = JSON.stringify(media).length;
  const stored = async (value: Record<string, unknown>) => {
    const reference = await saveSnapshot(args, value, { format: 2 });
    expect(JSON.stringify(await readSnapshot(args, reference))).toBe(JSON.stringify(value));
    return { reference, characters: (await storedChunks(reference)).reduce((sum, chunk) => sum + chunk.length, 0) };
  };
  // Copies with equal content (as after an earlier read), in both key orders.
  for (const value of [
    { pages: [{ id: 'home' }], media, media_manifest: { delivery: 'r2', entries: structuredClone(media) } },
    { pages: [{ id: 'home' }], media_manifest: { delivery: 'r2', entries: structuredClone(media) }, media },
  ]) {
    const { characters } = await stored(value);
    expect(characters).toBeGreaterThan(mediaCharacters);
    expect(characters).toBeLessThan(mediaCharacters * 1.01 + 1_000);
    expect(characters).toBeLessThan(JSON.stringify(value).length - mediaCharacters + 20_000);
  }
  // The same array, as at freeze time; it is read back as one shared array.
  const { reference } = await stored({ media, media_manifest: { entries: media } });
  const read = await readSnapshot(args, reference);
  // A separate list holding the same entries: reordering one does not change the other.
  expect(read.media_manifest.entries).not.toBe(read.media);
  expect(read.media_manifest.entries[0]).toBe(read.media[0]);
  // Different content is stored twice.
  const changed = structuredClone(media);
  changed[1999].alt_text = 'Changed';
  const { characters } = await stored({ media, media_manifest: { entries: changed } });
  expect(characters).toBeGreaterThan(mediaCharacters * 2);
});

it('refuses a changed or missing format 2 chunk and a changed retry', async () => {
  const value = { pages: Array.from({ length: 3000 }, (_, index) => ({ id: `page-${index}`, html: `<p>Page ${index} – ${'text '.repeat(40)}</p>` })) };
  const reference = await saveSnapshot(args, value, { format: 2 });
  expect(reference.snapshot_chunks).toBeGreaterThan(2);
  const chunk = snapshotChunkPath(args, reference, 1);
  expect(chunk).toBe(`${paths.deploy('org', 'site', 'job')}/snapshot_versions/${reference.snapshot_digest}/chunks/0001`);
  const saved = (await getStore().getDoc<{ data: string }>(chunk))!;
  // Still valid records, but not what was frozen.
  await getStore().setDoc(chunk, { data: saved.data.replace('text ', 'next ') });
  await expect(readSnapshot(args, reference)).rejects.toMatchObject({ code: 'publication_snapshot_integrity' });
  // No longer valid records.
  await getStore().setDoc(chunk, { data: `]${saved.data}` });
  await expect(readSnapshot(args, reference)).rejects.toMatchObject({ code: 'publication_snapshot_integrity' });
  await expect(saveSnapshot(args, value, { format: 2 })).rejects.toMatchObject({ code: 'publication_snapshot_conflict' });
  await getStore().deleteDoc(chunk);
  await expect(readSnapshot(args, reference)).rejects.toMatchObject({ code: 'publication_snapshot_incomplete' });
  // Changing the number of chunks is caught too.
  await getStore().setDoc(chunk, saved);
  expect(await readSnapshot(args, reference)).toEqual(value);
  await expect(readSnapshot(args, { ...reference, snapshot_chunks: reference.snapshot_chunks - 1 })).rejects.toMatchObject({ code: 'publication_snapshot_integrity' });
});

it('refuses a value that changes while it is saved', async () => {
  let reads = 0;
  const value = { pages: [{ id: 'home' }], get changing() { return reads++; } };
  await expect(saveSnapshot(args, value, { format: 2 })).rejects.toMatchObject({ code: 'publication_snapshot_conflict' });
});

it('validates format 2 references strictly', async () => {
  const reference = await saveSnapshot(args, { pages: [] }, { format: 2 });
  for (const invalid of [
    { ...reference, snapshot_digest: 'D'.repeat(64) },
    { ...reference, snapshot_chunks: 0 },
    { ...reference, snapshot_chunks: 1.5 },
    { ...reference, snapshot_chunks: SNAPSHOT_CHUNK_LIMIT + 1 },
    { ...reference, snapshot_format: 3 },
  ]) await expect(readSnapshot(args, invalid as SnapshotReference)).rejects.toMatchObject({ code: 'publication_snapshot_invalid' });
  // Format 1 keeps its own limit.
  await expect(readSnapshot(args, { ...reference, snapshot_format: 1, snapshot_chunks: 251 })).rejects.toMatchObject({ code: 'publication_snapshot_invalid' });
  expect(await readSnapshot(args, reference)).toEqual({ pages: [] });
});

it('names a snapshot over the limit', async () => {
  // Every entry is the same 120,000-character string, so the test holds little memory.
  const entry = 'x'.repeat(119_990);
  const value = { pages: Array.from({ length: SNAPSHOT_CHUNK_LIMIT + 50 }, () => entry) };
  await expect(saveSnapshot(args, value, { format: 2 })).rejects.toMatchObject({ status: 413, code: 'publication_snapshot_too_large',
    details: { limit_chunks: SNAPSHOT_CHUNK_LIMIT } });
}, 30_000);

it('freezes a site with 20,000 pages and 17,000 media entries', async () => {
  const media = Array.from({ length: 17_000 }, (_, index) => mediaEntry(index));
  const value = {
    version_id: 'main', site: { name: 'Large site', domain: 'large.example' },
    pages: Array.from({ length: 20_000 }, (_, index) => ({ id: `page-${index}`, slug: `/news/article-${index}/`, title: `Article ${index}`, html: `<p>Article ${index} – ${'news text '.repeat(10)}</p>` })),
    media, media_manifest: { delivery: 'r2', media_host: 'media.large.example', entries: media },
    source_impact_snapshot: { protocol: 2, entries: Array.from({ length: 37_000 }, (_, index) => ({ kind: index < 20_000 ? 'page' : 'media', id: `entry-${index}`, digest: digest(String(index)) })) },
  };
  const serialized = JSON.stringify(value);
  const started = Date.now();
  const reference = await saveSnapshot(args, value, { format: 2 });
  const read = await readSnapshot(args, reference);
  expect(Date.now() - started).toBeLessThan(20_000);
  expect(read.pages).toHaveLength(20_000);
  expect(read.media).toHaveLength(17_000);
  expect(JSON.stringify(read)).toBe(serialized);
  // The media list is stored once: well under the doubled serialization.
  const stored = (await storedChunks(reference)).reduce((sum, chunk) => sum + chunk.length, 0);
  expect(stored).toBeLessThan(serialized.length - JSON.stringify(media).length + 100_000);
  expect(reference.snapshot_chunks).toBe(Math.ceil(stored / 120_000));
}, 60_000);

it('writes format 1, readable by earlier releases, until a snapshot is larger than format 1 could hold', async () => {
  const small = { site: { name: 'Small' }, pages: [{ id: 'p', body: 'x'.repeat(1000) }], media: [], media_manifest: { entries: [] } };
  const reference = await saveSnapshot(args, small);
  expect(reference.snapshot_format).toBe(1);
  expect(reference.snapshot_digest).toBe(digest(JSON.stringify(small)));
  expect(await readSnapshot(args, reference)).toEqual(small);
  const large = { pages: Array.from({ length: FORMAT_1_UP_TO_CHUNKS + 5 }, (_, i) => ({ id: `p${i}`, body: 'y'.repeat(120_000) })) };
  expect((await saveSnapshot(args, large)).snapshot_format).toBe(2);
});

const partial = () => ({
  version_id: 'main', published_at: '2026-12-19T10:00:00Z',
  pages: Array.from({ length: 3_000 }, (_, index) => ({ id: `page-${index}`, body: `Page ${index} – åäö 😀 ${'text '.repeat(60)}` })),
  extensions: { installations: [{ id: 'x' }] }, left_out: undefined,
  source_impact_snapshot: { protocol: 2, entries: Array.from({ length: 2_000 }, (_, index) => ({ kind: 'page', id: `page-${index}`, title: `Sida 😀 ${index}`, fields: { body: digest(String(index)) } })) },
  theme_fonts: [{ family: 'Inter' }], media: [], media_manifest: { entries: [] },
});
const wanted = ['version_id', 'published_at', 'extensions', 'extension_markup', 'left_out', 'source_impact_snapshot'];

it.each([1, 2] as const)('reads chosen fields of a format %i snapshot without the rest', async format => {
  const value = partial();
  const plain = await saveSnapshot(args, value, { format });
  const reference = await saveSnapshot(args, value, { format, fields: wanted });
  // Recording where the fields are changes nothing that is stored.
  const { snapshot_fields, ...identity } = reference;
  expect(identity).toEqual(plain);
  expect(snapshot_fields).toMatchObject({ extension_markup: null, left_out: null });
  const reads = vi.spyOn(getStore(), 'getDoc');
  expect(await readSnapshotFields(args, reference, wanted)).toEqual({ version_id: value.version_id, published_at: value.published_at, extensions: value.extensions, source_impact_snapshot: value.source_impact_snapshot });
  expect(reads.mock.calls.length).toBeLessThan(reference.snapshot_chunks / 2);
  expect(new Set(reads.mock.calls.map(([path]) => path)).size).toBe(reads.mock.calls.length);
  reads.mockRestore();
});

it('reads the whole snapshot when the fields were not recorded', async () => {
  const reference = await saveSnapshot(args, partial(), { fields: ['version_id'] });
  expect(await readSnapshotFields(args, reference, ['version_id'])).toEqual({ version_id: 'main' });
  expect(await readSnapshotFields(args, reference, ['version_id', 'pages'])).toBeNull();
  expect(await readSnapshotFields(args, await saveSnapshot(args, partial()), ['version_id'])).toBeNull();
});

it.each([1, 2] as const)('refuses a changed, missing or misplaced part of a format %i snapshot', async format => {
  const reference = await saveSnapshot(args, partial(), { format, fields: wanted });
  const range = reference.snapshot_fields!.source_impact_snapshot!, path = snapshotChunkPath(args, reference, range.chunk);
  const read = (changed: object) => readSnapshotFields(args, { ...reference, snapshot_fields: { ...reference.snapshot_fields, source_impact_snapshot: { ...range, ...changed } } }, wanted);
  for (const changed of [{ offset: range.offset + 1 }, { chunk: range.chunk - 1 }, { chunks: reference.snapshot_chunks + 1 }, { length: range.length - 1 }])
    await expect(read(changed)).rejects.toMatchObject({ code: 'publication_snapshot_integrity' });
  const { data } = (await getStore().getDoc<{ data: string }>(path))!;
  await getStore().setDoc(path, { data: `${data.slice(0, -1)}x` });
  await expect(readSnapshotFields(args, reference, wanted)).rejects.toMatchObject({ code: 'publication_snapshot_integrity' });
  await getStore().deleteDoc(path);
  await expect(readSnapshotFields(args, reference, wanted)).rejects.toMatchObject({ code: 'publication_snapshot_incomplete' });
});
