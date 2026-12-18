import { describe, expect, it, vi } from 'vitest';
import { freezeBuildMedia, MEDIA_PAGE_BYTES, readBuildMedia, readBuildMediaWindow, storeBuildMedia } from '../../lib/builds/media-source';
import { encodeSource, sha256, type BuildIdentity } from '../../lib/builds/contract.mjs';
import type { BuildInput } from '../../lib/builds/state';
const identity = { org_id: 'org', publication_id: 'a'.repeat(64), source_sha256: 'b'.repeat(64) } as BuildIdentity;
const publication = { publication_id: identity.publication_id, media_manifest: { entries: [{ id: 'image' }] }, retained_media_manifests: [], pages: ['must not enter the index'], settings: { secret: 'not needed' } };
it('reads only a hash-bound media subset, not the frozen source, for every batch', async () => {
  const bytes = freezeBuildMedia(publication, identity.source_sha256), digest = sha256(bytes);
  const storage = { read: vi.fn(async () => bytes) };
  const result = await readBuildMedia(storage, { media_source_sha256: digest } as BuildInput, identity);
  expect(storage.read).toHaveBeenCalledExactlyOnceWith(`builds/org/sources/${digest}.media.json`, 32 * 1024 * 1024);
  expect(result.media_manifest).toEqual(publication.media_manifest);
  expect(JSON.stringify(result)).not.toMatch(/pages|settings|secret/);
});
it('rejects altered bytes and a valid index for another source or publication', async () => {
  const bytes = freezeBuildMedia(publication, identity.source_sha256), input = { media_source_sha256: sha256(bytes) } as BuildInput;
  await expect(readBuildMedia({ read: async () => Buffer.from('altered') }, input, identity)).rejects.toThrow('changed');
  for (const field of ['publication_id', 'source_sha256']) await expect(readBuildMedia({ read: async () => bytes }, input, { ...identity, [field]: 'c'.repeat(64) })).rejects.toThrow('another publication');
});
it('continues an old frozen job using its verified full source', async () => {
  const bytes = encodeSource({ 'publication.json': JSON.stringify(publication) });
  const storage = { read: vi.fn(async () => bytes) };
  expect(await readBuildMedia(storage, { source_key: 'legacy' } as BuildInput, { ...identity, source_sha256: sha256(bytes) })).toEqual(publication);
  expect(storage.read).toHaveBeenCalledExactlyOnceWith('legacy', 32 * 1024 * 1024);
});

// Paged (format 2) media index: a batch reads the head and its own pages only.
type Objects = Map<string, Buffer>;
function memoryStorage(objects: Objects = new Map()) {
  const reads: Array<{ key: string; bytes: number }> = [];
  return { objects, reads,
    put: async (key: string, bytes: Buffer) => { objects.set(key, bytes); },
    read: async (key: string, limit?: number) => {
      const bytes = objects.get(key);
      if (!bytes) throw new Error(`missing ${key}`);
      if (limit !== undefined && bytes.length > limit) throw new Error('Build object exceeds its size limit.');
      reads.push({ key, bytes: bytes.length }); return bytes;
    } };
}
const variants = (id: string) => Array.from({ length: 8 }, (_, i) => ({ width: 160 * (i + 1), path: `/media/${id}-${i}.webp`, sha256: 'd'.repeat(64) }));
function largePublication(retainedCount: number, currentCount: number) {
  const manifest = (host: string, count: number, prefix: string) => ({ cache_only: true, media_host: host, site_prefix: 'sites/s', entries: Array.from({ length: count }, (_, i) => ({ id: `${prefix}${i}`, key: `sites/s/${prefix}${i}.jpg`, variants: variants(`${prefix}${i}`) })), account_id: 'a'.repeat(32) });
  return { publication_id: identity.publication_id, pages: ['not in the index'],
    retained_media_manifests: retainedCount ? [manifest('old.example.com', retainedCount, 'r')] : [], media_manifest: manifest('media.example.com', currentCount, 'c') };
}
/** The media-access route's grouping before paging, kept here as the reference result. */
function referenceWindow(publication: any, cursor: number, indices?: number[]) {
  const manifests = [...(publication.retained_media_manifests ?? []), ...(publication.media_manifest ? [publication.media_manifest] : [])];
  const flattened = manifests.flatMap((manifest: any) => manifest.entries.map((entry: unknown) => ({ manifest, entry })));
  const groups = new Map<unknown, unknown[]>();
  const selected = indices ? [...indices].sort((a, b) => a - b).map(index => flattened[index]) : flattened.slice(cursor, cursor + 100);
  for (const { manifest, entry } of selected) groups.set(manifest, [...(groups.get(manifest) ?? []), entry]);
  const [scoped, ...others] = [...groups].map(([manifest, entries]) => ({ ...(manifest as object), entries }));
  return { scoped, others };
}

it('grants exactly the old route\'s media for each batch from both index formats', async () => {
  const publication = largePublication(130, 270), total = 400;
  const paged = memoryStorage(), digest = await storeBuildMedia(paged, identity, publication, identity.source_sha256);
  const single = memoryStorage(), bytes = freezeBuildMedia(publication, identity.source_sha256), oldDigest = sha256(bytes);
  single.objects.set(`builds/org/sources/${oldDigest}.media.json`, bytes);
  for (const [cursor, indices] of [[0], [37], [100], [120], [399], [300, [399, 305, 300]], [100, [129, 130]]] as Array<[number, number[]?]>) {
    const expected = JSON.stringify(referenceWindow(publication, cursor, indices));
    const fromPages = await readBuildMediaWindow(paged, { media_source_sha256: digest } as BuildInput, identity, { total, cursor, indices });
    const fromSingle = await readBuildMediaWindow(single, { media_source_sha256: oldDigest } as BuildInput, identity, { total, cursor, indices });
    // Byte-identical, key order included: old engines receive the same grants.
    expect(JSON.stringify(fromPages)).toBe(expected);
    expect(JSON.stringify(fromSingle)).toBe(expected);
  }
  // The whole subset reads back the same from pages, for engines without batched access.
  const whole = await readBuildMedia(paged, { media_source_sha256: digest } as BuildInput, identity);
  expect(whole.media_manifest).toEqual(publication.media_manifest);
  expect(whole.retained_media_manifests).toEqual(publication.retained_media_manifests);
  expect(JSON.stringify(whole)).not.toMatch(/not in the index/);
});

it('reads only the head and the pages of one batch, never the whole index', async () => {
  const publication = largePublication(0, 2000), storage = memoryStorage();
  const digest = await storeBuildMedia(storage, identity, publication, identity.source_sha256);
  const all = [...storage.objects.values()].reduce((sum, value) => sum + value.length, 0);
  const head = storage.objects.get(`builds/org/sources/${digest}.media.json`)!.length;
  await readBuildMediaWindow(storage, { media_source_sha256: digest } as BuildInput, identity, { total: 2000, cursor: 1050 });
  // Head plus the two pages that hold entries 1050..1149.
  expect(storage.reads).toHaveLength(3);
  const read = storage.reads.reduce((sum, item) => sum + item.bytes, 0);
  expect(read - head).toBeLessThanOrEqual(2 * MEDIA_PAGE_BYTES);
  expect(read).toBeLessThan(all / 8);
  expect(head).toBeLessThan(16 * 1024);
});

it('keeps reading a single-file (format 1) index of an already queued build', async () => {
  const publication = largePublication(10, 50), bytes = freezeBuildMedia(publication, identity.source_sha256), digest = sha256(bytes);
  const storage = memoryStorage(new Map([[`builds/org/sources/${digest}.media.json`, bytes]]));
  const window = await readBuildMediaWindow(storage, { media_source_sha256: digest } as BuildInput, identity, { total: 60, cursor: 0 });
  expect(storage.reads).toEqual([{ key: `builds/org/sources/${digest}.media.json`, bytes: bytes.length }]);
  expect((window.scoped as any).entries).toHaveLength(10); expect((window.others[0] as any).entries).toHaveLength(50);
  // A job queued before any frozen index reads its full verified source.
  const source = encodeSource({ 'publication.json': JSON.stringify(publication) });
  const legacy = await readBuildMediaWindow(memoryStorage(new Map([['legacy', source]])), { source_key: 'legacy' } as BuildInput,
    { ...identity, source_sha256: sha256(source) }, { total: 60, cursor: 55 });
  expect((legacy.scoped as any).entries.map((entry: any) => entry.id)).toEqual(['c45', 'c46', 'c47', 'c48', 'c49']);
});

it('refuses a changed page, a changed head, another publication and a changed scope', async () => {
  const publication = largePublication(0, 250), storage = memoryStorage();
  const digest = await storeBuildMedia(storage, identity, publication, identity.source_sha256), input = { media_source_sha256: digest } as BuildInput;
  await expect(readBuildMediaWindow(storage, input, identity, { total: 251, cursor: 0 })).rejects.toThrow('scope changed');
  await expect(readBuildMediaWindow(storage, input, identity, { total: 250, cursor: 0, indices: [250] })).rejects.toThrow('scope changed');
  await expect(readBuildMediaWindow(storage, input, { ...identity, publication_id: 'c'.repeat(64) }, { total: 250, cursor: 0 })).rejects.toThrow('another publication');
  const pageKey = [...storage.objects.keys()].find(key => key.endsWith('.media-page.json'))!;
  const original = storage.objects.get(pageKey)!;
  storage.objects.set(pageKey, Buffer.from(original.toString().replace('"c0"', '"cX"')));
  await expect(readBuildMediaWindow(storage, input, identity, { total: 250, cursor: 0 })).rejects.toThrow('changed');
  storage.objects.set(pageKey, original);
  storage.objects.set(`builds/org/sources/${digest}.media.json`, Buffer.from('{}'));
  await expect(readBuildMediaWindow(storage, input, identity, { total: 250, cursor: 0 })).rejects.toThrow('changed');
});

it('serves a 17,000-entry site batch by batch within a few seconds and bounded reads', async () => {
  const total = 17000, publication = largePublication(2000, 15000), storage = memoryStorage();
  const started = Date.now();
  const digest = await storeBuildMedia(storage, identity, publication, identity.source_sha256), input = { media_source_sha256: digest } as BuildInput;
  const head = storage.objects.get(`builds/org/sources/${digest}.media.json`)!.length;
  const indexBytes = [...storage.objects.values()].reduce((sum, value) => sum + value.length, 0);
  let seen = 0, largestRead = 0;
  for (let cursor = 0; cursor < total; cursor += 100) {
    storage.reads.length = 0;
    const { scoped, others } = await readBuildMediaWindow(storage, input, identity, { total, cursor });
    seen += [scoped, ...others].reduce((sum: number, manifest: any) => sum + manifest.entries.length, 0);
    largestRead = Math.max(largestRead, storage.reads.reduce((sum, item) => sum + item.bytes, 0));
  }
  expect(seen).toBe(total);
  expect(head).toBeLessThan(64 * 1024);
  // Each batch reads a small fraction of the index instead of all of it.
  expect(largestRead).toBeLessThan(indexBytes / 40);
  expect(Date.now() - started).toBeLessThan(10_000);
});

describe('paged media index threshold', () => {
  it('pages only an index with more entries than older releases ever had to read', async () => {
    const { mediaEntryCount, PAGED_MEDIA_ENTRIES } = await import('../../lib/builds/media-source');
    const manifest = (n: number) => ({ entries: Array.from({ length: n }, (_, i) => ({ id: `m${i}` })) });
    expect(mediaEntryCount({ media_manifest: manifest(1_688), retained_media_manifests: [] })).toBe(1_688);
    expect(mediaEntryCount({ media_manifest: manifest(1_500), retained_media_manifests: [manifest(600)] })).toBeGreaterThan(PAGED_MEDIA_ENTRIES);
    expect(mediaEntryCount({ media_manifest: null })).toBe(0);
  });
});
