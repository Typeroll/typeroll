// The complete backup a site transfer takes before anything moves.
//
// Taken while the site is frozen and drained (nothing writes it, no media
// work runs), before any step changes either Organization: every document of
// the site (the site document and everything beneath it: all versions and
// their revisions, settings, forms, members and invites, installations, audit
// trails…) as JSON lines, form submissions in parts of their own, and every
// media file of the site, byte for byte: everything under the site's storage
// prefixes, and every file a media or font record names in an Organization
// bucket, wherever it is. The files go where the portal keeps package files
// (packages/package-storage.ts): the source Organization's own R2 storage,
// else the platform's private bucket, else the datastore. Each part is one
// stored file with its sha256 and CRC-32; a record per part, in the source
// Organization, says what it holds.
//
// A bucket the records name that Typeroll cannot read (not the connected
// one, or credentials missing) fails the backup instead of being skipped.
//
// Part ids follow from what they hold (the documents page's position, the
// file's bucket and key), so a slice that stops part-way and runs again
// rewrites the same parts; the counts are taken from the part records when
// the backup is verified, never added up in memory.
//
// The backup is verified before the transfer continues: every part is read
// back and its bytes, sha256 and CRC-32 must match what was written, a
// documents part must hold the lines it was written with, a media part must
// have the size storage listed; every file storage lists under the prefixes
// and every file a record names has its part (or is recorded as missing in
// the source), and the documents are exactly as many as the frozen site holds.
// A failed verification stops the transfer (nothing has moved yet) and the
// next run takes the backup again.
//
// Owners and administrators of the source download it (a zip, or part by
// part). When the submissions follow the site, its submission parts are for
// owners of the source only. Both Organizations see its summary. It is
// deleted automatically SITE_TRANSFER_BACKUP_RETENTION_DAYS after the
// transfer completed or was cancelled (upkeep.ts).
//
// Bounded and resumable like the other steps: the cursor says where the
// backup stopped (`docs:<path>`, `media:<source>:<token>`,
// `records:<collection>:<id>`, `verify:<part>`, `relist:<source>:<token>`, `final:`).

import { createHash } from 'node:crypto';
import {
  SITE_TRANSFER_BACKUP_RETENTION_DAYS, paths, siteTransferPaths,
  type Site, type SiteTransferBackup,
} from '@typeroll/shared';
import { getDocuments, getStore } from '../datastore';
import { GetObjectCommand, HeadObjectCommand, S3ServiceError, type S3Client } from '../net/s3';
import { connectionPath, type Connection } from '../publishing/connections';
import { storageClient } from '../publishing/media-storage';
import { chunkedDestination, chunkedFileStream, deleteChunkedFile, writeChunkedFile, type ChunkedFile } from '../packages/package-storage';
import { crc32 } from '../packages/zip-io';
import { siteSweepPrefixes } from '../media/site-media-sweep';
import { SiteTransferError } from './core';
import { recordObjects, sameLocation, type BucketLocation } from './media-sources';

/** Documents read per documents part. */
const DOCUMENTS_PER_PART = 50;
/** Media objects listed per call. */
const MEDIA_PAGE = 25;
/** A single media file larger than this is refused (it would not fit the backup's storage either). */
const MAX_PART_BYTES = 5 * 1024 * 1024 * 1024;
/** Media bytes one call backs up at most (at least one file); the next call continues. */
export const BACKUP_BYTES_PER_CALL = 256 * 1024 * 1024;
/** Collections whose documents go into submission parts (personal data, downloaded by owners only when they follow the site). */
export const SUBMISSION_COLLECTIONS = new Set(['submissions', 'form_webhook_deliveries']);
const MISSING_LIMIT = 100;

export interface BackupPart {
  kind: 'documents' | 'submissions' | 'media';
  /** Documents: the part file name. Media: `<source>/<storage key>`. */
  name: string;
  file: ChunkedFile;
  crc32: number;
  /** Documents and submissions parts: how many lines (documents), by collection. */
  documents?: number;
  collections?: Record<string, number>;
  /** Media parts: where the file came from and its size in storage. */
  source?: { label: string; bucket: string; key: string; size: number };
  verified?: boolean;
  created_at: string;
}

/** Where the site's media files are read from for the backup. Replaceable in tests. */
export interface BackupMediaSource {
  label: 'organization' | 'platform_private' | 'platform_managed';
  bucket: string;
  /** Set for an Organization bucket: the records name files in it. */
  account_id?: string;
  prefix: string;
  list(token: string | null, maxKeys: number): Promise<{ objects: Array<{ key: string; size: number }>; next: string | null }>;
  read(key: string): Promise<AsyncIterable<Uint8Array>>;
  /** The size of one file, or null when the bucket has no such file. */
  head(key: string): Promise<number | null>;
}

function s3Source(label: BackupMediaSource['label'], client: S3Client, bucket: string, prefix: string, accountId?: string): BackupMediaSource {
  return {
    label, bucket, prefix, ...(accountId ? { account_id: accountId } : {}),
    list: (token, maxKeys) => client.listObjects(bucket, prefix, { continuationToken: token, maxKeys }),
    async read(key) {
      const object = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
      if (!object.Body) throw new SiteTransferError(`The file ${key} could not be read for the backup.`, 503, 'backup_media_unreadable', { retryable: true });
      return object.Body as AsyncIterable<Uint8Array>;
    },
    async head(key) {
      try { return Number((await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key })) as { ContentLength?: number }).ContentLength ?? 0); }
      catch (error) { if (error instanceof S3ServiceError && error.$metadata.httpStatusCode === 404) return null; throw error; }
    },
  };
}

/**
 * The site's storage: every Organization bucket its records name (each must
 * be readable, else the backup fails) and the platform's buckets.
 */
async function defaultMediaSources(orgId: string, site: Site & { id: string }, storages: BucketLocation[]): Promise<BackupMediaSource[]> {
  let prefixes: { public: string; private: string } | null = null;
  if (typeof site.media_id === 'string') { try { prefixes = siteSweepPrefixes(site.media_id); } catch { prefixes = null; } }
  const sources: BackupMediaSource[] = [];
  const connection = await getStore().getDoc<Connection>(connectionPath(orgId, 'cloudflare'));
  const cf = connection?.cloudflare;
  const connected = connection?.status === 'connected' && connection.media_ready && connection.encrypted_credentials && cf?.account_id && cf.bucket
    ? { account_id: cf.account_id, bucket: cf.bucket } : null;
  for (const storage of storages) {
    if (!sameLocation(storage, connected)) {
      throw new SiteTransferError(`Files of the site are in the bucket ${storage.bucket}, which this Organization's R2 connection cannot read right now${connected ? ` (it is connected to ${connected.bucket})` : ''}. Nothing has moved. Reconnect that storage in Publishing and continue the transfer, or cancel it.`, 409, 'backup_media_storage_unavailable', { retryable: true, bucket: storage.bucket });
    }
    sources.push(s3Source('organization', await storageClient(orgId, { provider: 'organization_r2', ...storage }), storage.bucket, prefixes?.private ?? '', storage.account_id));
  }
  if (!prefixes) return sources;
  const accountId = process.env.R2_ACCOUNT_ID?.trim(), privateBucket = process.env.R2_PRIVATE_BUCKET?.trim(), managedBucket = process.env.R2_BUCKET?.trim();
  if (accountId && privateBucket && privateBucket !== managedBucket && process.env.R2_ACCESS_KEY_ID && process.env.R2_SECRET_ACCESS_KEY) {
    sources.push(s3Source('platform_private', await storageClient(orgId, { provider: 'draft_r2', account_id: accountId, bucket: privateBucket }), privateBucket, prefixes.private));
  }
  const { managedStorage } = await import('../media-deletion');
  const managed = await managedStorage();
  if (managed) sources.push(s3Source('platform_managed', managed.client, managed.bucket, prefixes.public));
  return sources;
}

export const siteTransferBackupRuntime = {
  mediaSources: defaultMediaSources as (orgId: string, site: Site & { id: string }, storages: BucketLocation[]) => Promise<BackupMediaSource[]>,
};

export function newBackupSummary(now: number, attempt: number, storage: SiteTransferBackup['storage']): SiteTransferBackup {
  return {
    status: 'in_progress', storage, documents: 0, collections: {}, media_objects: 0, media_bytes: 0, parts: 0, bytes: 0, digest: null, attempt,
    // Provisional: the retention counts from when the transfer completes (or is cancelled).
    created_at: new Date(now).toISOString(), verified_at: null, expires_at: new Date(now + SITE_TRANSFER_BACKUP_RETENTION_DAYS * 86_400_000).toISOString(), missing_in_source: [], problems: [],
  };
}

interface SliceInput {
  transferId: string;
  orgId: string;
  site: Site & { id: string };
  backup: SiteTransferBackup;
  /** The Organization buckets the site's records name (found after the freeze). */
  storages: BucketLocation[];
  cursor: string | null;
  budget: number;
  now: number;
  byteBudget?: number;
  /** Called after each file, so a long backup keeps its lease. */
  heartbeat?: () => Promise<void>;
}

export interface SliceResult { done: boolean; cursor: string | null; operations: number }

const textEncoder = new TextEncoder();
const hashOf = (value: string) => createHash('sha256').update(value).digest('hex');

/** Write one part from what `produce` writes; records its file, CRC-32 and facts. */
async function writePart(input: SliceInput, partId: string, part: Omit<BackupPart, 'file' | 'crc32' | 'created_at'>, produce: (write: (bytes: Uint8Array) => Promise<void>) => Promise<void>): Promise<BackupPart> {
  const record = siteTransferPaths.backupPart(input.orgId, input.transferId, partId);
  const storage = await chunkedDestination(input.orgId);
  const writer = writeChunkedFile(input.orgId, { storage, key: `${siteTransferPaths.backupKeyPrefix(input.transferId)}${partId}`, record }, {
    maxBytes: MAX_PART_BYTES, tooLarge: () => new SiteTransferError(`A file of the site is larger than ${MAX_PART_BYTES} bytes and cannot be backed up.`, 409, 'backup_file_too_large'),
  });
  let crc = 0;
  try {
    await produce(async bytes => { crc = crc32(bytes, crc); await writer.write(bytes); });
  } catch (error) {
    await writer.abort();
    throw error;
  }
  const file = await writer.close();
  const stored: BackupPart = { ...part, file, crc32: crc, verified: false, created_at: new Date(input.now).toISOString() };
  await getStore().setDoc(record, stored as unknown as Record<string, unknown>);
  if (input.backup.storage !== storage.provider) input.backup.storage = storage.provider;
  return stored;
}

async function documentsSlice(input: SliceInput, after: string | null): Promise<SliceResult> {
  const store = getStore();
  if (typeof store.listTree !== 'function') throw new SiteTransferError('This installation\'s datastore cannot list a site\'s documents, so it cannot back the site up.', 409, 'store_cannot_enumerate');
  const sitePath = paths.site(input.orgId, input.site.id);
  let operations = 0;
  let cursor = after;
  for (;;) {
    const page = await store.listTree(sitePath, { ...(cursor ? { after: cursor } : {}), limit: DOCUMENTS_PER_PART });
    operations++;
    const first = cursor === null;
    const docs = await getDocuments<Record<string, unknown>>(page);
    operations += Math.ceil(page.length / 64);
    const groups = { documents: { lines: [] as string[], collections: {} as Record<string, number> }, submissions: { lines: [] as string[], collections: {} as Record<string, number> } };
    if (first) {
      const site = await store.getDoc<Record<string, unknown>>(sitePath);
      if (!site) throw new SiteTransferError('The site no longer exists in the source Organization.', 409, 'site_not_found');
      groups.documents.lines.push(JSON.stringify({ path: '', data: site }));
      groups.documents.collections[''] = 1;
    }
    for (const [index, path] of page.entries()) {
      const doc = docs[index];
      if (!doc) continue;
      const relative = path.slice(sitePath.length + 1);
      const top = relative.split('/')[0]!;
      const group = SUBMISSION_COLLECTIONS.has(top) ? groups.submissions : groups.documents;
      group.collections[top] = (group.collections[top] ?? 0) + 1;
      group.lines.push(JSON.stringify({ path: relative, data: doc }));
    }
    // The part id follows from the page's position: a page written again replaces its part.
    const position = hashOf(cursor ?? '^').slice(0, 24);
    for (const kind of ['documents', 'submissions'] as const) {
      const { lines, collections } = groups[kind];
      if (!lines.length) continue;
      const partId = `${kind === 'documents' ? 'd' : 's'}-${position}`;
      await writePart(input, partId, { kind, name: `${kind}/${partId}.jsonl`, documents: lines.length, collections }, async write => {
        for (const line of lines) await write(textEncoder.encode(`${line}\n`));
      });
      operations += 2;
    }
    if (page.length < DOCUMENTS_PER_PART) return { done: true, cursor: 'media:0:', operations };
    cursor = page[page.length - 1]!;
    if (operations >= input.budget) return { done: false, cursor: `docs:${cursor}`, operations };
  }
}

/** The part of one file: the id follows from where it is. */
export const mediaPartId = (bucket: string, key: string) => `m-${hashOf(`${bucket}\0${key}`).slice(0, 32)}`;

async function backUpObject(input: SliceInput, source: BackupMediaSource, key: string, size: number): Promise<number> {
  const partId = mediaPartId(source.bucket, key);
  const existing = await getStore().getDoc<BackupPart>(siteTransferPaths.backupPart(input.orgId, input.transferId, partId));
  if (existing?.file && existing.source?.size === size) return 0;
  const body = await source.read(key);
  await writePart(input, partId, {
    kind: 'media', name: `media/${source.label}/${source.bucket}/${key}`, source: { label: source.label, bucket: source.bucket, key, size },
  }, async write => { for await (const chunk of body) await write(chunk); });
  await input.heartbeat?.();
  return Math.max(1, size);
}

async function mediaSlice(input: SliceInput, position: string, sources: BackupMediaSource[]): Promise<SliceResult> {
  const [indexText, token] = position.split(/:(.*)/s) as [string, string | undefined];
  const index = Number(indexText) || 0;
  const source = sources[index];
  if (!source) return { done: false, cursor: 'records:media:', operations: 1 };
  if (!source.prefix) return { done: false, cursor: `media:${index + 1}:`, operations: 1 };
  const page = await source.list(token || null, Math.max(1, Math.min(MEDIA_PAGE, input.budget)));
  let operations = 2;
  let bytes = 0;
  for (const object of page.objects) {
    // Over the byte budget: the next call lists the same page and skips the parts already written.
    if (bytes >= (input.byteBudget ?? BACKUP_BYTES_PER_CALL)) return { done: false, cursor: `media:${position}`, operations };
    const written = await backUpObject(input, source, object.key, object.size);
    bytes += written;
    operations += 1 + (written ? 1 + Math.ceil(object.size / (8 * 1024 * 1024)) : 0);
  }
  return { done: false, cursor: page.next ? `media:${index}:${page.next}` : `media:${index + 1}:`, operations };
}

/** Every file a record names in an Organization bucket has its part (or is recorded as missing in the source). */
async function recordsSlice(input: SliceInput, position: string, sources: BackupMediaSource[]): Promise<SliceResult> {
  const [collection, after] = position.split(/:(.*)/s) as ['media' | 'fonts', string | undefined];
  const store = getStore();
  const limit = 50;
  const page = collection === 'media'
    ? await store.listDocs<Record<string, unknown>>(paths.media(input.orgId, input.site.id), { startAfterId: after || undefined, limit })
    : await store.listDocs<Record<string, unknown>>(paths.fonts(input.orgId, input.site.id));
  let operations = 1;
  let bytes = 0;
  const missing = input.backup.missing_in_source ??= [];
  for (const record of page) {
    for (const object of recordObjects(collection, record)) {
      const source = sources.find(item => item.label === 'organization' && item.account_id === object.account_id && item.bucket === object.bucket);
      if (!source) {
        // defaultMediaSources refuses a bucket it cannot read; a test seam may list fewer.
        input.backup.problems.push(`${collection}/${String(record.id)} names ${object.key} in ${object.bucket}, which the backup cannot read.`);
        continue;
      }
      const part = await store.getDoc<BackupPart>(siteTransferPaths.backupPart(input.orgId, input.transferId, mediaPartId(object.bucket, object.key)));
      operations++;
      if (part?.file) continue;
      if (bytes >= (input.byteBudget ?? BACKUP_BYTES_PER_CALL)) return { done: false, cursor: `records:${position}`, operations };
      const size = await source.head(object.key);
      operations++;
      if (size === null) {
        const label = `${object.bucket}/${object.key}`;
        if (!missing.includes(label) && missing.length < MISSING_LIMIT) missing.push(label);
        continue;
      }
      bytes += await backUpObject(input, source, object.key, size);
      operations += 2;
    }
  }
  if (collection === 'media' && page.length === limit) return { done: false, cursor: `records:media:${String(page[page.length - 1]!.id)}`, operations };
  return { done: false, cursor: collection === 'media' ? 'records:fonts:' : 'verify:', operations };
}

/** Read a part back: its bytes, sha256, CRC-32 and (documents) lines. */
async function readBack(orgId: string, part: BackupPart): Promise<{ bytes: number; sha256: string; crc32: number; lines: number }> {
  const hash = createHash('sha256');
  let bytes = 0, crc = 0, lines = 0;
  const reader = chunkedFileStream(orgId, part.file).getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    hash.update(value);
    bytes += value.byteLength;
    crc = crc32(value, crc);
    if (part.kind !== 'media') for (const byte of value) if (byte === 10) lines++;
  }
  return { bytes, sha256: hash.digest('hex'), crc32: crc, lines };
}

async function verifySlice(input: SliceInput, after: string): Promise<SliceResult> {
  const store = getStore();
  let operations = 1;
  let last = after;
  for (;;) {
    const parts = await store.listDocs<BackupPart>(siteTransferPaths.backupParts(input.orgId, input.transferId), { startAfterId: last || undefined, limit: 20 });
    operations++;
    for (const part of parts) {
      last = part.id;
      if (part.verified) continue;
      const read = await readBack(input.orgId, part).catch(error => { throw new SiteTransferError(`The backup part ${part.name} could not be read back (${error instanceof Error ? error.message : 'unknown error'}).`, 503, 'backup_unreadable', { retryable: true }); });
      operations += 1 + part.file.chunks;
      const wrong: string[] = [];
      if (read.bytes !== part.file.bytes) wrong.push(`${read.bytes} bytes instead of ${part.file.bytes}`);
      if (read.sha256 !== part.file.sha256) wrong.push('its sha256 differs');
      if (read.crc32 !== part.crc32) wrong.push('its CRC-32 differs');
      if (part.kind !== 'media' && read.lines !== part.documents) wrong.push(`${read.lines} documents instead of ${part.documents}`);
      if (part.kind === 'media' && part.source && part.source.size !== read.bytes) wrong.push(`${read.bytes} bytes where storage listed ${part.source.size}`);
      if (wrong.length) input.backup.problems.push(`${part.name}: ${wrong.join(', ')}.`);
      else await store.updateDoc(`${siteTransferPaths.backupParts(input.orgId, input.transferId)}/${part.id}`, { verified: true });
      await input.heartbeat?.();
      if (operations >= input.budget) return { done: false, cursor: `verify:${last}`, operations };
    }
    if (parts.length < 20) break;
  }
  return { done: false, cursor: 'relist:0:', operations };
}

/** Every file storage lists under the site's prefixes has its part. */
async function relistSlice(input: SliceInput, position: string, sources: BackupMediaSource[]): Promise<SliceResult> {
  const [indexText, token] = position.split(/:(.*)/s) as [string, string | undefined];
  const index = Number(indexText) || 0;
  const source = sources[index];
  if (!source) return { done: false, cursor: 'final:', operations: 1 };
  if (!source.prefix) return { done: false, cursor: `relist:${index + 1}:`, operations: 1 };
  const page = await source.list(token || null, 100);
  const parts = await getDocuments<BackupPart>(page.objects.map(object => siteTransferPaths.backupPart(input.orgId, input.transferId, mediaPartId(source.bucket, object.key))));
  for (const [i, object] of page.objects.entries()) {
    if (!parts[i]?.file) input.backup.problems.push(`${source.bucket}/${object.key} is in storage but not in the backup.`);
    else if (parts[i]!.source?.size !== object.size) input.backup.problems.push(`${source.bucket}/${object.key} changed in storage after it was backed up.`);
  }
  return { done: false, cursor: page.next ? `relist:${index}:${page.next}` : `relist:${index + 1}:`, operations: 2 + Math.ceil(page.objects.length / 64) };
}

/** The totals, from the part records; complete when the documents are as many as the frozen site holds. */
async function finalSlice(input: SliceInput): Promise<SliceResult> {
  const store = getStore();
  const all = await store.listDocs<BackupPart>(siteTransferPaths.backupParts(input.orgId, input.transferId));
  const tree = await store.listTree!(paths.site(input.orgId, input.site.id));
  const backup = input.backup;
  backup.documents = 0; backup.collections = {}; backup.media_objects = 0; backup.media_bytes = 0; backup.parts = all.length; backup.bytes = 0;
  for (const part of all) {
    backup.bytes += part.file.bytes;
    if (!part.verified && !backup.problems.some(problem => problem.startsWith(`${part.name}:`))) backup.problems.push(`${part.name} was not read back.`);
    if (part.kind === 'media') { backup.media_objects++; backup.media_bytes += part.source?.size ?? part.file.bytes; continue; }
    backup.documents += part.documents ?? 0;
    for (const [name, count] of Object.entries(part.collections ?? {})) backup.collections[name] = (backup.collections[name] ?? 0) + count;
  }
  if (backup.documents !== tree.length + 1) backup.problems.push(`The backup holds ${backup.documents} documents; the site holds ${tree.length + 1}.`);
  if (backup.problems.length) return { done: true, cursor: null, operations: 3 };
  backup.digest = `sha256:${createHash('sha256').update(all.map(part => `${part.id}:${part.file.sha256}`).sort().join('\n')).digest('hex')}`;
  backup.status = 'verified';
  backup.verified_at = new Date(input.now).toISOString();
  return { done: true, cursor: null, operations: 3 };
}

/** One bounded slice of taking and verifying the backup. */
export async function backupSlice(input: SliceInput): Promise<SliceResult> {
  const cursor = input.cursor ?? 'docs:';
  if (cursor.startsWith('docs:')) return documentsSlice(input, cursor.slice(5) || null);
  if (cursor.startsWith('verify:')) return verifySlice(input, cursor.slice(7));
  if (cursor.startsWith('final:')) return finalSlice(input);
  const sources = await siteTransferBackupRuntime.mediaSources(input.orgId, input.site, input.storages);
  if (cursor.startsWith('media:')) return mediaSlice(input, cursor.slice(6), sources);
  if (cursor.startsWith('records:')) return recordsSlice(input, cursor.slice(8), sources);
  if (cursor.startsWith('relist:')) return relistSlice(input, cursor.slice(7), sources);
  throw new SiteTransferError('The backup position is not one Typeroll wrote.', 409, 'backup_cursor_invalid');
}

/** The backup's part of one file, if it has one: the verification compares the copy's sha256 with it. */
export async function backupPartOf(orgId: string, transferId: string, bucket: string, key: string): Promise<BackupPart | null> {
  return getStore().getDoc<BackupPart>(siteTransferPaths.backupPart(orgId, transferId, mediaPartId(bucket, key)));
}

export async function listBackupParts(orgId: string, transferId: string): Promise<Array<BackupPart & { id: string }>> {
  return (await getStore().listDocs<BackupPart>(siteTransferPaths.backupParts(orgId, transferId))).sort((a, b) => a.id.localeCompare(b.id));
}

/** The backup's parts as the download lists them. */
export function backupManifest(backup: SiteTransferBackup, parts: Array<BackupPart & { id: string }>) {
  return {
    format: 'typeroll-site-transfer-backup/1',
    ...backup,
    files: parts.map(part => ({ id: part.id, kind: part.kind, name: part.name, bytes: part.file.bytes, sha256: part.file.sha256, ...(part.source ? { source: part.source } : {}) })),
  };
}

export function backupPartStream(orgId: string, part: BackupPart): ReadableStream<Uint8Array> {
  return chunkedFileStream(orgId, part.file);
}

// ── Zip download ──────────────────────────────────────────────────────────
// Stored (uncompressed) entries with the CRC-32 and sizes recorded when each
// part was written, so the zip streams part by part without holding one.

const ZIP_MAX = 0xfffffffe;
const ZIP_MAX_ENTRIES = 0xfffe;

export function backupZipFits(parts: Array<BackupPart>, manifestBytes: number): boolean {
  const names = parts.reduce((sum, part) => sum + textEncoder.encode(part.name).byteLength, 0) + 'manifest.json'.length;
  const total = manifestBytes + parts.reduce((sum, part) => sum + part.file.bytes, 0) + 76 * (parts.length + 1) + 2 * names + 22;
  return parts.length + 1 <= ZIP_MAX_ENTRIES && total <= ZIP_MAX;
}

/** The backup as one zip: `manifest.json`, `documents/…jsonl` and `media/<source>/<key>`. */
export function backupZipStream(orgId: string, manifest: Uint8Array, parts: Array<BackupPart>): ReadableStream<Uint8Array> {
  const entries = [{ name: 'manifest.json', bytes: manifest.byteLength, crc: crc32(manifest), open: () => new Response(manifest as Uint8Array<ArrayBuffer>).body! }, ...parts.map(part => ({
    name: part.name, bytes: part.file.bytes, crc: part.crc32, open: () => chunkedFileStream(orgId, part.file),
  }))];
  const central: Uint8Array[] = [];
  let offset = 0;
  let index = 0;
  let current: ReadableStreamDefaultReader<Uint8Array> | null = null;
  let finished = false;
  const header = (signature: number, size: number) => { const bytes = new Uint8Array(size); const view = new DataView(bytes.buffer); view.setUint32(0, signature, true); return { bytes, view }; };
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      for (;;) {
        if (current) {
          const { done, value } = await current.read();
          if (!done) { offset += value.byteLength; controller.enqueue(value); return; }
          current = null;
          index++;
        }
        if (index < entries.length) {
          const entry = entries[index]!;
          const name = textEncoder.encode(entry.name);
          const local = header(0x04034b50, 30 + name.byteLength);
          local.view.setUint16(4, 20, true); local.view.setUint16(6, 0x0800, true); local.view.setUint16(8, 0, true);
          local.view.setUint16(10, 0, true); local.view.setUint16(12, ((2020 - 1980) << 9) | (1 << 5) | 1, true);
          local.view.setUint32(14, entry.crc, true); local.view.setUint32(18, entry.bytes, true); local.view.setUint32(22, entry.bytes, true);
          local.view.setUint16(26, name.byteLength, true); local.bytes.set(name, 30);
          const record = header(0x02014b50, 46 + name.byteLength);
          record.view.setUint16(4, 20, true); record.view.setUint16(6, 20, true); record.view.setUint16(8, 0x0800, true); record.view.setUint16(10, 0, true);
          record.view.setUint16(12, 0, true); record.view.setUint16(14, ((2020 - 1980) << 9) | (1 << 5) | 1, true);
          record.view.setUint32(16, entry.crc, true); record.view.setUint32(20, entry.bytes, true); record.view.setUint32(24, entry.bytes, true);
          record.view.setUint16(28, name.byteLength, true); record.view.setUint32(42, offset, true); record.bytes.set(name, 46);
          central.push(record.bytes);
          offset += local.bytes.byteLength;
          controller.enqueue(local.bytes);
          current = entry.open().getReader();
          return;
        }
        if (finished) { controller.close(); return; }
        finished = true;
        const size = central.reduce((sum, record) => sum + record.byteLength, 0);
        for (const record of central) controller.enqueue(record);
        const end = header(0x06054b50, 22);
        end.view.setUint16(8, central.length, true); end.view.setUint16(10, central.length, true);
        end.view.setUint32(12, size, true); end.view.setUint32(16, offset, true);
        controller.enqueue(end.bytes);
        controller.close();
        return;
      }
    },
    async cancel() { await current?.cancel().catch(() => undefined); },
  });
}

/**
 * Delete a bounded number of the backup's parts (their files and records).
 * Returns whether none is left. Throws when storage cannot be reached.
 */
export async function deleteBackupParts(orgId: string, transferId: string, limit = 50): Promise<boolean> {
  const store = getStore();
  const parts = await store.listDocs<BackupPart>(siteTransferPaths.backupParts(orgId, transferId), { limit });
  for (const part of parts) {
    if (part.file.storage.provider !== 'datastore') {
      const r2 = await storageClient(orgId, part.file.storage);
      try {
        const { deleteKeys } = await import('../net/s3-batch');
        const keys = Array.from({ length: part.file.chunks }, (_, index) => `${part.file.key}/${String(index).padStart(4, '0')}`);
        const result = await deleteKeys(r2, part.file.storage.bucket, keys);
        if (result.failed.length) throw new SiteTransferError(`${result.failed.length} file(s) of the backup could not be deleted from ${part.file.storage.bucket}.`, 503, 'backup_delete_failed', { retryable: true });
      } finally { r2.destroy(); }
    }
    // The part record, with any datastore chunks beneath it.
    await deleteChunkedFile(orgId, { ...part.file, storage: { provider: 'datastore' }, record: siteTransferPaths.backupPart(orgId, transferId, part.id) });
  }
  return parts.length < limit;
}
