import { createHash } from 'node:crypto';
import { encodeSourcePart, encodeSourceIndex, sha256, MAX_LARGE_SOURCE_BYTES, MAX_LARGE_SOURCE_FILES, MAX_SOURCE_PARTS, type SourcePart } from './contract.mjs';
import { ConnectionError } from '../publishing/connections';

/**
 * Grouping of a parts source (contract.mjs, `source_parts`). Files are grouped
 * in source order. A part closes after a file whose name hashes to a boundary
 * once it holds PART_MIN_CHARACTERS, at PART_TARGET_CHARACTERS, or before a file
 * would take it past PART_MAX_CHARACTERS: a boundary depends on the names, not
 * the position, so an edited or added page changes its own part and the
 * grouping meets the previous one again at the next boundary. Unchanged parts
 * keep their digest and are not written again.
 */
const PART_MIN_CHARACTERS = 256 * 1024;
const PART_TARGET_CHARACTERS = 4 * 1024 * 1024;
const PART_MAX_CHARACTERS = 8 * 1024 * 1024;
const boundary = (name: string) => createHash('sha256').update(name).digest()[0] < 32;
const mib = (bytes: number) => (bytes / 1024 / 1024).toFixed(1);

export interface SourcePartsResult {
  /** The index bytes; their SHA-256 is the source's `source_sha256`. */
  index: Buffer; sha256: string;
  files: number; bytes: number; parts: number;
  /** Parts stored by this call, and parts an earlier source already stored. */
  written: number; reused: number;
  /** SHA-256 of every file's UTF-8 text, by name (the publication manifest is made from them). */
  digests: Map<string, string>;
}

/**
 * Write a build source as parts, one group at a time: at most `concurrency`
 * parts are held while they are stored. `trailer` adds the files made from all
 * the others' digests (the publication manifest) at the end.
 * `put` stores one part under its digest and says whether it was already there.
 */
export async function writeSourceParts(entries: Iterable<[string, string]>, put: (digest: string, bytes: Buffer) => Promise<'written' | 'reused'>,
  { trailer = () => [], concurrency = 4 }: { trailer?: (digests: Map<string, string>) => Array<[string, string]>; concurrency?: number } = {}): Promise<SourcePartsResult> {
  const digests = new Map<string, string>(), parts: SourcePart[] = [];
  const pending = new Set<Promise<void>>();
  let group: Array<[string, string]> = [], characters = 0, bytes = 0, written = 0, reused = 0, failure: unknown;
  const tooLarge = (message: string, details: Record<string, unknown>) => new ConnectionError(message, 409, 'build_source_too_large', details);
  const store = async (digest: string, part: Buffer) => {
    try { if (await put(digest, part) === 'written') written++; else reused++; }
    catch (error) { failure ??= error; }
  };
  const flush = async () => {
    if (!group.length) return;
    let part: Buffer;
    try { part = encodeSourcePart(group); }
    catch (error: any) {
      if (error?.code !== 'build_source_too_large') throw error;
      throw tooLarge(`The file ${error.file} makes a build source part of ${mib(error.bytes)} MiB, over the ${mib(error.limit)} MiB limit of one file. Remove unused pages, media or variants and publish again.`,
        { file: error.file, source_bytes: error.bytes, limit_bytes: error.limit });
    }
    const digest = sha256(part);
    parts.push({ sha256: digest, bytes: part.length, files: group.map(([name]) => name) });
    bytes += part.length;
    if (parts.length > MAX_SOURCE_PARTS || bytes > MAX_LARGE_SOURCE_BYTES) throw tooLarge(`The publication source is over ${mib(MAX_LARGE_SOURCE_BYTES)} MiB, the build limit. Remove unused media or variants and publish again.`,
      { source_bytes: bytes, limit_bytes: MAX_LARGE_SOURCE_BYTES });
    group = []; characters = 0;
    const task = store(digest, part).finally(() => pending.delete(task));
    pending.add(task);
    if (pending.size >= concurrency) await Promise.race(pending);
    if (failure) throw failure;
  };
  const add = async (name: string, text: string) => {
    if (digests.has(name)) throw new Error(`Duplicate build source file: ${name}`);
    if (digests.size >= MAX_LARGE_SOURCE_FILES) throw tooLarge(`The publication source has over ${MAX_LARGE_SOURCE_FILES.toLocaleString('en-US')} files, the build limit. Remove unused pages, media or variants and publish again.`,
      { source_files: digests.size + 1, limit_files: MAX_LARGE_SOURCE_FILES });
    digests.set(name, createHash('sha256').update(text).digest('hex'));
    if (group.length && characters + text.length > PART_MAX_CHARACTERS) await flush();
    group.push([name, text]); characters += text.length;
    if (characters >= PART_TARGET_CHARACTERS || (characters >= PART_MIN_CHARACTERS && boundary(name))) await flush();
  };
  try {
    for (const [name, text] of entries) await add(name, text);
    for (const [name, text] of trailer(digests)) await add(name, text);
    await flush();
  } finally { await Promise.all(pending); }
  if (failure) throw failure;
  const index = encodeSourceIndex(parts);
  return { index, sha256: sha256(index), files: digests.size, bytes, parts: parts.length, written, reused, digests };
}
