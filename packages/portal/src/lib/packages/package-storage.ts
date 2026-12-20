// Package files in private storage, written and read in chunks.
//
// A package can be larger than the memory of one request (a Worker isolate
// has about 128 MB), so an uploaded package is written to private storage as
// it arrives, and an exported one as it is generated. Neither is ever held
// whole: the bytes go out in fixed-size chunks and are read back by range.
//
// The bytes go where the Fonts library keeps its files (font-storage.ts):
// the organization's own R2 bucket once it is media ready, else the
// platform's private bucket (R2_PRIVATE_BUCKET), else, on a portal without
// either (self-hosting without R2, local development, the E2E Worker), the
// datastore, as base64 documents beneath a record. Each chunk is its own R2
// object (`<key>/<index>`) or document (`<record>/bytes/<index>`), so a
// stream of unknown length needs no multipart upload and every storage
// backend works the same way.
//
// Reading keeps one window of at most READ_AHEAD_BYTES (R2) or one chunk
// (datastore) in memory: a zip is read mostly front to back, so most small
// reads are served from it.

import { fallBack, ignoreError } from '../runtime/error-log';
import { createHash, randomUUID } from 'node:crypto';
import { GetObjectCommand, PutObjectCommand } from '../net/s3';
import { getStore } from '../datastore';
import { fontStorageDestination, type FontStorage } from '../fonts/font-storage';
import { storageClient } from '../publishing/media-storage';
import type { ByteSink, ByteSource } from './zip-io';

/** Bytes per R2 chunk object: also the most an upload buffers before writing. */
export const R2_CHUNK_BYTES = 8 * 1024 * 1024;
/** Raw bytes per datastore chunk: about 1 MB as base64, under the store's document limit. */
export const DATASTORE_CHUNK_BYTES = 768 * 1024;
/** Bytes one ranged R2 read fetches at least, kept for the reads that follow. */
export const READ_AHEAD_BYTES = 4 * 1024 * 1024;
const TIMEOUT_MS = 60_000;

/** A stored file of chunks. */
export interface ChunkedFile {
  storage: FontStorage;
  /** R2: chunk i is the object `<key>/<i>`. */
  key: string;
  /** The datastore record beneath which datastore chunks live (`<record>/bytes/<i>`). */
  record: string;
  chunk_bytes: number;
  chunks: number;
  bytes: number;
  sha256: string;
}

const chunkName = (index: number) => String(index).padStart(4, '0');
const chunkKey = (file: Pick<ChunkedFile, 'key'>, index: number) => `${file.key}/${chunkName(index)}`;
const chunkDoc = (file: Pick<ChunkedFile, 'record'>, index: number) => `${file.record}/bytes/${chunkName(index)}`;

/** Where new chunks go for an organization. */
export const chunkedDestination = (orgId: string): Promise<FontStorage> => fontStorageDestination(orgId);

export interface ChunkedWriter extends ByteSink {
  /** Bytes written so far. */
  readonly bytes: number;
  /** Write what is buffered and describe the stored file. */
  close(): Promise<ChunkedFile>;
  /** Remove every chunk written so far. Best effort. */
  abort(): Promise<void>;
}

/**
 * Write a file in chunks. `maxBytes` is enforced on every write: the write
 * that passes it throws `tooLarge()` (the caller aborts). `onChunk` runs after
 * each stored chunk with the count so far, so a record can say what to remove
 * if the request ends early.
 */
export function writeChunkedFile(orgId: string, target: { storage: FontStorage; key: string; record: string }, options: {
  maxBytes: number;
  tooLarge: () => Error;
  contentType?: string;
  onChunk?: (chunks: number) => Promise<void>;
}): ChunkedWriter {
  const { storage } = target;
  const chunkBytes = storage.provider === 'datastore' ? DATASTORE_CHUNK_BYTES : R2_CHUNK_BYTES;
  const hash = createHash('sha256');
  let buffer: Uint8Array | null = new Uint8Array(chunkBytes);
  let filled = 0, total = 0, chunks = 0, closed = false;

  const flush = async () => {
    if (!filled) return;
    const part = buffer!.subarray(0, filled);
    if (storage.provider === 'datastore') {
      await getStore().setDoc(chunkDoc(target, chunks), { index: chunks, data: Buffer.from(part).toString('base64') });
    } else {
      const r2 = await storageClient(orgId, storage);
      try {
        await r2.send(new PutObjectCommand({
          Bucket: storage.bucket, Key: chunkKey(target, chunks), Body: part, ContentLength: part.byteLength,
          ContentType: options.contentType ?? 'application/octet-stream', CacheControl: 'private, no-store',
        }), { abortSignal: AbortSignal.timeout(TIMEOUT_MS) });
      } finally { r2.destroy(); }
    }
    chunks++;
    filled = 0;
    await options.onChunk?.(chunks);
  };

  return {
    get bytes() { return total; },
    async write(chunk) {
      if (closed) throw new Error('The file is closed');
      if (total + chunk.byteLength > options.maxBytes) throw options.tooLarge();
      total += chunk.byteLength;
      hash.update(chunk);
      for (let offset = 0; offset < chunk.byteLength;) {
        const take = Math.min(chunkBytes - filled, chunk.byteLength - offset);
        buffer!.set(chunk.subarray(offset, offset + take), filled);
        filled += take;
        offset += take;
        if (filled === chunkBytes) await flush();
      }
    },
    async close() {
      if (closed) throw new Error('The file is closed');
      await flush();
      closed = true;
      buffer = null;
      return { storage, key: target.key, record: target.record, chunk_bytes: chunkBytes, chunks, bytes: total, sha256: hash.digest('hex') };
    },
    async abort() {
      closed = true;
      buffer = null;
      await deleteChunkedFile(orgId, { storage, key: target.key, record: target.record, chunks: chunks + 1 }).catch(ignoreError('package-storage/abort/deleteChunkedFile'));
    },
  };
}

/** Remove a file's chunks (R2 objects; datastore chunks go with the record's tree, which this removes too). */
export async function deleteChunkedFile(orgId: string, file: Pick<ChunkedFile, 'storage' | 'key' | 'record' | 'chunks'>): Promise<void> {
  const { storage } = file;
  if (storage.provider !== 'datastore') {
    const r2 = await storageClient(orgId, storage).catch(fallBack('package-storage/deleteChunkedFile/storageClient', null));
    if (r2) {
      try {
        // Batch deletion (DeleteObjects, 1000 chunks per request); best effort, as before.
        const { deleteKeys } = await import('../net/s3-batch');
        await deleteKeys(r2, storage.bucket, Array.from({ length: file.chunks }, (_, index) => chunkKey(file, index)), { abortSignal: AbortSignal.timeout(TIMEOUT_MS) }).catch(() => undefined);
      } finally { r2.destroy(); }
    }
  }
  await getStore().deleteTree(file.record);
}

async function readR2Range(orgId: string, file: ChunkedFile, index: number, start: number, end: number): Promise<Uint8Array> {
  const storage = file.storage as Exclude<FontStorage, { provider: 'datastore' }>;
  const r2 = await storageClient(orgId, storage);
  try {
    const object = await r2.send(new GetObjectCommand({ Bucket: storage.bucket, Key: chunkKey(file, index), Range: `bytes=${start}-${end - 1}` }), { abortSignal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!object.Body) throw new Error('A stored package chunk is missing');
    const bytes = await object.Body.transformToByteArray();
    if (bytes.byteLength === end - start) return bytes;
    // A store that ignores Range answers the whole chunk.
    if (bytes.byteLength === chunkLength(file, index)) return bytes.subarray(start, end);
    throw new Error('A stored package chunk has an unexpected size');
  } finally { r2.destroy(); }
}

async function readDatastoreChunk(file: ChunkedFile, index: number): Promise<Uint8Array> {
  const doc = await getStore().getDoc<{ index: number; data: string }>(chunkDoc(file, index));
  if (!doc || doc.index !== index || typeof doc.data !== 'string') throw new Error('A stored package chunk is missing');
  const decoded = Buffer.from(doc.data, 'base64');
  const bytes = new Uint8Array(decoded.buffer, decoded.byteOffset, decoded.byteLength);
  if (bytes.byteLength !== chunkLength(file, index)) throw new Error('A stored package chunk has an unexpected size');
  return bytes;
}

const chunkLength = (file: ChunkedFile, index: number) => Math.min(file.chunk_bytes, file.bytes - index * file.chunk_bytes);

/**
 * Random access to a stored file. One window is kept: the last R2 range
 * read (at least READ_AHEAD_BYTES, within one chunk) or the last datastore
 * chunk. `stats` counts storage reads, for tests and logs.
 */
export function openChunkedFile(orgId: string, file: ChunkedFile): ByteSource & { stats: { reads: number; windowBytes: number } } {
  let window: { index: number; start: number; bytes: Uint8Array } | null = null;
  const stats = { reads: 0, windowBytes: 0 };
  const piece = async (index: number, start: number, length: number): Promise<Uint8Array> => {
    if (window && window.index === index && start >= window.start && start + length <= window.start + window.bytes.byteLength) {
      return window.bytes.subarray(start - window.start, start - window.start + length);
    }
    window = null;
    stats.reads++;
    if (file.storage.provider === 'datastore') {
      window = { index, start: 0, bytes: await readDatastoreChunk(file, index) };
    } else {
      const end = Math.min(chunkLength(file, index), start + Math.max(length, READ_AHEAD_BYTES));
      window = { index, start, bytes: await readR2Range(orgId, file, index, start, end) };
    }
    stats.windowBytes = Math.max(stats.windowBytes, window.bytes.byteLength);
    return window.bytes.subarray(start - window.start, start - window.start + length);
  };
  return {
    size: file.bytes,
    stats,
    async read(offset, length) {
      if (offset < 0 || length < 0 || offset + length > file.bytes) throw new Error(`read past the end (${offset}+${length} of ${file.bytes})`);
      const first = Math.floor(offset / file.chunk_bytes);
      const last = Math.floor((offset + Math.max(length, 1) - 1) / file.chunk_bytes);
      if (length === 0) return new Uint8Array(0);
      if (first === last) return piece(first, offset - first * file.chunk_bytes, length);
      const out = new Uint8Array(length);
      let at = 0;
      for (let index = first; index <= last; index++) {
        const start = index === first ? offset - first * file.chunk_bytes : 0;
        const take = Math.min(chunkLength(file, index) - start, length - at);
        out.set(await piece(index, start, take), at);
        at += take;
      }
      return out;
    },
  };
}

/** The stored file as a stream, chunk by chunk; `done` runs after the last byte (best effort). */
export function chunkedFileStream(orgId: string, file: ChunkedFile, done?: () => Promise<void>): ReadableStream<Uint8Array> {
  let index = 0;
  let current: ReadableStreamDefaultReader<Uint8Array> | null = null;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      for (;;) {
        if (current) {
          const { done: finished, value } = await current.read();
          if (!finished) { controller.enqueue(value); return; }
          current = null;
          index++;
        }
        if (index >= file.chunks) {
          // Every byte is queued; remove the file before the reader sees the end.
          await done?.().catch(ignoreError('package-storage/pull/done'));
          controller.close();
          return;
        }
        if (file.storage.provider === 'datastore') {
          controller.enqueue(await readDatastoreChunk(file, index));
          index++;
          return;
        }
        const storage = file.storage;
        const r2 = await storageClient(orgId, storage);
        try {
          const object = await r2.send(new GetObjectCommand({ Bucket: storage.bucket, Key: chunkKey(file, index) }), { abortSignal: AbortSignal.timeout(TIMEOUT_MS) });
          if (!object.Body) throw new Error('A stored package chunk is missing');
          if (typeof (object.Body as ReadableStream<Uint8Array>).getReader === 'function') current = (object.Body as ReadableStream<Uint8Array>).getReader();
          else { controller.enqueue(await object.Body.transformToByteArray()); index++; return; }
        } finally { r2.destroy(); }
      }
    },
    async cancel() { await current?.cancel().catch(() => undefined); },
  });
}

// ── Uploaded packages ─────────────────────────────────────────────────────

/** How long a staged upload may stay if its request ended without removing it. */
export const STAGED_PACKAGE_TTL_MS = 60 * 60 * 1000;

interface StagedRecord {
  storage: FontStorage;
  key: string;
  chunks: number;
  created_at: string;
  expires_at: string;
}

const uploadsPath = (orgId: string) => `organizations/${orgId}/package_uploads`;

/** A package written to private storage for the length of one request. */
export interface StagedPackage {
  source: ByteSource;
  bytes: number;
  sha256: string;
  /** Remove the stored chunks. Safe to call more than once. */
  discard(): Promise<void>;
}

/** Remove staged uploads of the organization whose request ended without removing them. Best effort. */
async function sweepStagedPackages(orgId: string, now = Date.now()): Promise<void> {
  const records = await getStore().listDocs<StagedRecord>(uploadsPath(orgId)).catch(fallBack('package-storage/sweepStagedPackages/listDocs', []));
  for (const record of records) {
    if (Date.parse(record.expires_at) >= now) continue;
    await deleteChunkedFile(orgId, { storage: record.storage, key: record.key, record: `${uploadsPath(orgId)}/${record.id}`, chunks: record.chunks + 1 }).catch(ignoreError('package-storage/sweepStagedPackages/deleteChunkedFile'));
  }
}

export interface PackageUploadWriter extends ByteSink {
  readonly bytes: number;
  close(): Promise<StagedPackage>;
  abort(): Promise<void>;
}

/**
 * Start writing an uploaded package to private storage. A record with an
 * expiry is written first, so chunks left by a request that ended early are
 * removed by a later upload of the organization; nothing runs in the
 * background.
 */
export async function startPackageUpload(orgId: string, options: { maxBytes: number; tooLarge: () => Error }): Promise<PackageUploadWriter> {
  await sweepStagedPackages(orgId);
  const id = randomUUID();
  const storage = await chunkedDestination(orgId);
  const record = `${uploadsPath(orgId)}/${id}`;
  // Per organization even in the platform's shared private bucket.
  const key = `private/packages/uploads/${orgId}/${id}`;
  const now = Date.now();
  await getStore().setDoc(record, { storage, key, chunks: 0, created_at: new Date(now).toISOString(), expires_at: new Date(now + STAGED_PACKAGE_TTL_MS).toISOString() } satisfies StagedRecord);
  const writer = writeChunkedFile(orgId, { storage, key, record }, {
    ...options, contentType: 'application/vnd.typeroll.package+zip',
    onChunk: storage.provider === 'datastore' ? undefined : chunks => getStore().updateDoc(record, { chunks }),
  });
  return {
    get bytes() { return writer.bytes; },
    write: chunk => writer.write(chunk),
    abort: () => writer.abort(),
    async close() {
      const file = await writer.close();
      let discarded = false;
      return {
        source: openChunkedFile(orgId, file), bytes: file.bytes, sha256: file.sha256,
        async discard() {
          if (discarded) return;
          discarded = true;
          await deleteChunkedFile(orgId, file).catch(error => console.warn(JSON.stringify({ event: 'package_upload_cleanup_failed', error: error instanceof Error ? error.message : String(error) })));
        },
      };
    },
  };
}

/**
 * Write a stream to private storage as an uploaded package. The stream is
 * read to the end or until it passes `maxBytes`, when it is cancelled, what
 * was written removed, and `tooLarge()` thrown.
 */
export async function stagePackageStream(orgId: string, body: ReadableStream<Uint8Array>, options: { maxBytes: number; tooLarge: () => Error }): Promise<StagedPackage> {
  const writer = await startPackageUpload(orgId, options);
  const reader = body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      await writer.write(value);
    }
    return await writer.close();
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    await writer.abort();
    throw error;
  }
}
