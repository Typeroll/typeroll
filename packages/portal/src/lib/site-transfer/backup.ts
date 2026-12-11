// The complete backup a site transfer takes before anything moves.
//
// Taken while the site is frozen (nothing writes it), before any step changes
// either Organization: every document of the site (the site document and
// everything beneath it: all versions and their revisions, settings, forms,
// submissions, members and invites, installations, audit trails…) as JSON
// lines, and every media file under the site's own storage prefixes, byte for
// byte. The files go where the portal keeps package files
// (packages/package-storage.ts): the source Organization's own R2 storage,
// else the platform's private bucket, else the datastore. Each part is one
// stored file with its sha256 and CRC-32; a record per part, in the source
// Organization, says what it holds.
//
// The backup is verified before the transfer continues: every part is read
// back and its bytes, sha256 and CRC-32 must match what was written, a
// documents part must hold the lines it was written with, a media part must
// have the size storage listed, and the documents must be exactly as many as
// the frozen site holds. A failed verification stops the transfer (nothing
// has moved yet) and the next run takes the backup again.
//
// Owners and administrators of the source download it (a zip, or part by
// part); both Organizations see its summary. It is deleted automatically
// SITE_TRANSFER_BACKUP_RETENTION_DAYS after it was taken (upkeep.ts).
//
// Bounded and resumable like the other steps: the cursor says where the
// backup stopped (`docs:<path>`, `media:<source>:<token>`, `verify:<part>`).

import { createHash } from 'node:crypto';
import {
  SITE_TRANSFER_BACKUP_RETENTION_DAYS, paths, siteTransferPaths,
  type Site, type SiteTransferBackup,
} from '@typeroll/shared';
import { getDocuments, getStore } from '../datastore';
import { GetObjectCommand, type S3Client } from '../net/s3';
import { connectionPath, type Connection } from '../publishing/connections';
import { storageClient } from '../publishing/media-storage';
import { chunkedDestination, chunkedFileStream, deleteChunkedFile, writeChunkedFile, type ChunkedFile } from '../packages/package-storage';
import { crc32 } from '../packages/zip-io';
import { siteSweepPrefixes } from '../media/site-media-sweep';
import { SiteTransferError } from './core';

/** Documents in one documents part. */
const DOCUMENTS_PER_PART = 50;
/** Media objects listed per call. */
const MEDIA_PAGE = 25;
/** A single media file larger than this is refused (it would not fit the backup's storage either). */
const MAX_PART_BYTES = 5 * 1024 * 1024 * 1024;

export interface BackupPart {
  kind: 'documents' | 'media';
  /** Documents: the part file name. Media: `<source>/<storage key>`. */
  name: string;
  file: ChunkedFile;
  crc32: number;
  /** Documents parts: how many lines (documents), by collection. */
  documents?: number;
  collections?: Record<string, number>;
  /** Media parts: where the file came from and the size storage listed. */
  source?: { label: string; bucket: string; key: string; size: number };
  verified?: boolean;
  created_at: string;
}

/** Where the site's media files are read from for the backup. Replaceable in tests. */
export interface BackupMediaSource {
  label: 'organization' | 'platform_private' | 'platform_managed';
  bucket: string;
  prefix: string;
  list(token: string | null, maxKeys: number): Promise<{ objects: Array<{ key: string; size: number }>; next: string | null }>;
  read(key: string): Promise<AsyncIterable<Uint8Array>>;
}

function s3Source(label: BackupMediaSource['label'], client: S3Client, bucket: string, prefix: string): BackupMediaSource {
  return {
    label, bucket, prefix,
    list: (token, maxKeys) => client.listObjects(bucket, prefix, { continuationToken: token, maxKeys }),
    async read(key) {
      const object = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
      if (!object.Body) throw new SiteTransferError(`The file ${key} could not be read for the backup.`, 503, 'backup_media_unreadable', { retryable: true });
      return object.Body as AsyncIterable<Uint8Array>;
    },
  };
}

/** The site's own storage prefixes that hold its original files: the Organization's private bucket and the platform's buckets. */
async function defaultMediaSources(orgId: string, site: Site & { id: string }): Promise<BackupMediaSource[]> {
  if (typeof site.media_id !== 'string') return [];
  let prefixes: { public: string; private: string };
  try { prefixes = siteSweepPrefixes(site.media_id); } catch { return []; }
  const sources: BackupMediaSource[] = [];
  const connection = await getStore().getDoc<Connection>(connectionPath(orgId, 'cloudflare'));
  const cf = connection?.cloudflare;
  if (connection?.status === 'connected' && connection.media_ready && connection.encrypted_credentials && cf?.account_id && cf.bucket) {
    sources.push(s3Source('organization', await storageClient(orgId, { provider: 'organization_r2', account_id: cf.account_id, bucket: cf.bucket }), cf.bucket, prefixes.private));
  }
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
  mediaSources: defaultMediaSources as (orgId: string, site: Site & { id: string }) => Promise<BackupMediaSource[]>,
};

export function newBackupSummary(now: number, attempt: number, storage: SiteTransferBackup['storage']): SiteTransferBackup {
  return {
    status: 'in_progress', storage, documents: 0, collections: {}, media_objects: 0, media_bytes: 0, parts: 0, bytes: 0, digest: null, attempt,
    created_at: new Date(now).toISOString(), verified_at: null, expires_at: new Date(now + SITE_TRANSFER_BACKUP_RETENTION_DAYS * 86_400_000).toISOString(), problems: [],
  };
}

interface SliceInput {
  transferId: string;
  orgId: string;
  site: Site & { id: string };
  backup: SiteTransferBackup;
  cursor: string | null;
  budget: number;
  now: number;
}

export interface SliceResult { done: boolean; cursor: string | null; operations: number }

const textEncoder = new TextEncoder();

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
  input.backup.parts += 1;
  input.backup.bytes += file.bytes;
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
    const collections: Record<string, number> = {};
    const lines: string[] = [];
    if (first) {
      const site = await store.getDoc<Record<string, unknown>>(sitePath);
      if (!site) throw new SiteTransferError('The site no longer exists in the source Organization.', 409, 'site_not_found');
      lines.push(JSON.stringify({ path: '', data: site }));
      collections[''] = 1;
    }
    for (const [index, path] of page.entries()) {
      const doc = docs[index];
      if (!doc) continue;
      const relative = path.slice(sitePath.length + 1);
      const top = relative.split('/')[0]!;
      collections[top] = (collections[top] ?? 0) + 1;
      lines.push(JSON.stringify({ path: relative, data: doc }));
    }
    if (lines.length) {
      const partId = `d-${String(input.backup.parts).padStart(6, '0')}`;
      await writePart(input, partId, { kind: 'documents', name: `documents/${partId}.jsonl`, documents: lines.length, collections }, async write => {
        for (const line of lines) await write(textEncoder.encode(`${line}\n`));
      });
      operations += 2;
      input.backup.documents += lines.length;
      for (const [name, count] of Object.entries(collections)) input.backup.collections[name] = (input.backup.collections[name] ?? 0) + count;
    }
    if (page.length < DOCUMENTS_PER_PART) return { done: true, cursor: 'media:0:', operations };
    cursor = page[page.length - 1]!;
    if (operations >= input.budget) return { done: false, cursor: `docs:${cursor}`, operations };
  }
}

const mediaPartId = (label: string, key: string) => `m-${createHash('sha256').update(`${label}\0${key}`).digest('hex').slice(0, 32)}`;

async function mediaSlice(input: SliceInput, position: string): Promise<SliceResult> {
  const [indexText, token] = position.split(/:(.*)/s) as [string, string | undefined];
  let index = Number(indexText) || 0;
  const sources = await siteTransferBackupRuntime.mediaSources(input.orgId, input.site);
  let operations = 1;
  let next: string | null = token || null;
  while (index < sources.length && operations < input.budget) {
    const source = sources[index]!;
    const page = await source.list(next, Math.max(1, Math.min(MEDIA_PAGE, input.budget - operations)));
    operations++;
    for (const object of page.objects) {
      const body = await source.read(object.key);
      await writePart(input, mediaPartId(source.label, object.key), {
        kind: 'media', name: `media/${source.label}/${object.key}`, source: { label: source.label, bucket: source.bucket, key: object.key, size: object.size },
      }, async write => { for await (const chunk of body) await write(chunk); });
      operations += 2 + Math.ceil(object.size / (8 * 1024 * 1024));
      input.backup.media_objects += 1;
      input.backup.media_bytes += object.size;
    }
    if (page.next) next = page.next;
    else { index++; next = null; }
  }
  if (index >= sources.length) return { done: true, cursor: 'verify:', operations };
  return { done: false, cursor: `media:${index}:${next ?? ''}`, operations };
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
    if (part.kind === 'documents') for (const byte of value) if (byte === 10) lines++;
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
      const read = await readBack(input.orgId, part).catch(error => { throw new SiteTransferError(`The backup part ${part.name} could not be read back (${error instanceof Error ? error.message : 'unknown error'}).`, 503, 'backup_unreadable', { retryable: true }); });
      operations += 1 + part.file.chunks;
      const wrong: string[] = [];
      if (read.bytes !== part.file.bytes) wrong.push(`${read.bytes} bytes instead of ${part.file.bytes}`);
      if (read.sha256 !== part.file.sha256) wrong.push('its sha256 differs');
      if (read.crc32 !== part.crc32) wrong.push('its CRC-32 differs');
      if (part.kind === 'documents' && read.lines !== part.documents) wrong.push(`${read.lines} documents instead of ${part.documents}`);
      if (part.kind === 'media' && part.source && part.source.size !== read.bytes) wrong.push(`${read.bytes} bytes where storage listed ${part.source.size}`);
      if (wrong.length) input.backup.problems.push(`${part.name}: ${wrong.join(', ')}.`);
      else await store.updateDoc(`${siteTransferPaths.backupParts(input.orgId, input.transferId)}/${part.id}`, { verified: true });
      if (operations >= input.budget) return { done: false, cursor: `verify:${last}`, operations };
    }
    if (parts.length < 20) break;
  }
  // Complete: as many documents as the frozen site holds, and every listed file.
  const tree = await store.listTree!(paths.site(input.orgId, input.site.id));
  operations++;
  if (input.backup.documents !== tree.length + 1) input.backup.problems.push(`The backup holds ${input.backup.documents} documents; the site holds ${tree.length + 1}.`);
  const all = await store.listDocs<BackupPart>(siteTransferPaths.backupParts(input.orgId, input.transferId));
  const media = all.filter(part => part.kind === 'media').length;
  if (media !== input.backup.media_objects) input.backup.problems.push(`The backup holds ${media} media files; ${input.backup.media_objects} were listed.`);
  if (input.backup.problems.length) return { done: true, cursor: null, operations };
  input.backup.digest = `sha256:${createHash('sha256').update(all.map(part => `${part.id}:${part.file.sha256}`).sort().join('\n')).digest('hex')}`;
  input.backup.status = 'verified';
  input.backup.verified_at = new Date(input.now).toISOString();
  return { done: true, cursor: null, operations };
}

/** One bounded slice of taking and verifying the backup. */
export async function backupSlice(input: SliceInput): Promise<SliceResult> {
  const cursor = input.cursor ?? 'docs:';
  if (cursor.startsWith('docs:')) return documentsSlice(input, cursor.slice(5) || null);
  if (cursor.startsWith('media:')) return mediaSlice(input, cursor.slice(6));
  if (cursor.startsWith('verify:')) return verifySlice(input, cursor.slice(7));
  throw new SiteTransferError('The backup position is not one Typeroll wrote.', 409, 'backup_cursor_invalid');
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
