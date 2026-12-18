import { ConnectionError } from '../publishing/connections';
import { decodeSource, MAX_SOURCE_BYTES, sha256, type BuildIdentity } from './contract.mjs';
import type { BuildInput } from './state';
import { sortedJson, stableJson } from '../../../../../scripts/fixtures/static-publication/content.mjs';

type ReadStorage = { read(key: string, limit?: number): Promise<Buffer> };
type WriteStorage = { put(key: string, bytes: Buffer): Promise<void> };

/**
 * A paged (format 2) media index keeps the media entries in content-addressed
 * pages of at most this many entries and bytes, so one media batch (100
 * entries) reads a small head and the pages it covers, never the whole index.
 * A single entry larger than the byte bound gets a page of its own.
 */
export const MEDIA_PAGE_ENTRIES = 100;
export const MEDIA_PAGE_BYTES = 1024 * 1024;
/** The head of a paged index lists its manifests and pages; it stays small (about 150 bytes per page). */
const MAX_MEDIA_PAGES = 20000;
const HEX64 = /^[a-f0-9]{64}$/;
const sourcesKey = (identity: Pick<BuildIdentity, 'org_id'>, name: string) => `builds/${identity.org_id}/sources/${name}`;
const pageKey = (identity: Pick<BuildIdentity, 'org_id'>, digest: string) => sourcesKey(identity, `${digest}.media-page.json`);
const changed = () => new ConnectionError('Frozen media index changed.', 409);
const scopeChanged = () => new ConnectionError('Media preparation scope changed.', 409);

/** The coordinator freezes this subset from the exact source it enqueues (format 1: one object). Kept for queued builds and tests. */
/** Above this many media entries (current and retained manifests) the index is frozen in pages (format 2). */
export const PAGED_MEDIA_ENTRIES = 2_000;

/** Media entries of the current and retained manifests, in the order media cursors count them. */
export function mediaEntryCount(publication: any): number {
  return manifestsOf(publication).reduce((sum: number, manifest: any) => sum + (Array.isArray(manifest?.entries) ? manifest.entries.length : 0), 0);
}

export function freezeBuildMedia(publication: any, sourceHash: string) {
  return Buffer.from(JSON.stringify({ format: 1, source_sha256: sourceHash, publication_id: publication.publication_id,
    media_manifest: publication.media_manifest ?? null, retained_media_manifests: publication.retained_media_manifests ?? [] }));
}

/** Retained manifests first, then the current one: the order media cursors count in. */
function manifestsOf(value: { media_manifest?: any; retained_media_manifests?: any[] }) {
  return [...(value.retained_media_manifests ?? []), ...(value.media_manifest ? [value.media_manifest] : [])];
}

/** Page boundaries of a paged index over entries given as their JSON texts, in cursor order. */
function* mediaIndexPages(publicationId: string, texts: Iterable<string>) {
  let start = 0, pending: string[] = [], pendingBytes = 0;
  const page = () => {
    const bytes = Buffer.from(`{"format":2,"publication_id":${JSON.stringify(publicationId)},"start":${start},"entries":[${pending.join(',')}]}`);
    const record = { sha256: sha256(bytes), bytes: bytes.length, start, count: pending.length };
    start += pending.length; pending = []; pendingBytes = 0;
    return { bytes, record };
  };
  for (const text of texts) {
    if (pending.length && (pending.length >= MEDIA_PAGE_ENTRIES || pendingBytes + text.length + 1 > MEDIA_PAGE_BYTES)) yield page();
    pending.push(text); pendingBytes += text.length + 1;
  }
  if (pending.length) yield page();
}

function mediaIndexHead(publicationId: string, sourceHash: string, current: boolean, manifests: Array<{ manifest: object; count: number }>, records: Head['pages']) {
  const total = records.reduce((sum, page) => sum + page.count, 0);
  if (records.length > MAX_MEDIA_PAGES) throw new ConnectionError('The media index has too many pages.', 413, 'media_index_page_limit');
  return Buffer.from(JSON.stringify({ format: 2, source_sha256: sourceHash, publication_id: publicationId, total, current, manifests, pages: records }));
}

/**
 * The paged (format 2) form of the same subset: a head object and its pages.
 * Each manifest is kept without its entries, with `entries: []` in place so
 * a manifest rebuilt with a slice of its entries has the original key order.
 * Pages name their publication and first entry, so identical sources share
 * nothing across publications.
 */
export function freezeBuildMediaPages(publication: any, sourceHash: string) {
  const manifests = manifestsOf(publication);
  const pages = [...mediaIndexPages(publication.publication_id, manifests.flatMap(manifest => manifest.entries.map((entry: unknown) => JSON.stringify(entry))))];
  const index = mediaIndexHead(publication.publication_id, sourceHash, Boolean(publication.media_manifest),
    manifests.map(manifest => ({ manifest: { ...manifest, entries: [] }, count: manifest.entries.length })), pages.map(page => page.record));
  return { index, pages: pages.map(page => ({ sha256: page.record.sha256, bytes: page.bytes })) };
}

/**
 * Freeze the paged media index into build storage: pages first, then the
 * head, so a stored head never names a missing page. Returns the head digest
 * (`BuildInput.media_source_sha256`), stored under the same name as a format 1 index.
 */
export async function storeBuildMedia(storage: WriteStorage, identity: Pick<BuildIdentity, 'org_id'>, publication: any, sourceHash: string) {
  const { index, pages } = freezeBuildMediaPages(publication, sourceHash);
  for (const page of pages) await storage.put(pageKey(identity, page.sha256), page.bytes);
  const digest = sha256(index);
  await storage.put(sourcesKey(identity, `${digest}.media.json`), index);
  return digest;
}

/**
 * The media index of a frozen publication value (a parts source, which never
 * parses its publication.json): the same bytes and digest as freezeBuildMedia
 * or storeBuildMedia of the publication.json the single-file source would hold,
 * whose keys are sorted (content.mjs). The paged form is written one page at a
 * time, so only one page is held.
 */
export async function storeFrozenBuildMedia(storage: WriteStorage, identity: Pick<BuildIdentity, 'org_id'>, publication: any, sourceHash: string) {
  const sorted = (value: unknown) => JSON.parse(stableJson(value));
  if (mediaEntryCount(publication) <= PAGED_MEDIA_ENTRIES) {
    const bytes = freezeBuildMedia({ publication_id: publication.publication_id, media_manifest: publication.media_manifest ? sorted(publication.media_manifest) : publication.media_manifest,
      retained_media_manifests: publication.retained_media_manifests ? sorted(publication.retained_media_manifests) : publication.retained_media_manifests }, sourceHash);
    const digest = sha256(bytes);
    await storage.put(sourcesKey(identity, `${digest}.media.json`), bytes);
    return digest;
  }
  const manifests = manifestsOf(publication), records: Head['pages'] = [];
  function* texts() { for (const manifest of manifests) for (const entry of manifest.entries) yield sortedJson(entry); }
  for (const page of mediaIndexPages(publication.publication_id, texts())) {
    await storage.put(pageKey(identity, page.record.sha256), page.bytes);
    records.push(page.record);
  }
  const index = mediaIndexHead(publication.publication_id, sourceHash, Boolean(publication.media_manifest),
    manifests.map(manifest => ({ manifest: sorted({ ...manifest, entries: [] }), count: manifest.entries.length })), records);
  const digest = sha256(index);
  await storage.put(sourcesKey(identity, `${digest}.media.json`), index);
  return digest;
}

type Head = { format: 2; total: number; current: boolean; manifests: Array<{ manifest: any; count: number }>; pages: Array<{ sha256: string; bytes: number; start: number; count: number }> };

/** The frozen index head, checked against the build. Format 1 is the whole index; format 2 is a head with pages. */
async function readIndex(storage: ReadStorage, input: BuildInput, identity: BuildIdentity) {
  if (!/^[a-f0-9]{64}$/.test(input.media_source_sha256 ?? '')) throw new ConnectionError('Invalid frozen media index.', 409);
  const bytes = await storage.read(sourcesKey(identity, `${input.media_source_sha256}.media.json`), MAX_SOURCE_BYTES);
  if (sha256(bytes) !== input.media_source_sha256) throw changed();
  const value = JSON.parse(bytes.toString('utf8'));
  if (![1, 2].includes(value.format) || value.source_sha256 !== identity.source_sha256 || value.publication_id !== identity.publication_id)
    throw new ConnectionError('Frozen media index belongs to another publication.', 409);
  if (value.format === 2) checkHead(value);
  return value;
}

function checkHead(head: Head) {
  const counted = (list: unknown, check: (item: any) => boolean) => Array.isArray(list) && list.every(item => item && check(item));
  if (!Number.isSafeInteger(head.total) || head.total < 0 || typeof head.current !== 'boolean' ||
      !counted(head.manifests, item => item.manifest && typeof item.manifest === 'object' && Number.isSafeInteger(item.count) && item.count >= 0) ||
      !counted(head.pages, item => HEX64.test(item.sha256 ?? '') && Number.isSafeInteger(item.bytes) && item.bytes > 0 && item.bytes <= MAX_SOURCE_BYTES &&
        Number.isSafeInteger(item.start) && Number.isSafeInteger(item.count) && item.count > 0) ||
      (head.current && !head.manifests.length) || head.pages.length > MAX_MEDIA_PAGES) throw changed();
  let next = 0;
  for (const page of head.pages) { if (page.start !== next) throw changed(); next += page.count; }
  if (next !== head.total || head.manifests.reduce((sum, item) => sum + item.count, 0) !== head.total) throw changed();
}

/** One page, read with its exact recorded size as the limit and checked against the head. */
async function readPage(storage: ReadStorage, identity: BuildIdentity, page: Head['pages'][number]) {
  const bytes = await storage.read(pageKey(identity, page.sha256), page.bytes);
  if (bytes.length !== page.bytes || sha256(bytes) !== page.sha256) throw changed();
  const value = JSON.parse(bytes.toString('utf8'));
  if (value?.format !== 2 || value.publication_id !== identity.publication_id || value.start !== page.start ||
      !Array.isArray(value.entries) || value.entries.length !== page.count) throw changed();
  return value.entries as unknown[];
}

/** A manifest rebuilt with some of its entries, keyed exactly as the frozen one. */
const withEntries = (manifest: object, entries: unknown[]) => ({ ...manifest, entries });

/** The whole frozen subset. Used for the one-off grants of an engine without batched media access, and for format 1 compatibility. */
export async function readBuildMedia(storage: ReadStorage, input: BuildInput, identity: BuildIdentity) {
  if (!input.media_source_sha256) {
    // Jobs queued before the frozen media index existed read their full verified source.
    const source = decodeSource(await storage.read(input.source_key, MAX_SOURCE_BYTES), identity.source_sha256);
    return JSON.parse(source['publication.json']);
  }
  const value = await readIndex(storage, input, identity);
  if (value.format === 1) return value;
  const head = value as Head, entries: unknown[] = [];
  for (const page of head.pages) entries.push(...await readPage(storage, identity, page));
  let offset = 0;
  const manifests = head.manifests.map(item => { const manifest = withEntries(item.manifest, entries.slice(offset, offset + item.count)); offset += item.count; return manifest; });
  return { format: 2, source_sha256: identity.source_sha256, publication_id: identity.publication_id,
    media_manifest: head.current ? manifests.at(-1) : null, retained_media_manifests: head.current ? manifests.slice(0, -1) : manifests };
}

/**
 * The media one batch is granted: entries `cursor`..`cursor + 100`, or the
 * given `indices` within them. Returns `{ scoped, others }`, the arguments of
 * `customerBuildMediaAccess`, identical for both index formats: a slice can
 * span the retained manifests and the current one, and each entry is granted
 * with its own manifest, as the engine prepares it. A paged index reads its
 * head and only the pages holding the batch.
 */
export async function readBuildMediaWindow(storage: ReadStorage, input: BuildInput, identity: BuildIdentity,
  window: { total: number; cursor: number; indices?: number[]; size?: number }) {
  const size = window.size ?? 100;
  const wanted = window.indices ? [...window.indices].sort((a, b) => a - b) : null;
  // A job queued before the frozen media index existed reads its full source; its publication.json is never a paged head.
  const value = input.media_source_sha256 ? await readIndex(storage, input, identity) : await readBuildMedia(storage, input, identity);
  const paged = Boolean(input.media_source_sha256) && value.format === 2;
  const groups = new Map<object, unknown[]>();
  const add = (manifest: object, entry: unknown) => { const list = groups.get(manifest); if (list) list.push(entry); else groups.set(manifest, [entry]); };
  if (!paged) {
    const flattened = manifestsOf(value).flatMap(manifest => manifest.entries.map((entry: unknown) => ({ manifest, entry })));
    if (flattened.length !== window.total) throw scopeChanged();
    const selected = wanted ? wanted.map(index => flattened[index]) : flattened.slice(window.cursor, window.cursor + size);
    for (const item of selected) { if (!item) throw scopeChanged(); add(item.manifest, item.entry); }
  } else {
    const head = value as Head;
    if (head.total !== window.total) throw scopeChanged();
    const positions = wanted ?? Array.from({ length: Math.max(0, Math.min(window.cursor + size, head.total) - window.cursor) }, (_, i) => window.cursor + i);
    if (positions.some(index => !Number.isSafeInteger(index) || index < 0 || index >= head.total)) throw scopeChanged();
    // Manifest boundaries in cursor order; each manifest keeps one identity so its entries group together.
    const bounds: Array<{ end: number; manifest: object }> = [];
    let end = 0;
    for (const item of head.manifests) { end += item.count; bounds.push({ end, manifest: item.manifest }); }
    let page = 0, entries: unknown[] | null = null, bound = 0;
    for (const index of positions) {
      while (index >= head.pages[page].start + head.pages[page].count) { page++; entries = null; }
      entries ??= await readPage(storage, identity, head.pages[page]);
      while (index >= bounds[bound].end) bound++;
      add(bounds[bound].manifest, entries[index - head.pages[page].start]);
    }
  }
  const [scoped, ...others] = [...groups].map(([manifest, entries]) => withEntries(manifest, entries));
  return { scoped, others };
}
