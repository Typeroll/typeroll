// Batch deletion: the platform's standard for removing stored objects.
//
// Cleanup collects keys (from records, or by listing a prefix) and removes
// them with S3 DeleteObjects, up to 1000 keys per request, instead of one
// DeleteObject request per file. One site's media easily runs to thousands of
// objects (each image has a dozen published variants and receipts); removing
// them one request at a time made a purge slow enough to time out and kept the
// per-call record budget small.
//
// - Keys are deleted per (client, bucket): callers group them by where they
//   live. A request answers per key: `Errors` are kept as failures with their
//   S3 code, everything else in the request counts as deleted (S3 and R2
//   answer a missing key as deleted, so a retry is harmless).
// - A store that does not implement DeleteObjects (HTTP 501, NotImplemented,
//   or 405 MethodNotAllowed: some S3-compatible stores used for self-hosting)
//   falls back to one DeleteObject per key with bounded concurrency, for that
//   request and every later one of the call.
// - A key XML cannot carry (a control character) is deleted on its own.
// - A request answer must be a DeleteResult; an error naming a key the
//   request did not carry fails the whole request, since it cannot be told
//   which key it meant.
// - `sweepPrefix` lists a prefix and batch-deletes what it finds. It refuses a
//   prefix that is empty, does not end in "/", has fewer than two segments or
//   a dot segment, and it refuses the whole page (deleting nothing of it) when
//   storage lists a key outside the prefix. It reports the prefix empty only
//   after a final listing finds nothing there. Callers that sweep a site's
//   media check its exact shape first (lib/media/site-media-sweep.ts).
// - An installation that holds scheduled work (TYPEROLL_SCHEDULED_WORK=hold:
//   a replacement being restored, such as Typeroll Cloud's account rehearsal
//   on a copy of production data) deletes nothing through these helpers: it
//   may hold another installation's storage credentials and buckets.

import { mapPublicationParts } from '../publishing/parallel';
import { DELETE_OBJECTS_MAX_KEYS, DeleteObjectCommand, DeleteObjectsCommand, ListObjectsV2Command, S3ServiceError, xmlSafeKey } from './s3';
import type { DeleteObjectsOutput, ListObjectsV2Output } from './s3';

/** The part of S3Client the batch helpers use; test doubles implement just this. */
export interface BatchDeleteClient {
  send(command: DeleteObjectsCommand | DeleteObjectCommand | ListObjectsV2Command, options?: { abortSignal?: AbortSignal }): Promise<unknown>;
}

export interface BatchDeleteFailure { key: string; code: string; reason: string }

export interface BatchDeleteResult {
  deleted: string[];
  failed: BatchDeleteFailure[];
  /** Storage requests made (DeleteObjects and single deletes). */
  requests: number;
  /** `single` when storage did not implement DeleteObjects and every key went on its own. */
  method: 'batch' | 'single' | 'none';
}

/** Why this installation must not delete stored objects now, or null when it may. */
export function storageDeletesHeld(): string | null {
  return process.env.TYPEROLL_SCHEDULED_WORK === 'hold'
    ? 'This installation holds scheduled work (TYPEROLL_SCHEDULED_WORK=hold, a replacement being restored), so it deletes no stored objects: its data and storage may belong to another installation.'
    : null;
}

/** Single deletes in flight when storage does not implement DeleteObjects. */
const SINGLE_DELETE_CONCURRENCY = 4;

const errorCode = (error: unknown) => error instanceof S3ServiceError ? error.name : error instanceof Error && error.name !== 'Error' ? error.name : 'RequestFailed';
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);

/** Whether a DeleteObjects answer means "not supported here" rather than a failure of these keys. */
export function deleteObjectsUnsupported(error: unknown): boolean {
  if (!(error instanceof S3ServiceError)) return false;
  const status = error.$metadata.httpStatusCode;
  return status === 501 || status === 405 || error.name === 'NotImplemented' || error.name === 'MethodNotAllowed';
}

/**
 * Delete `keys` from `bucket`, at most 1000 per DeleteObjects request.
 * Never throws for storage answers: every key ends up in `deleted` or `failed`.
 */
export async function deleteKeys(client: BatchDeleteClient, bucket: string, keys: Iterable<string>, options: { abortSignal?: AbortSignal } = {}): Promise<BatchDeleteResult> {
  const unique = [...new Set([...keys].filter(key => typeof key === 'string' && key.length > 0))];
  const held = storageDeletesHeld();
  if (held) return { deleted: [], failed: unique.map(key => ({ key, code: 'StorageDeletesHeld', reason: held })), requests: 0, method: 'none' };
  const result: BatchDeleteResult = { deleted: [], failed: [], requests: 0, method: unique.length ? 'batch' : 'none' };
  const single = async (list: string[]) => {
    await mapPublicationParts(list, async key => {
      result.requests++;
      try { await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }), options); result.deleted.push(key); }
      catch (error) { result.failed.push({ key, code: errorCode(error), reason: errorText(error) }); }
    }, SINGLE_DELETE_CONCURRENCY);
  };
  const batchable = unique.filter(xmlSafeKey);
  const alone = unique.filter(key => !xmlSafeKey(key));
  for (let start = 0; start < batchable.length; start += DELETE_OBJECTS_MAX_KEYS) {
    const chunk = batchable.slice(start, start + DELETE_OBJECTS_MAX_KEYS);
    if (result.method === 'single') { await single(chunk); continue; }
    result.requests++;
    let answer: DeleteObjectsOutput | undefined;
    try {
      answer = await client.send(new DeleteObjectsCommand({ Bucket: bucket, Delete: { Objects: chunk.map(Key => ({ Key })), Quiet: true } }), options) as DeleteObjectsOutput | undefined;
    } catch (error) {
      if (deleteObjectsUnsupported(error)) {
        result.method = 'single';
        await single(chunk);
        continue;
      }
      for (const key of chunk) result.failed.push({ key, code: errorCode(error), reason: errorText(error) });
      continue;
    }
    const inChunk = new Set(chunk);
    const errors = new Map<string, BatchDeleteFailure>();
    const stray = (answer?.Errors ?? []).find(entry => !inChunk.has(entry.Key));
    if (!answer || stray) {
      // No answer, or an error for a key this request did not name: which key failed is unknown, so none counts as deleted.
      const code = stray?.Code || 'InvalidDeleteResult';
      const reason = stray ? `Storage reported an error for "${stray.Key}", a key this request did not name (${stray.Message || stray.Code || 'no message'}), so it is not known which keys were deleted.` : 'Storage gave no DeleteResult.';
      for (const key of chunk) result.failed.push({ key, code, reason });
      continue;
    }
    for (const entry of answer.Errors ?? []) {
      errors.set(entry.Key, { key: entry.Key, code: entry.Code || 'InternalError', reason: entry.Message || entry.Code || 'Storage did not delete this key' });
    }
    for (const key of chunk) {
      const failure = errors.get(key);
      if (failure) result.failed.push(failure);
      else result.deleted.push(key);
    }
  }
  if (alone.length) await single(alone);
  return result;
}

/** Why a prefix may not be swept, or null when it may. */
export function sweepPrefixRefusal(prefix: unknown): string | null {
  if (typeof prefix !== 'string' || !prefix) return 'The prefix is empty.';
  if (!prefix.endsWith('/')) return `The prefix "${prefix}" does not end in "/".`;
  if (prefix.startsWith('/')) return `The prefix "${prefix}" starts with "/".`;
  const segments = prefix.slice(0, -1).split('/');
  if (segments.some(segment => !segment || segment === '.' || segment === '..')) return `The prefix "${prefix}" has an empty or dot segment.`;
  if (segments.length < 2) return `The prefix "${prefix}" is too short to sweep: name at least two segments.`;
  return null;
}

export class SweepRefused extends Error {
  constructor(message: string) { super(message); this.name = 'SweepRefused'; }
}

export interface SweepResult extends BatchDeleteResult {
  /** Keys listed under the prefix in this call. */
  listed: number;
  /** True when the listing went on beyond `maxKeys`: sweep again to continue. */
  truncated: boolean;
  /** True only when a final listing after the deletes found nothing under the prefix. */
  empty: boolean;
}

/**
 * List `prefix` in `bucket` (ListObjectsV2, 1000 keys per page) and delete
 * what is there in batches, at most `maxKeys` keys per call. A key outside
 * the prefix stops the sweep before that page is deleted (SweepRefused).
 */
export async function sweepPrefix(client: BatchDeleteClient, bucket: string, prefix: string, options: { maxKeys?: number; abortSignal?: AbortSignal } = {}): Promise<SweepResult> {
  const refusal = sweepPrefixRefusal(prefix) ?? storageDeletesHeld();
  if (refusal) throw new SweepRefused(refusal);
  const maxKeys = Math.max(1, options.maxKeys ?? DELETE_OBJECTS_MAX_KEYS);
  const result: SweepResult = { deleted: [], failed: [], requests: 0, method: 'none', listed: 0, truncated: false, empty: false };
  const outsideOf = (keys: unknown[]) => keys.find(key => typeof key !== 'string' || !key.startsWith(prefix));
  let token: string | undefined;
  for (;;) {
    const room = maxKeys - result.listed;
    if (room <= 0) { result.truncated = true; break; }
    const page = await client.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, MaxKeys: Math.min(DELETE_OBJECTS_MAX_KEYS, room), ...(token ? { ContinuationToken: token } : {}) }), options) as ListObjectsV2Output;
    result.requests++;
    const keys = (page.Contents ?? []).map(entry => entry.Key);
    const outside = outsideOf(keys);
    if (outside !== undefined) throw new SweepRefused(`Storage listed "${outside}" for the prefix "${prefix}"; nothing of that listing was deleted.`);
    result.listed += keys.length;
    if (keys.length) {
      const removed = await deleteKeys(client, bucket, keys, options);
      result.deleted.push(...removed.deleted);
      result.failed.push(...removed.failed);
      result.requests += removed.requests;
      if (result.method !== 'single') result.method = removed.method === 'none' ? result.method : removed.method;
    }
    token = page.IsTruncated ? page.NextContinuationToken : undefined;
    if (!token) break;
  }
  if (!result.truncated && !result.failed.length) {
    // The listing ended and every delete was answered: list once more, so
    // "empty" means storage shows nothing there now, not that the deletes said so.
    const check = await client.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, MaxKeys: 1 }), options) as ListObjectsV2Output;
    result.requests++;
    const keys = (check.Contents ?? []).map(entry => entry.Key);
    const outside = outsideOf(keys);
    if (outside !== undefined) throw new SweepRefused(`Storage listed "${outside}" for the prefix "${prefix}".`);
    result.empty = keys.length === 0;
  }
  return result;
}

/** Every key under `prefix` (ListObjectsV2, followed through continuation tokens), at most `maxPages` pages. */
export async function listKeys(client: BatchDeleteClient, bucket: string, prefix: string, options: { maxPages?: number; abortSignal?: AbortSignal } = {}): Promise<string[]> {
  const maxPages = options.maxPages ?? 20;
  const keys: string[] = [];
  let token: string | undefined;
  for (let page = 0; page < maxPages; page++) {
    const answer = await client.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, ...(token ? { ContinuationToken: token } : {}) }), options) as ListObjectsV2Output;
    keys.push(...(answer.Contents ?? []).map(entry => entry.Key));
    token = answer.IsTruncated ? answer.NextContinuationToken : undefined;
    if (!token) return keys;
  }
  throw new Error(`Listing ${prefix} returned more than ${maxPages} pages`);
}
