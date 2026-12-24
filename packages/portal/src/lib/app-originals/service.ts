// Originals an app keeps for a site, in the Organization's own storage.
//
// An app that takes large working files (a video of several gigabytes, a
// camera original) holds them in its own temporary storage while it works.
// What a person wants to keep afterwards belongs on the Organization's own
// account, and the media library does not take it: a media item is published
// with the site, is read whole by a publication and is at most 25 MB. An
// original is none of that. It is never published, never listed in the media
// library and never served from a public address; it is a private file of
// the installation that stored it, read back through a short-lived signed
// address.
//
// Where they are. Only in the Organization's connected R2 bucket, never in
// platform storage: an Organization without its own storage is refused
// (`organization_storage_required`), so nothing Typeroll hosts grows with
// them. The key is `private/media/{media_id}/app-originals/{installation}/
// {original}/{name}`, beneath the site's own private prefix (lib/media-keys.ts),
// so deleting the site empties them with everything else of the site
// (lib/media/site-media-sweep.ts).
//
// How they get there. The portal cannot receive a body of that size, so the
// file goes from the uploader to storage in parts: one multipart upload, each
// part sent to a presigned address that takes exactly that part's bytes
// (the part's number and length are bound to the signature). Completing the
// upload joins the parts and compares the stored size with the declared one.
// An upload that is not completed within ORIGINAL_UPLOAD_HOURS is aborted
// and its record removed, the next time the site's originals are looked at.
//
// Whose they are. A record names its installation. An installation credential
// reaches only its own records; a site administrator reaches all of the
// site's, because the files are the Organization's.
//
// A site that moves to another Organization takes no originals: they would
// have to travel between two storage accounts in files of gigabytes. A
// transfer is refused while the site holds any (`app_originals_present`,
// lib/site-transfer/inventory.ts), and none can be added while a transfer is
// open, so the decision what to do with them is always a person's.

import { randomUUID } from 'node:crypto';
import { isArchivedSite, paths, siteTransferFrozen, siteTransferPaths, ARCHIVED_SITE_MESSAGE, SITE_TRANSFER_FROZEN_MESSAGE, type Site } from '@typeroll/shared';
import { getStore } from '../datastore';
import { siteMediaPrefix } from '../media-keys';
import {
  AbortMultipartUploadCommand, CompleteMultipartUploadCommand, CreateMultipartUploadCommand, DeleteObjectCommand, GetObjectCommand,
  HeadObjectCommand, S3ServiceError, UploadPartCommand, getSignedUrl, type S3Client,
} from '../net/s3';
import { organizationUploadTtl } from '../organization-access';
import { ConnectionError, connectionSummary, getConnection } from '../publishing/connections';
import { storageClient } from '../publishing/media-storage';
import { logSkipped } from '../runtime/error-log';

/** The largest original: 5 GiB, the largest object storage copies or takes in one request, so every later move stays one operation. */
export const ORIGINAL_MAX_BYTES = 5 * 1024 * 1024 * 1024;
/** Every part but the last. Storage wants equal parts of at least 5 MiB; 64 MiB keeps the largest original at 80 parts. */
export const ORIGINAL_PART_BYTES = 64 * 1024 * 1024;
/** How long an upload may take from its start to its completion. */
export const ORIGINAL_UPLOAD_HOURS = 24;
/** How long a presigned part address is valid. */
export const ORIGINAL_PART_URL_SECONDS = 15 * 60;
/** How long a signed read address is valid, at most and by default. */
export const ORIGINAL_READ_URL_MAX_SECONDS = 60 * 60;
export const ORIGINAL_READ_URL_SECONDS = 5 * 60;
/** Part addresses one request may ask for. */
export const ORIGINAL_PARTS_PER_REQUEST = 100;
/** What one installation, and one site with all its apps, may hold: files (unfinished uploads included) and declared bytes. */
export const ORIGINAL_LIMITS = {
  installation: { files: 500, bytes: 500 * 1024 * 1024 * 1024 },
  site: { files: 1000, bytes: 1024 * 1024 * 1024 * 1024 },
} as const;

/**
 * What an original may be: video, audio, a picture or a PDF. They are downloaded, never shown from storage, so the
 * list is about what the feature is for, not about what a browser would run; SVG stays out all the same.
 */
const ORIGINAL_TYPE = /^(?:(?:video|audio|image)\/[a-z0-9][a-z0-9.+-]{0,62}|application\/pdf)$/;
const REFUSED_TYPES = new Set(['image/svg+xml']);

export interface AppOriginal {
  installation_id: string;
  extension_id: string | null;
  filename: string;
  content_type: string;
  /** The declared size; once `ready`, also the size storage holds. */
  size_bytes: number;
  state: 'uploading' | 'ready';
  storage: { provider: 'organization_r2'; account_id: string; bucket: string; key: string };
  /** The open multipart upload; null once the original is ready. */
  upload: { id: string; part_size: number; part_count: number; expires_at: string } | null;
  /** The caller's own name for the file, unique among its installation's originals. */
  reference: string | null;
  /** What the caller said the file's SHA-256 is. Recorded and returned, not computed here. */
  declared_sha256: string | null;
  /** Storage's ETag of the joined object. */
  etag: string | null;
  created_at: string;
  created_by: string;
  completed_at: string | null;
}

export interface AppOriginalView {
  id: string;
  installation_id: string;
  extension_id: string | null;
  filename: string;
  content_type: string;
  size_bytes: number;
  state: 'uploading' | 'ready';
  reference: string | null;
  declared_sha256: string | null;
  etag: string | null;
  created_at: string;
  completed_at: string | null;
  upload?: { part_size: number; part_count: number; expires_at: string };
}

/** Who asks: an installation reaches its own originals, a site administrator (`installationId` null) all of the site's. */
export interface OriginalsCaller { orgId: string; siteId: string; installationId: string | null }

type Stored = AppOriginal & { id: string };

export const appOriginalsPath = (orgId: string, siteId: string) => `${paths.site(orgId, siteId)}/app_originals`;
const originalPath = (orgId: string, siteId: string, id: string) => `${appOriginalsPath(orgId, siteId)}/${id}`;
const refuse = (message: string, status: number, code: string, details?: Record<string, unknown>) => new ConnectionError(message, status, code, details);
const notFound = () => refuse('There is no such original on this site.', 404, 'original_not_found');
const safeSegment = (value: string) => value.replace(/[^a-zA-Z0-9._-]/g, '_');
const gib = (bytes: number) => `${Math.round(bytes / 1024 / 1024 / 1024)} GiB`;

/** The record as callers see it: never the bucket, the key or the upload id. */
export function appOriginalView(original: Stored): AppOriginalView {
  return {
    id: original.id, installation_id: original.installation_id, extension_id: original.extension_id ?? null, filename: original.filename,
    content_type: original.content_type, size_bytes: original.size_bytes, state: original.state, reference: original.reference ?? null,
    declared_sha256: original.declared_sha256 ?? null, etag: original.etag ?? null, created_at: original.created_at, completed_at: original.completed_at ?? null,
    ...(original.state === 'uploading' && original.upload ? { upload: { part_size: original.upload.part_size, part_count: original.upload.part_count, expires_at: original.upload.expires_at } } : {}),
  };
}

/** The bytes of part `number` (from 1) of an upload: every part is `part_size` long but the last. */
export function originalPartBytes(original: Pick<AppOriginal, 'size_bytes' | 'upload'>, number: number): number {
  const { part_size: size, part_count: count } = original.upload!;
  return number < count ? size : original.size_bytes - size * (count - 1);
}

const uploadExpired = (original: AppOriginal, now: number) => original.state === 'uploading' && !(Date.parse(original.upload?.expires_at ?? '') > now);

/** The Organization's own bucket, or the refusal that says originals need one. */
async function organizationBucket(orgId: string): Promise<{ provider: 'organization_r2'; account_id: string; bucket: string }> {
  const connection = await getConnection(orgId, 'cloudflare');
  if (!connectionSummary(connection).media_ready || !connection.cloudflare?.account_id || !connection.cloudflare.bucket) {
    throw refuse('Originals are stored only in the Organization\'s own storage, and this Organization has none connected. Connect Cloudflare media storage in Publishing; until then the app keeps the file where it has it.', 409, 'organization_storage_required');
  }
  return { provider: 'organization_r2', account_id: connection.cloudflare.account_id, bucket: connection.cloudflare.bucket };
}

async function withStorage<T>(orgId: string, location: AppOriginal['storage'], work: (r2: S3Client) => Promise<T>): Promise<T> {
  const r2 = await storageClient(orgId, location);
  try { return await work(r2); } finally { r2.destroy(); }
}

const missing = (error: unknown) => error instanceof S3ServiceError && (error.$metadata.httpStatusCode === 404 || error.name === 'NoSuchUpload' || error.name === 'NoSuchKey' || error.name === 'NotFound');
const signal = () => AbortSignal.timeout(30_000);

/** The site as it is now, with the refusals every change shares. */
async function writableSite(orgId: string, siteId: string, adding: boolean): Promise<Site & { id: string }> {
  const store = getStore();
  const site = await store.getDoc<Site>(paths.site(orgId, siteId));
  if (!site) throw refuse('The site no longer exists.', 404, 'site_not_found');
  if (siteTransferFrozen(site)) throw refuse(SITE_TRANSFER_FROZEN_MESSAGE, 409, 'site_transfer_in_progress');
  if (!adding) return site;
  if (isArchivedSite(site)) throw refuse(ARCHIVED_SITE_MESSAGE, 409, 'site_archived');
  // A transfer was agreed on a site without originals; none is added until it is done or cancelled.
  const active = await store.getDoc<{ transfer_id?: string }>(siteTransferPaths.active(orgId, siteId));
  if (active?.transfer_id) {
    const open = await store.getDoc<{ status?: string; expires_at?: string }>(siteTransferPaths.transfer(active.transfer_id));
    if (open && (open.status === 'executing' || (open.status === 'pending' && Date.parse(open.expires_at ?? '') > Date.now()))) {
      throw refuse('A transfer of this site to another Organization is open, and a transfer takes no originals. Store the original after the transfer, or once it is cancelled.', 409, 'site_transfer_pending');
    }
  }
  return site;
}

/** The original `id` when the caller may reach it; another installation's reads as not found. */
async function reachable(caller: OriginalsCaller, id: string): Promise<Stored> {
  if (!/^[0-9a-f-]{36}$/.test(id)) throw notFound();
  const original = await getStore().getDoc<AppOriginal>(originalPath(caller.orgId, caller.siteId, id));
  if (!original || (caller.installationId !== null && original.installation_id !== caller.installationId)) throw notFound();
  return original;
}

/** Abort what was uploaded of an unfinished original, or delete a finished one. Gone already counts as done. */
async function removeStored(orgId: string, original: AppOriginal): Promise<void> {
  await withStorage(orgId, original.storage, async r2 => {
    const { bucket: Bucket, key: Key } = original.storage;
    if (original.upload) {
      try { await r2.send(new AbortMultipartUploadCommand({ Bucket, Key, UploadId: original.upload.id }), { abortSignal: signal() }); }
      catch (error) { if (!missing(error)) throw error; }
    }
    // Also for an upload: its parts may have been joined without the record learning of it.
    await r2.send(new DeleteObjectCommand({ Bucket, Key }), { abortSignal: signal() });
  });
}

/**
 * Remove the site's uploads that were not completed in time: what storage holds of them, then the record, read
 * again just before so a completion that arrived meanwhile is kept. One that cannot be removed now stays for the
 * next look. Returns the records that remain.
 */
async function withoutExpiredUploads(orgId: string, siteId: string, originals: Stored[], now = Date.now()): Promise<Stored[]> {
  const kept: Stored[] = [];
  for (const original of originals) {
    if (!uploadExpired(original, now)) { kept.push(original); continue; }
    try {
      const path = originalPath(orgId, siteId, original.id);
      const current = await getStore().getDoc<AppOriginal>(path);
      if (!current) continue;
      if (!uploadExpired(current, now)) { kept.push(current); continue; }
      // Nothing completes an upload once its time is over (openUpload), so the record cannot become ready meanwhile.
      await removeStored(orgId, current);
      await getStore().deleteDoc(path);
    } catch (error) { logSkipped('app-originals/withoutExpiredUploads', error); kept.push(original); }
  }
  return kept;
}

export interface OriginalsUsage { files: number; bytes: number; limit_files: number; limit_bytes: number }
const usage = (originals: AppOriginal[], limit: { files: number; bytes: number }): OriginalsUsage =>
  ({ files: originals.length, bytes: originals.reduce((sum, original) => sum + original.size_bytes, 0), limit_files: limit.files, limit_bytes: limit.bytes });

export interface StartOriginalInput { filename?: unknown; content_type?: unknown; size?: unknown; sha256?: unknown; reference?: unknown }
export interface StartedOriginal { original: AppOriginalView; existing: boolean }

/**
 * Start an original: reserve its record and key and open the multipart upload. With a `reference` the installation
 * already used for the same file, that original is returned instead, so a repeated request stores nothing twice.
 */
export async function startAppOriginal(caller: OriginalsCaller & { installationId: string; extensionId: string | null; actor: string }, input: StartOriginalInput): Promise<StartedOriginal> {
  const { orgId, siteId, installationId } = caller;
  const filename = typeof input.filename === 'string' ? (input.filename.split(/[\\/]/).pop() ?? '').trim() : '';
  if (!filename || filename.length > 255) throw refuse('filename is required: the file\'s name, at most 255 characters.', 400, 'original_filename_required');
  const contentType = typeof input.content_type === 'string' ? input.content_type.split(';')[0]!.trim().toLowerCase() : '';
  if (!ORIGINAL_TYPE.test(contentType) || REFUSED_TYPES.has(contentType)) {
    throw refuse(`${contentType || 'A file without a content type'} cannot be stored as an original. Originals are video, audio, pictures (not SVG) and PDF.`, 415, 'original_type_unsupported');
  }
  const size = input.size;
  if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 1) throw refuse('size is required: the file\'s exact byte length. The parts must add up to exactly this.', 400, 'original_size_required');
  if (size > ORIGINAL_MAX_BYTES) throw refuse(`The file is larger than ${gib(ORIGINAL_MAX_BYTES)}, the largest original.`, 413, 'original_too_large', { max_bytes: ORIGINAL_MAX_BYTES });
  const sha256 = input.sha256 === undefined || input.sha256 === null ? null : typeof input.sha256 === 'string' && /^[a-f0-9]{64}$/i.test(input.sha256) ? input.sha256.toLowerCase() : undefined;
  if (sha256 === undefined) throw refuse('sha256 must be the file\'s SHA-256 as 64 hexadecimal characters, or be left out.', 400, 'original_sha256_invalid');
  const reference = input.reference === undefined || input.reference === null ? null : typeof input.reference === 'string' && /^[A-Za-z0-9._:-]{1,200}$/.test(input.reference) ? input.reference : undefined;
  if (reference === undefined) throw refuse('reference must be 1 to 200 characters of letters, digits, ".", "_", ":" and "-", or be left out.', 400, 'original_reference_invalid');

  await writableSite(orgId, siteId, true);
  await organizationUploadTtl(orgId);
  const bucket = await organizationBucket(orgId);
  const store = getStore(), collection = appOriginalsPath(orgId, siteId);
  const held = await withoutExpiredUploads(orgId, siteId, await store.listDocs<AppOriginal>(collection));
  const own = held.filter(original => original.installation_id === installationId);
  const same = reference === null ? null : own.find(original => original.reference === reference);
  if (same) {
    if (same.filename !== filename || same.content_type !== contentType || same.size_bytes !== size) {
      throw refuse('This installation already stored another file under this reference. Use a new reference, or delete that original first.', 409, 'original_reference_conflict', { original_id: same.id });
    }
    return { original: appOriginalView(same), existing: true };
  }
  for (const [scope, originals] of [['installation', own], ['site', held]] as const) {
    const limit = ORIGINAL_LIMITS[scope], now = usage(originals, limit);
    if (now.files + 1 > limit.files || now.bytes + size > limit.bytes) {
      throw refuse(scope === 'installation'
        ? `This app already holds ${now.files} originals (${gib(now.bytes)}) on this site; it may hold ${limit.files} and ${gib(limit.bytes)}. Delete originals that are no longer needed.`
        : `The apps of this site already hold ${now.files} originals (${gib(now.bytes)}); a site may hold ${limit.files} and ${gib(limit.bytes)}. Delete originals that are no longer needed.`,
      409, 'original_quota_reached', { scope, ...now });
    }
  }

  const id = randomUUID();
  const key = `private/${await siteMediaPrefix(orgId, siteId)}/app-originals/${safeSegment(installationId)}/${id}/${safeSegment(filename).slice(0, 100)}`;
  const storage: AppOriginal['storage'] = { ...bucket, key };
  const partCount = Math.ceil(size / ORIGINAL_PART_BYTES);
  return withStorage(orgId, storage, async r2 => {
    const created = await r2.send(new CreateMultipartUploadCommand({ Bucket: storage.bucket, Key: key, ContentType: contentType, CacheControl: 'private, no-store' }), { abortSignal: signal() });
    const record: AppOriginal = {
      installation_id: installationId, extension_id: caller.extensionId, filename, content_type: contentType, size_bytes: size, state: 'uploading', storage,
      upload: { id: created.UploadId, part_size: ORIGINAL_PART_BYTES, part_count: partCount, expires_at: new Date(Date.now() + ORIGINAL_UPLOAD_HOURS * 3_600_000).toISOString() },
      reference, declared_sha256: sha256, etag: null, created_at: new Date().toISOString(), created_by: caller.actor, completed_at: null,
    };
    try {
      if (!await store.createDocIfMissing(originalPath(orgId, siteId, id), record as unknown as Record<string, unknown>)) throw new Error('The original\'s record already exists');
    } catch (error) {
      // Nothing names the upload now: abort it, so no part can be sent to it.
      await r2.send(new AbortMultipartUploadCommand({ Bucket: storage.bucket, Key: key, UploadId: created.UploadId }), { abortSignal: signal() }).catch(reason => logSkipped('app-originals/startAppOriginal/abort', reason));
      throw error;
    }
    return { original: appOriginalView({ ...record, id }), existing: false };
  });
}

/** The open upload of `id`, or the refusal that says why no part can be sent. */
async function openUpload(caller: OriginalsCaller, id: string): Promise<Stored & { upload: NonNullable<AppOriginal['upload']> }> {
  const original = await reachable(caller, id);
  if (original.state !== 'uploading' || !original.upload) throw refuse('This original is complete; it takes no more parts.', 409, 'original_already_complete');
  if (uploadExpired(original, Date.now())) throw refuse(`This upload was not completed within ${ORIGINAL_UPLOAD_HOURS} hours and is closed. Delete it and start again.`, 410, 'original_upload_expired');
  return original as Stored & { upload: NonNullable<AppOriginal['upload']> };
}

export interface OriginalPartAddress { part_number: number; size: number; upload_url: string }

/**
 * Presigned addresses for parts of an open upload. Each takes one PUT of exactly `size` bytes for that part number:
 * both are bound to the signature, so the upload can become neither larger than declared nor another object.
 */
export async function appOriginalPartAddresses(caller: OriginalsCaller, id: string, numbers: unknown): Promise<{ parts: OriginalPartAddress[]; expires_in: number }> {
  if (!Array.isArray(numbers) || !numbers.length || numbers.length > ORIGINAL_PARTS_PER_REQUEST) {
    throw refuse(`part_numbers must list 1 to ${ORIGINAL_PARTS_PER_REQUEST} part numbers.`, 400, 'original_parts_invalid');
  }
  await writableSite(caller.orgId, caller.siteId, true);
  const original = await openUpload(caller, id);
  const wanted = [...new Set(numbers)];
  if (wanted.length !== numbers.length || wanted.some(number => typeof number !== 'number' || !Number.isInteger(number) || number < 1 || number > original.upload.part_count)) {
    throw refuse(`This upload has parts 1 to ${original.upload.part_count}; name each at most once.`, 400, 'original_parts_invalid', { part_count: original.upload.part_count });
  }
  const left = Math.floor((Date.parse(original.upload.expires_at) - Date.now()) / 1000);
  const expiresIn = Math.max(1, Math.min(await organizationUploadTtl(caller.orgId, ORIGINAL_PART_URL_SECONDS), left));
  return withStorage(caller.orgId, original.storage, async r2 => ({
    parts: await Promise.all((wanted as number[]).map(async number => {
      const size = originalPartBytes(original, number);
      return { part_number: number, size, upload_url: await getSignedUrl(r2, new UploadPartCommand({ Bucket: original.storage.bucket, Key: original.storage.key, UploadId: original.upload.id, PartNumber: number, ContentLength: size }),
        { expiresIn, signableHeaders: new Set(['content-length']) }) };
    })),
    expires_in: expiresIn,
  }));
}

/**
 * Join the parts and make the original readable. `parts` names every part with the ETag storage answered its PUT
 * with. The stored size must be the declared one; an object of another size is deleted and the original with it.
 * Completing a complete original answers with it again.
 */
export async function completeAppOriginal(caller: OriginalsCaller, id: string, parts: unknown): Promise<AppOriginalView> {
  const found = await reachable(caller, id);
  if (found.state === 'ready') return appOriginalView(found);
  await writableSite(caller.orgId, caller.siteId, true);
  const original = await openUpload(caller, id);
  const count = original.upload.part_count;
  const listed = Array.isArray(parts) && parts.length === count ? parts.map(part => ({ PartNumber: (part as { part_number?: unknown } | null)?.part_number, ETag: (part as { etag?: unknown } | null)?.etag })) : null;
  const valid = listed?.every(part => typeof part.PartNumber === 'number' && Number.isInteger(part.PartNumber) && part.PartNumber >= 1 && part.PartNumber <= count &&
    typeof part.ETag === 'string' && /^"?[A-Za-z0-9+\/=_-]{1,128}"?$/.test(part.ETag)) && new Set(listed.map(part => part.PartNumber)).size === count;
  if (!listed || !valid) throw refuse(`parts must name each of the upload's ${count} parts once, as { part_number, etag } with the ETag storage answered that part with.`, 400, 'original_parts_invalid', { part_count: count });
  const ordered = (listed as Array<{ PartNumber: number; ETag: string }>).sort((a, b) => a.PartNumber - b.PartNumber);
  const path = originalPath(caller.orgId, caller.siteId, id), { bucket: Bucket, key: Key } = original.storage;
  return withStorage(caller.orgId, original.storage, async r2 => {
    let etag: string | null = null;
    try {
      etag = (await r2.send(new CompleteMultipartUploadCommand({ Bucket, Key, UploadId: original.upload.id, MultipartUpload: { Parts: ordered } }), { abortSignal: AbortSignal.timeout(120_000) })).ETag ?? null;
    } catch (error) {
      // Gone: an earlier completion joined the parts and its answer was lost. The object below says whether it did.
      if (!(error instanceof S3ServiceError) || error.name !== 'NoSuchUpload') {
        if (error instanceof S3ServiceError && error.$metadata.httpStatusCode >= 400 && error.$metadata.httpStatusCode < 500) {
          throw refuse('Storage could not join the parts: one is missing, has another ETag than listed, or has another size than its address was signed for. Send that part again and complete once more.', 422, 'original_parts_rejected', { reason: error.name });
        }
        throw error;
      }
    }
    let stored: { ContentLength?: number; ETag?: string };
    try { stored = await r2.send(new HeadObjectCommand({ Bucket, Key }), { abortSignal: signal() }); }
    catch (error) {
      if (!missing(error)) throw error;
      throw refuse('Storage holds neither this upload nor its file. Delete the original and start again.', 410, 'original_upload_expired');
    }
    if (stored.ContentLength !== original.size_bytes) {
      // Not the declared file. Nothing of it is kept.
      await r2.send(new DeleteObjectCommand({ Bucket, Key }), { abortSignal: signal() });
      await getStore().deleteDoc(path);
      throw refuse(`The stored file is ${stored.ContentLength ?? 'an unknown number of'} bytes, not the ${original.size_bytes} declared. It was removed; start the original again.`, 422, 'original_integrity_failed');
    }
    await getStore().compareAndUpdateDoc<AppOriginal>(path, current => current.state === 'uploading' && current.upload?.id === original.upload.id,
      { state: 'ready', upload: null, etag: etag ?? stored.ETag ?? null, completed_at: new Date().toISOString() });
    // Whoever completed it (this request, or one beside it): what counts is that it is ready now.
    const current = await getStore().getDoc<AppOriginal>(path);
    if (current?.state === 'ready') return appOriginalView(current);
    throw notFound();
  });
}

/** The originals the caller reaches, newest first, with how much of the installation's allowance they use. */
export async function listAppOriginals(caller: OriginalsCaller, filter: { installationId?: string | null; reference?: string | null } = {}): Promise<{ originals: AppOriginalView[]; usage: OriginalsUsage }> {
  const all = await withoutExpiredUploads(caller.orgId, caller.siteId, await getStore().listDocs<AppOriginal>(appOriginalsPath(caller.orgId, caller.siteId)));
  const installation = caller.installationId ?? filter.installationId ?? null;
  const reached = installation === null ? all : all.filter(original => original.installation_id === installation);
  const shown = filter.reference ? reached.filter(original => original.reference === filter.reference) : reached;
  return {
    originals: shown.sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0)).map(appOriginalView),
    usage: usage(reached, installation === null ? ORIGINAL_LIMITS.site : ORIGINAL_LIMITS.installation),
  };
}

export async function readAppOriginal(caller: OriginalsCaller, id: string): Promise<AppOriginalView> {
  return appOriginalView(await reachable(caller, id));
}

/**
 * A signed address that reads a complete original for `seconds` (ORIGINAL_READ_URL_SECONDS by default). Storage
 * answers byte ranges on it, and sends the file as a download under its own name: it is never shown from storage.
 */
export async function appOriginalReadUrl(caller: OriginalsCaller, id: string, seconds: unknown = ORIGINAL_READ_URL_SECONDS): Promise<{ read_url: string; expires_in: number; original: AppOriginalView }> {
  if (typeof seconds !== 'number' || !Number.isInteger(seconds) || seconds < 1 || seconds > ORIGINAL_READ_URL_MAX_SECONDS) {
    throw refuse(`expires_in must be a whole number of seconds from 1 to ${ORIGINAL_READ_URL_MAX_SECONDS}.`, 400, 'original_expiry_invalid');
  }
  const original = await reachable(caller, id);
  if (original.state !== 'ready') throw refuse('This original is not complete yet, so it cannot be read.', 409, 'original_not_ready');
  const read_url = await withStorage(caller.orgId, original.storage, r2 => getSignedUrl(r2, new GetObjectCommand({ Bucket: original.storage.bucket, Key: original.storage.key,
    ResponseCacheControl: 'private, no-store', ResponseContentType: original.content_type,
    ResponseContentDisposition: `attachment; filename="${safeSegment(original.filename).slice(0, 100)}"` }), { expiresIn: seconds }));
  return { read_url, expires_in: seconds, original: appOriginalView(original) };
}

/** Delete an original: what storage holds of it first (an open upload is aborted), then its record. */
export async function deleteAppOriginal(caller: OriginalsCaller, id: string): Promise<AppOriginalView> {
  const original = await reachable(caller, id);
  await writableSite(caller.orgId, caller.siteId, false);
  await removeStored(caller.orgId, original);
  await getStore().deleteDoc(originalPath(caller.orgId, caller.siteId, id));
  return appOriginalView(original);
}

/**
 * What a site holds, for the decisions that depend on it (a transfer to another Organization). Uploads that were
 * not completed in time are removed first, as on every other look, so an abandoned upload holds nothing up.
 */
export async function appOriginalsHeld(orgId: string, siteId: string): Promise<{ files: number; unfinished: number; bytes: number }> {
  const originals = await withoutExpiredUploads(orgId, siteId, await getStore().listDocs<AppOriginal>(appOriginalsPath(orgId, siteId)));
  return { files: originals.length, unfinished: originals.filter(original => original.state === 'uploading').length, bytes: originals.reduce((sum, original) => sum + (original.size_bytes || 0), 0) };
}
