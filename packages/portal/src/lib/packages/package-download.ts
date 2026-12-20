// Temporary package downloads for the v1 API and MCP.
//
// An agent cannot receive a large zip in a JSON answer, so the v1 export
// stores the package for one hour and answers with a signed download URL.
// The portal's own export stores it the same way and answers with the stored
// file, removing it once it is read. The zip is written as it is generated,
// in chunks (package-storage.ts), where the Fonts library keeps its files
// (font-storage.ts): the organization's private R2 storage, the platform's
// private bucket, or, on a portal without either, the datastore beneath the
// download record. It is read back as a stream; no step holds it whole.
//
// The URL carries an HMAC token (the preview-signing pattern, with its own
// purpose prefix so a preview token can never open a download and the other
// way round). It names the organization, site and download and expires with
// the stored file. Expired downloads are removed when the site next exports;
// nothing runs in the background.

import { fallBack, ignoreError } from '../runtime/error-log';
import crypto, { randomUUID } from 'node:crypto';
import { DeleteObjectCommand, GetObjectCommand } from '../net/s3';
import { paths } from '@typeroll/shared';
import { getStore } from '../datastore';
import { siteMediaPrefix } from '../media-keys';
import { storageClient } from '../publishing/media-storage';
import { fontStorageDestination, type FontStorage } from '../fonts/font-storage';
import { PackageError, type ByteSink } from './package-zip';
import { chunkedFileStream, deleteChunkedFile, writeChunkedFile, type ChunkedFile } from './package-storage';

export const PACKAGE_DOWNLOAD_TTL_SECONDS = 60 * 60;
const PURPOSE = 'typeroll-package-download.v1';
/** Datastore chunk size of downloads stored before package-storage.ts. */
const LEGACY_CHUNK_BYTES = 768 * 1024;
const TIMEOUT_MS = 60_000;

interface DownloadRecord {
  filename: string;
  bytes: number;
  sha256: string;
  /** The object (before chunks), or the prefix of its chunk objects. */
  key: string;
  storage: FontStorage;
  /** Chunks of `chunk_bytes` (package-storage.ts); absent on downloads stored as one object. */
  chunks?: number;
  chunk_bytes?: number;
  /** false while the export is being written. */
  complete?: boolean;
  created_at: string;
  expires_at: string;
}

const downloadsPath = (orgId: string, siteId: string) => `${paths.site(orgId, siteId)}/package_downloads`;
const downloadPath = (orgId: string, siteId: string, id: string) => `${downloadsPath(orgId, siteId)}/${id}`;

function secret(): string {
  const value = process.env.PREVIEW_HMAC_SECRET;
  if (!value || value.length < 32) throw new PackageError('Package downloads are not configured on this portal (PREVIEW_HMAC_SECRET)', 503, 'package_download_expired');
  return value;
}

const sign = (payload: string) => crypto.createHmac('sha256', secret()).update(`${PURPOSE}.${payload}`).digest('base64url');

export function signPackageDownload(ticket: { org_id: string; site_id: string; id: string; exp: number }): string {
  const payload = Buffer.from(JSON.stringify({ p: PURPOSE, ...ticket }), 'utf8').toString('base64url');
  return `${payload}.${sign(payload)}`;
}

/** The ticket of a valid, unexpired token, or null. */
export function verifyPackageDownload(token: string | undefined | null): { org_id: string; site_id: string; id: string; exp: number } | null {
  if (!token || token.length > 2048) return null;
  const dot = token.indexOf('.');
  if (dot < 1) return null;
  const payload = token.slice(0, dot), signature = token.slice(dot + 1);
  let expected: string;
  try { expected = sign(payload); } catch { return null; }
  if (expected.length !== signature.length || !crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(signature))) return null;
  try {
    const ticket = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as Record<string, unknown>;
    if (ticket.p !== PURPOSE || typeof ticket.org_id !== 'string' || typeof ticket.site_id !== 'string' || typeof ticket.id !== 'string' || typeof ticket.exp !== 'number') return null;
    if (ticket.exp * 1000 < Date.now()) return null;
    return { org_id: ticket.org_id, site_id: ticket.site_id, id: ticket.id, exp: ticket.exp };
  } catch { return null; }
}

/** A download stored before downloads were written in chunks: one object, or datastore chunks of 768 KB. */
function legacyFile(orgId: string, siteId: string, id: string, record: DownloadRecord): ChunkedFile | null {
  if (record.chunks !== undefined) return null;
  if (record.storage.provider === 'datastore') {
    return { storage: record.storage, key: record.key, record: downloadPath(orgId, siteId, id), chunk_bytes: LEGACY_CHUNK_BYTES, chunks: Math.max(1, Math.ceil(record.bytes / LEGACY_CHUNK_BYTES)), bytes: record.bytes, sha256: record.sha256 };
  }
  return null;
}

/** The stored file of a download record. */
function storedFile(orgId: string, siteId: string, id: string, record: DownloadRecord): ChunkedFile | null {
  if (record.chunks === undefined) return legacyFile(orgId, siteId, id, record);
  return { storage: record.storage, key: record.key, record: downloadPath(orgId, siteId, id), chunk_bytes: record.chunk_bytes ?? 0, chunks: record.chunks, bytes: record.bytes, sha256: record.sha256 };
}

async function removeDownload(orgId: string, siteId: string, id: string, record: DownloadRecord): Promise<void> {
  const file = storedFile(orgId, siteId, id, record);
  // An export that never finished may have written one chunk more than its record counts.
  if (file) { await deleteChunkedFile(orgId, { ...file, chunks: file.chunks + (record.complete === false ? 1 : 0) }); return; }
  // A single object (downloads stored before chunks).
  if (record.storage.provider !== 'datastore') {
    const storage = record.storage;
    const r2 = await storageClient(orgId, storage).catch(fallBack('package-download/removeDownload/storageClient', null));
    if (r2) try { await r2.send(new DeleteObjectCommand({ Bucket: storage.bucket, Key: record.key }), { abortSignal: AbortSignal.timeout(TIMEOUT_MS) }).catch(() => {}); } finally { r2.destroy(); }
  }
  await getStore().deleteTree(downloadPath(orgId, siteId, id));
}

/** Remove this site's expired downloads. Best effort. */
async function sweepExpired(orgId: string, siteId: string): Promise<void> {
  const now = Date.now();
  for (const record of await getStore().listDocs<DownloadRecord>(downloadsPath(orgId, siteId)).catch(fallBack('package-download/sweepExpired/listDocs', []))) {
    if (Date.parse(record.expires_at) < now) await removeDownload(orgId, siteId, record.id, record).catch(ignoreError('package-download/sweepExpired/removeDownload'));
  }
}

/**
 * Write an export to private storage for an hour, as it is generated, and
 * return a signed URL path. `write` emits the zip to the sink it is given
 * (package-export.ts); a refusal while writing removes what was written.
 */
export async function storePackageDownload(orgId: string, siteId: string, input: { filename: string; write: (sink: ByteSink) => Promise<number> }, options: { sign?: boolean } = {}): Promise<{ id: string; token: string; expires_at: string; bytes: number; sha256: string }> {
  const sign = options.sign !== false;
  if (sign) secret();
  await sweepExpired(orgId, siteId);
  const id = randomUUID();
  const storage = await fontStorageDestination(orgId);
  const prefix = await siteMediaPrefix(orgId, siteId);
  const key = `private/${prefix}/packages/${id}`;
  const path = downloadPath(orgId, siteId, id);
  const exp = Math.floor(Date.now() / 1000) + PACKAGE_DOWNLOAD_TTL_SECONDS;
  const base = { filename: input.filename, key, storage, created_at: new Date().toISOString(), expires_at: new Date(exp * 1000).toISOString() };
  // Written first, so a request that ends while writing leaves a record the next export of the site removes.
  await getStore().setDoc(path, { ...base, bytes: 0, sha256: '', chunks: 0, complete: false } as unknown as Record<string, unknown>);
  const writer = writeChunkedFile(orgId, { storage, key, record: path }, {
    maxBytes: Number.MAX_SAFE_INTEGER, tooLarge: () => new Error('unreachable'), contentType: 'application/vnd.typeroll.package+zip',
    onChunk: storage.provider === 'datastore' ? undefined : chunks => getStore().updateDoc(path, { chunks }),
  });
  let file: ChunkedFile;
  try {
    await input.write(writer);
    file = await writer.close();
  } catch (error) {
    await writer.abort();
    throw error;
  }
  const record: DownloadRecord = { ...base, bytes: file.bytes, sha256: file.sha256, chunks: file.chunks, chunk_bytes: file.chunk_bytes, complete: true };
  await getStore().setDoc(path, record as unknown as Record<string, unknown>);
  return { id, token: sign ? signPackageDownload({ org_id: orgId, site_id: siteId, id, exp }) : '', expires_at: record.expires_at, bytes: file.bytes, sha256: file.sha256 };
}

/**
 * The stored package a token opens for this site, as a stream, or null.
 * `removeAfter`: remove the download once the last byte is read (an export
 * answered directly instead of by URL).
 */
export async function openPackageDownload(token: string | undefined, siteId: string | undefined): Promise<PackageDownloadStream | null> {
  const ticket = verifyPackageDownload(token);
  if (!ticket || ticket.site_id !== siteId) return null;
  return openStoredPackageDownload(ticket.org_id, ticket.site_id, ticket.id);
}

export interface PackageDownloadStream { body: ReadableStream<Uint8Array>; bytes: number; filename: string; sha256: string }

/**
 * A stored download as a stream, or null when it is unknown, unfinished or
 * expired. `removeAfter`: remove it once the last byte is read (the portal's
 * export, answered directly instead of by URL).
 */
export async function openStoredPackageDownload(orgId: string, siteId: string, id: string, options: { removeAfter?: boolean } = {}): Promise<PackageDownloadStream | null> {
  const record = await getStore().getDoc<DownloadRecord>(downloadPath(orgId, siteId, id));
  if (!record || Date.parse(record.expires_at) < Date.now() || record.complete === false) return null;
  const remove = options.removeAfter ? () => removeDownload(orgId, siteId, id, record) : undefined;
  const file = storedFile(orgId, siteId, id, record);
  if (file) return { body: chunkedFileStream(orgId, file, remove), bytes: record.bytes, filename: record.filename, sha256: record.sha256 };
  // A single object (downloads stored before chunks), streamed as it is.
  const storage = record.storage as Exclude<FontStorage, { provider: 'datastore' }>;
  const r2 = await storageClient(orgId, storage);
  try {
    const object = await r2.send(new GetObjectCommand({ Bucket: storage.bucket, Key: record.key }), { abortSignal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!object.Body) throw new Error('The stored package is missing');
    return { body: object.Body, bytes: record.bytes, filename: record.filename, sha256: record.sha256 };
  } finally { r2.destroy(); }
}

/** The stored package a token opens for this site, in memory, or null (tests and small packages). */
export async function readPackageDownload(token: string | undefined, siteId: string | undefined): Promise<{ bytes: Uint8Array; filename: string; sha256: string } | null> {
  const download = await openPackageDownload(token, siteId);
  if (!download) return null;
  return { bytes: new Uint8Array(await new Response(download.body).arrayBuffer()), filename: download.filename, sha256: download.sha256 };
}

export function packageDownloadUrl(request: Request, siteId: string, token: string): string {
  const base = process.env.PORTAL_PUBLIC_URL?.replace(/\/$/, '') || new URL(request.url).origin;
  return `${base}/api/v1/sites/${encodeURIComponent(siteId)}/packages/downloads/${token}`;
}
