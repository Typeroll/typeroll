import { createHash } from 'node:crypto';
import { mapPublicationParts } from './parallel';
import { paths } from '@typeroll/shared';
import { getStore } from '../datastore';
import { digest } from './providers.mjs';
import { ConnectionError } from './connections';

/**
 * Frozen publication snapshots.
 *
 * A publication is frozen once and read again by every later step of its job
 * (and by later publications, restores and checks), so the frozen value must
 * survive deploys and retries unchanged.
 *
 * Format 1 (written up to FORMAT_1_UP_TO_CHUNKS, see there): `JSON.stringify(value)` cut into at most 250 chunks of
 * 120,000 characters at `snapshot_versions/<digest>/chunks/NNNN`, where the
 * digest is the SHA-256 of the whole text. References without a format are the
 * older job-scoped `snapshot_chunks/NNNN`. Both are still read exactly as before
 * so publications in flight across a deploy finish.
 *
 * Format 2 (written for larger snapshots): a stream of newline-separated JSON records, cut into
 * chunks of at most 120,000 characters at the same content-addressed path.
 * The root object is written one field at a time; objects directly below the
 * root are written one field at a time too, and arrays at the first two levels
 * (pages, records, media, media manifest entries, impact entries) one entry
 * per line. Saving and reading therefore never hold the whole text: peak
 * memory beyond the value itself is the largest single entry or field plus a
 * few chunks. Records:
 *   ["typeroll_snapshot",2]   header, first line
 *   ["o",key]  ...  ["e"]     an object; its members follow, `["e"]` ends it
 *   ["a",key,n]               an array; its n entries follow, one JSON value per line
 *   ["v",key,value]           any other member value
 *   ["r",key,[path]]          the same array as the one stored at `path` from the root
 * The root uses the key `null`. `media_manifest.entries` is the same list as
 * `media` when a publication is frozen; when their content is equal it is
 * stored once and restored as a shallow copy of that array (the entries are
 * shared), so
 * `JSON.stringify(readSnapshot(...)) === JSON.stringify(value)` holds byte for
 * byte (key order included).
 * Each chunk is hashed (SHA-256 of its UTF-8 text; chunks never split a
 * surrogate pair) and the snapshot digest is the SHA-256 of those chunk
 * digests, so a reader verifies chunk by chunk without an index document.
 *
 * Storage stays in datastore documents (`getStore()`), not R2: the deploy
 * record, its retention and the conflict check (`createDocIfMissing`, then
 * compare) all live in the datastore, every store implementation and test
 * fixture already supports it, and a 120,000-character chunk stays far below a
 * document's size limit. Moving snapshots to R2 would need its own retention,
 * consistency and migration work.
 */

interface SnapshotContext { orgId: string; siteId: string; jobId: string }
/**
 * Where one root field lies in the stored text: `length` characters from `offset` in the first of its `chunks`
 * chunks, with the digest of those chunks. Null when the value has no such field.
 */
export interface SnapshotFieldRange { chunk: number; chunks: number; offset: number; length: number; digest: string }
export interface SnapshotReference {
  snapshot_chunks: number; snapshot_digest: string; snapshot_format?: 1 | 2;
  /** Fields that readSnapshotFields can read without the rest. Absent on snapshots from Core 0.3.143 and earlier. */
  snapshot_fields?: Record<string, SnapshotFieldRange | null>;
}

const CHUNK_CHARACTERS = 120_000;
/** Format 1 and older references never have more chunks than this. */
export const LEGACY_SNAPSHOT_CHUNK_LIMIT = 250;
/** About 480 million characters: well over ten times the largest site today. */
export const SNAPSHOT_CHUNK_LIMIT = 4_000;
const HEADER = '["typeroll_snapshot",2]';

/** The chunk limit for a reference's format. */
export const snapshotChunkLimit = (reference: Pick<SnapshotReference, 'snapshot_format'>) => reference.snapshot_format === 2 ? SNAPSHOT_CHUNK_LIMIT : LEGACY_SNAPSHOT_CHUNK_LIMIT;

/** The document holding one chunk of a snapshot, for every format. */
export function snapshotChunkPath(args: SnapshotContext, reference: Pick<SnapshotReference, 'snapshot_digest' | 'snapshot_format'>, index: number) {
  const deploy = paths.deploy(args.orgId, args.siteId, args.jobId), part = String(index).padStart(4, '0');
  return reference.snapshot_format === 1 || reference.snapshot_format === 2
    ? `${deploy}/snapshot_versions/${reference.snapshot_digest}/chunks/${part}`
    : `${deploy}/snapshot_chunks/${part}`;
}

/**
 * Up to this many format 2 chunks a snapshot is written in format 1 instead: format 1 then needs at most about twice
 * as many (the media list twice), well within its 250, and a Core release that only reads format 1 can still read
 * it after a rollback. Only snapshots larger than any format 1 snapshot could be use format 2.
 */
export const FORMAT_1_UP_TO_CHUNKS = 100;

export async function saveSnapshot(args: SnapshotContext, value: unknown, options: { format?: 1 | 2; fields?: readonly string[] } = {}): Promise<SnapshotReference> {
  const shared = sharedArrays(value);
  // First pass: hash every chunk to learn the content address and the size
  // before anything is written. Only the chunk digests are kept.
  const chunkDigests: string[] = [], chunkLengths: number[] = [], fields = new FieldOffsets(options.fields);
  for (const chunk of snapshotChunks(value, shared, fields)) { chunkDigests.push(chunkDigest(chunk)); chunkLengths.push(chunk.length); }
  if (options.format === 1 || (options.format === undefined && chunkDigests.length <= FORMAT_1_UP_TO_CHUNKS)) return saveSnapshotV1(args, value, options.fields);
  if (chunkDigests.length > SNAPSHOT_CHUNK_LIMIT) {
    throw new ConnectionError('The publication is too large to freeze. Reduce generated content or media before publishing.', 413, 'publication_snapshot_too_large',
      { snapshot_chunks: chunkDigests.length, limit_chunks: SNAPSHOT_CHUNK_LIMIT, chunk_characters: CHUNK_CHARACTERS });
  }
  const reference: SnapshotReference = { snapshot_chunks: chunkDigests.length, snapshot_digest: snapshotDigestOf(chunkDigests), snapshot_format: 2, ...fields.index(chunkDigests, chunkLengths) };
  // Second pass: serialize again and write a few chunks at a time. A chunk that
  // differs from the first pass means the value changed while it was saved.
  const write = async ({ index, data }: { index: number; data: string }) => {
    if (index >= chunkDigests.length || chunkDigest(data) !== chunkDigests[index]) throw changedDuringSave();
    const path = snapshotChunkPath(args, reference, index);
    if (!await getStore().createDocIfMissing(path, { data })) {
      const saved = await getStore().getDoc<{ data: string }>(path);
      if (saved?.data !== data) throw new ConnectionError('Frozen publication changed during preparation. Retry this publication.', 409, 'publication_snapshot_conflict');
    }
  };
  let batch: { index: number; data: string }[] = [], written = 0;
  for (const data of snapshotChunks(value, shared)) {
    batch.push({ index: written++, data });
    if (batch.length === 8) { await mapPublicationParts(batch, write); batch = []; }
  }
  if (batch.length) await mapPublicationParts(batch, write);
  if (written !== chunkDigests.length) throw changedDuringSave();
  return reference;
}

/** Format 1, exactly as Core 0.3.133 and earlier write it. */
async function saveSnapshotV1(args: SnapshotContext, value: unknown, names?: readonly string[]): Promise<SnapshotReference> {
  const serialized = JSON.stringify(value);
  const chunks = Math.ceil(serialized.length / CHUNK_CHARACTERS);
  if (chunks > LEGACY_SNAPSHOT_CHUNK_LIMIT) throw new ConnectionError('The publication is too large. Reduce generated content before publishing.', 413);
  const reference: SnapshotReference = { snapshot_chunks: chunks, snapshot_digest: digest(serialized), snapshot_format: 1, ...formatOneFields(value, serialized, names) };
  await mapPublicationParts(Array.from({ length: chunks }, (_, i) => i), async i => {
    const path = snapshotChunkPath(args, reference, i), data = serialized.slice(i * CHUNK_CHARACTERS, (i + 1) * CHUNK_CHARACTERS);
    if (!await getStore().createDocIfMissing(path, { data })) {
      const saved = await getStore().getDoc<{ data: string }>(path);
      if (saved?.data !== data) throw new ConnectionError('Frozen publication changed during preparation. Retry this publication.', 409, 'publication_snapshot_conflict');
    }
  });
  return reference;
}

const changedDuringSave = () => new ConnectionError('Frozen publication changed while it was saved. Retry this publication.', 409, 'publication_snapshot_conflict');

export async function readSnapshot(args: SnapshotContext, publication: SnapshotReference): Promise<any> {
  if (publication?.snapshot_format === 2) return readSnapshotV2(args, publication);
  if (!/^[a-f0-9]{64}$/.test(publication.snapshot_digest) || (publication.snapshot_format !== undefined && publication.snapshot_format !== 1)) throw new ConnectionError('Invalid frozen publication identity', 409, 'publication_snapshot_invalid');
  if (!Number.isSafeInteger(publication.snapshot_chunks) || publication.snapshot_chunks < 1 || publication.snapshot_chunks > LEGACY_SNAPSHOT_CHUNK_LIMIT) throw new ConnectionError('Invalid frozen publication size', 409, 'publication_snapshot_invalid');
  const parts = await mapPublicationParts(Array.from({ length: publication.snapshot_chunks }, (_, i) => i), async i => {
    const chunk = await getStore().getDoc<{ data: string }>(snapshotChunkPath(args, publication, i));
    if (typeof chunk?.data !== 'string') throw new ConnectionError('Frozen publication is incomplete', 409, 'publication_snapshot_incomplete');
    return chunk.data;
  });
  // A large site's snapshot is tens of MB of text, often two bytes a character.
  // Hashing the chunks one by one avoids a UTF-8 copy of the whole text, and
  // releasing them before parsing keeps at most two copies alive at once (the
  // chunks and the joined text, then the joined text and the parsed value).
  if (snapshotDigest(parts) !== publication.snapshot_digest) throw new ConnectionError('Frozen publication failed integrity verification', 409, 'publication_snapshot_integrity');
  const serialized = parts.join('');
  parts.length = 0;
  return JSON.parse(serialized);
}

/**
 * Only the named root fields of a snapshot, verified against the digests recorded when it was saved. Null when the
 * snapshot does not record where they are: read the whole snapshot then.
 */
export async function readSnapshotFields(args: SnapshotContext, publication: SnapshotReference, names: readonly string[]): Promise<Record<string, any> | null> {
  const index = publication.snapshot_fields, format = publication.snapshot_format;
  if (!index || (format !== 1 && format !== 2) || names.some(name => !Object.hasOwn(index, name))) return null;
  const ranges = names.flatMap(name => index[name] ? [{ name, range: index[name] }] : []);
  for (const { range } of ranges) {
    if (![range.chunk, range.chunks, range.offset, range.length].every(Number.isSafeInteger) || range.chunk < 0 || range.chunks < 1 || range.offset < 0 || range.length < 1
      || range.chunk + range.chunks > publication.snapshot_chunks || publication.snapshot_chunks > snapshotChunkLimit(publication)) throw integrityError();
  }
  const indexes = [...new Set(ranges.flatMap(({ range }) => Array.from({ length: range.chunks }, (_, i) => range.chunk + i)))];
  const chunks = new Map(await mapPublicationParts(indexes, async i => {
    const chunk = await getStore().getDoc<{ data: string }>(snapshotChunkPath(args, publication, i));
    if (typeof chunk?.data !== 'string') throw new ConnectionError('Frozen publication is incomplete', 409, 'publication_snapshot_incomplete');
    return [i, chunk.data] as const;
  }));
  const fields: Record<string, any> = {};
  for (const { name, range } of ranges) {
    const parts = Array.from({ length: range.chunks }, (_, i) => chunks.get(range.chunk + i)!);
    if (snapshotDigestOf(parts.map(chunkDigest)) !== range.digest) throw integrityError();
    const text = parts.join('').slice(range.offset, range.offset + range.length);
    try { define(fields, name, format === 1 ? JSON.parse(text) : decodeField(name, text)); } catch { throw integrityError(); }
  }
  return fields;
}

/** Records where the wanted root fields start and end while a snapshot is written. */
class FieldOffsets {
  private readonly found = new Map<string, { start: number; end: number }>();
  private open: string | null = null;
  constructor(private readonly names: readonly string[] = []) {}
  /** The next root field starts at `offset`, which also ends the one before it. */
  begin(name: string | null, offset: number) {
    const range = this.open === null ? undefined : this.found.get(this.open);
    if (range) range.end = offset;
    this.open = name !== null && this.names.includes(name) ? name : null;
    if (this.open !== null) this.found.set(this.open, { start: offset, end: offset });
  }
  index(chunkDigests: string[], chunkLengths: number[]): Pick<SnapshotReference, 'snapshot_fields'> {
    if (!this.names.length) return {};
    const locate = ({ start, end }: { start: number; end: number }): SnapshotFieldRange => {
      let first = 0, before = 0;
      while (before + chunkLengths[first]! <= start) before += chunkLengths[first++]!;
      let last = first, reach = before + chunkLengths[first]!;
      while (reach < end) reach += chunkLengths[++last]!;
      return { chunk: first, chunks: last - first + 1, offset: start - before, length: end - start, digest: snapshotDigestOf(chunkDigests.slice(first, last + 1)) };
    };
    return { snapshot_fields: Object.fromEntries(this.names.map(name => {
      const range = this.found.get(name);
      return [name, range && range.end > range.start ? locate(range) : null];
    })) };
  }
}

/** The same index for format 1, whose text is `JSON.stringify(value)` cut at a fixed length. */
function formatOneFields(value: unknown, serialized: string, names?: readonly string[]): Pick<SnapshotReference, 'snapshot_fields'> {
  if (!names?.length || !isPlainObject(value)) return {};
  const fields = new FieldOffsets(names);
  let offset = 1;
  for (const name of Object.keys(value)) {
    const text = JSON.stringify(value[name]);
    if (text === undefined) continue;
    const start = offset + (offset > 1 ? 1 : 0) + JSON.stringify(name).length + 1;
    fields.begin(name, start);
    offset = start + text.length;
    fields.begin(null, offset);
  }
  if (offset + 1 !== serialized.length) return {};
  const chunks = Array.from({ length: Math.ceil(serialized.length / CHUNK_CHARACTERS) }, (_, i) => serialized.slice(i * CHUNK_CHARACTERS, (i + 1) * CHUNK_CHARACTERS));
  return fields.index(chunks.map(chunkDigest), chunks.map(chunk => chunk.length));
}

/** The value of one root field from its own format 2 records. */
function decodeField(name: string, text: string) {
  const decoder = new SnapshotDecoder();
  decoder.push(`${HEADER}\n["o",null]\n`);
  decoder.push(text);
  decoder.push('["e"]\n');
  const root = decoder.finish() as Record<string, unknown>;
  if (Object.keys(root).length !== 1 || !Object.hasOwn(root, name)) throw new Error('Unexpected snapshot field');
  return root[name];
}

async function readSnapshotV2(args: SnapshotContext, publication: SnapshotReference) {
  if (typeof publication.snapshot_digest !== 'string' || !/^[a-f0-9]{64}$/.test(publication.snapshot_digest)) throw new ConnectionError('Invalid frozen publication identity', 409, 'publication_snapshot_invalid');
  if (!Number.isSafeInteger(publication.snapshot_chunks) || publication.snapshot_chunks < 1 || publication.snapshot_chunks > SNAPSHOT_CHUNK_LIMIT) throw new ConnectionError('Invalid frozen publication size', 409, 'publication_snapshot_invalid');
  const decoder = new SnapshotDecoder(), chunkDigests: string[] = [];
  // Fetch a few chunks at a time and decode them in order, so only those
  // chunks and the decoded value are alive, never the whole text.
  for (let start = 0; start < publication.snapshot_chunks; start += 8) {
    const indexes = Array.from({ length: Math.min(8, publication.snapshot_chunks - start) }, (_, i) => start + i);
    const chunks = await mapPublicationParts(indexes, async i => {
      const chunk = await getStore().getDoc<{ data: string }>(snapshotChunkPath(args, publication, i));
      if (typeof chunk?.data !== 'string') throw new ConnectionError('Frozen publication is incomplete', 409, 'publication_snapshot_incomplete');
      return chunk.data;
    });
    for (let i = 0; i < chunks.length; i++) {
      chunkDigests.push(chunkDigest(chunks[i]));
      try { decoder.push(chunks[i]); } catch { throw integrityError(); }
      chunks[i] = '';
    }
  }
  if (snapshotDigestOf(chunkDigests) !== publication.snapshot_digest) throw integrityError();
  try { return decoder.finish(); } catch { throw integrityError(); }
}

const integrityError = () => new ConnectionError('Frozen publication failed integrity verification', 409, 'publication_snapshot_integrity');

/**
 * The digest of the joined chunks, as `digest(parts.join(''))`. saveSnapshot
 * cuts at UTF-16 code units, so a chunk may end inside a surrogate pair; that
 * half is carried to the next chunk instead of being hashed on its own.
 * Used by format 1.
 */
export function snapshotDigest(parts: string[]) {
  const hash = createHash('sha256');
  let carry = '';
  for (const part of parts) {
    let text = carry + part;
    const last = text.charCodeAt(text.length - 1);
    carry = last >= 0xd800 && last <= 0xdbff ? text.slice(-1) : '';
    if (carry) text = text.slice(0, -1);
    hash.update(text, 'utf8');
  }
  if (carry) hash.update(carry, 'utf8');
  return hash.digest('hex');
}

const chunkDigest = (chunk: string) => digest(chunk) as string;
const snapshotDigestOf = (chunkDigests: string[]) => digest(`typeroll_snapshot 2\n${chunkDigests.join('\n')}`) as string;

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return (prototype === Object.prototype || prototype === null) && typeof (value as { toJSON?: unknown }).toJSON !== 'function';
};
const isPlainArray = (value: unknown): value is unknown[] => Array.isArray(value) && typeof (value as { toJSON?: unknown }).toJSON !== 'function';
/** An array entry as `JSON.stringify` writes it inside the array. */
const entryJson = (value: unknown) => JSON.stringify(value) ?? 'null';

/**
 * Arrays stored once and referenced by path: `media_manifest.entries` and
 * `media` when their content is equal (compared entry by entry, not by
 * identity). The one that comes first in key order is stored.
 */
function sharedArrays(value: unknown): Map<string, string[]> {
  const shared = new Map<string, string[]>();
  if (!isPlainObject(value) || !isPlainObject(value.media_manifest)) return shared;
  const media = value.media, entries = value.media_manifest.entries;
  if (!isPlainArray(media) || !isPlainArray(entries) || !Object.hasOwn(value.media_manifest, 'entries')) return shared;
  if (media !== entries) {
    if (media.length !== entries.length) return shared;
    for (let i = 0; i < media.length; i++) if (entryJson(media[i]) !== entryJson(entries[i])) return shared;
  }
  const keys = Object.keys(value);
  if (keys.indexOf('media') < keys.indexOf('media_manifest')) shared.set(pathKey(['media_manifest', 'entries']), ['media']);
  else shared.set(pathKey(['media']), ['media_manifest', 'entries']);
  return shared;
}
const pathKey = (path: string[]) => JSON.stringify(path);

/** `beginField` is called before the records of each root field, and with null after the last one. */
function* snapshotLines(value: unknown, shared: Map<string, string[]>, beginField: (name: string | null) => void): Generator<string> {
  yield HEADER;
  if (isPlainObject(value)) { yield* objectLines(value, 'null', [], shared, beginField); return; }
  const text = JSON.stringify(value);
  if (text === undefined) throw new TypeError('A frozen publication must be JSON');
  yield `["v",null,${text}]`;
}

function* objectLines(object: Record<string, unknown>, key: string, path: string[], shared: Map<string, string[]>, beginField?: (name: string | null) => void): Generator<string> {
  yield `["o",${key}]`;
  for (const name of Object.keys(object)) {
    const member = object[name], memberPath = [...path, name], memberKey = JSON.stringify(name);
    const target = shared.get(pathKey(memberPath));
    beginField?.(name);
    if (target) yield `["r",${memberKey},${JSON.stringify(target)}]`;
    else if (memberPath.length <= 1 && isPlainObject(member)) yield* objectLines(member, memberKey, memberPath, shared);
    else if (memberPath.length <= 2 && isPlainArray(member)) {
      yield `["a",${memberKey},${member.length}]`;
      for (let i = 0; i < member.length; i++) yield entryJson(member[i]);
    } else {
      const text = JSON.stringify(member);
      // JSON.stringify leaves out members it cannot write (undefined, functions).
      if (text !== undefined) yield `["v",${memberKey},${text}]`;
    }
  }
  beginField?.(null);
  yield '["e"]';
}

/** The record stream cut into chunks; a chunk never ends inside a surrogate pair. */
function* snapshotChunks(value: unknown, shared: Map<string, string[]>, fields?: FieldOffsets): Generator<string> {
  let parts: string[] = [], length = 0, written = 0;
  for (const line of snapshotLines(value, shared, name => fields?.begin(name, written))) {
    parts.push(line, '\n');
    written += line.length + 1;
    length += line.length + 1;
    if (length < CHUNK_CHARACTERS) continue;
    const text = parts.join('');
    let position = 0;
    while (text.length - position >= CHUNK_CHARACTERS) {
      let end = position + CHUNK_CHARACTERS;
      const last = text.charCodeAt(end - 1);
      if (last >= 0xd800 && last <= 0xdbff) end--;
      yield text.slice(position, end);
      position = end;
    }
    const rest = text.slice(position);
    parts = rest ? [rest] : [];
    length = rest.length;
  }
  if (length) yield parts.join('');
}

type Frame = { kind: 'object'; target: Record<string, unknown> } | { kind: 'array'; target: unknown[]; remaining: number };

/** Rebuilds a format 2 value from its chunks in order. Throws on any malformed record. */
class SnapshotDecoder {
  private pending: string[] = [];
  private header = false;
  private rootSet = false;
  private root: unknown;
  private stack: Frame[] = [];
  private references: { target: Record<string, unknown>; key: string; path: string[] }[] = [];

  push(data: string) {
    let start = 0, newline = data.indexOf('\n');
    while (newline !== -1) {
      const line = this.pending.length ? this.pending.join('') + data.slice(start, newline) : data.slice(start, newline);
      this.pending = [];
      this.line(line);
      start = newline + 1;
      newline = data.indexOf('\n', start);
    }
    if (start < data.length) this.pending.push(data.slice(start));
  }

  finish() {
    if (this.pending.length || !this.header || !this.rootSet || this.stack.length) throw new Error('Incomplete snapshot stream');
    const resolved = this.references.map(({ path }) => {
      let node: unknown = this.root;
      for (const name of path) {
        if (!node || typeof node !== 'object' || !Object.hasOwn(node, name)) throw new Error('Missing shared array');
        node = (node as Record<string, unknown>)[name];
      }
      if (!Array.isArray(node)) throw new Error('Shared value is not an array');
      return node;
    });
    // A shallow copy, so code that reorders or extends one list does not change the other, as before format 2.
    this.references.forEach(({ target, key }, index) => define(target, key, resolved[index].slice()));
    return this.root;
  }

  private line(text: string) {
    const record = JSON.parse(text);
    if (!this.header) {
      if (text !== HEADER) throw new Error('Unknown snapshot stream');
      this.header = true;
      return;
    }
    const top = this.stack[this.stack.length - 1];
    if (top?.kind === 'array') {
      top.target.push(record);
      if (--top.remaining === 0) this.stack.pop();
      return;
    }
    if (!Array.isArray(record) || typeof record[0] !== 'string') throw new Error('Invalid snapshot record');
    const [tag, key] = record;
    if (tag === 'e') {
      if (record.length !== 1 || top?.kind !== 'object') throw new Error('Unexpected end record');
      this.stack.pop();
      return;
    }
    const parent = top?.target, atRoot = !parent;
    if (atRoot ? this.rootSet || key !== null : typeof key !== 'string') throw new Error('Invalid snapshot member');
    const set = (value: unknown) => {
      if (!parent) { this.root = value; this.rootSet = true; return; }
      if (Object.hasOwn(parent, key)) throw new Error('Duplicate snapshot member');
      define(parent, key, value);
    };
    if (tag === 'v' && record.length === 3) set(record[2]);
    else if (tag === 'o' && record.length === 2) {
      const object: Record<string, unknown> = {};
      set(object);
      this.stack.push({ kind: 'object', target: object });
    } else if (tag === 'a' && record.length === 3 && Number.isSafeInteger(record[2]) && record[2] >= 0) {
      const array: unknown[] = [];
      set(array);
      if (record[2] > 0) this.stack.push({ kind: 'array', target: array, remaining: record[2] });
    } else if (tag === 'r' && record.length === 3 && parent && Array.isArray(record[2]) && record[2].length && record[2].every((name: unknown) => typeof name === 'string')) {
      // Keeps the member's position in key order; the array is set in finish().
      set(null);
      this.references.push({ target: parent, key, path: record[2] });
    } else throw new Error('Invalid snapshot record');
  }
}

/** Sets an own property like JSON.parse does, also for a key such as `__proto__`. */
const define = (target: Record<string, unknown>, key: string, value: unknown) =>
  Object.defineProperty(target, key, { value, writable: true, enumerable: true, configurable: true });
