// One upload, whatever storage the site uses: grant a direct upload, and, for
// callers that cannot reach the storage host themselves, store bytes received
// by Typeroll through that same grant and finalize them.
//
// Organization storage (connected Cloudflare, customer publishing) keeps the
// original private; the platform bucket stores it publicly at its key, staging
// an SVG privately until finalize has sanitized it. The v1 upload-url and
// finalize routes and upload links (upload-links.ts) all come through here.

import { fallBack, ignoreError, logSkipped } from '../runtime/error-log';
import crypto from 'node:crypto';
import { canonicalMediaType, paths, unsupportedUploadReason, uploadTooLargeReason, type Media, type Site } from '@typeroll/shared';
import { getStore } from '../datastore';
import { siteMediaPrefix } from '../media-keys';
import { organizationUploadTtl } from '../organization-access';
import { usesPrivateMedia } from '../publishing/media-policy';
import { createMediaUpload, directUploadSignedHeaders, storageClient } from '../publishing/media-storage';
import { DeleteObjectCommand } from '../net/s3';
import { requestMediaMigration } from '../publishing/media-migration';
import { ConnectionError } from '../publishing/connections';
import { withMediaExtension } from './file-types';
import { finalizeOrganizationMedia, platformSvgStaging, requiresSvgSanitization, SVG_MEDIA_TYPE } from './svg-media';
import { finalizeMedia, MediaIntegrityError } from '../media-finalize';

export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

export interface UploadRequest {
  orgId: string;
  siteId: string;
  site: Pick<Site, 'publishing_mode'>;
  filename: string;
  contentType: string;
  /** Exact byte length; the grant binds it. Optional in the type only because it arrives as request data. */
  size?: number;
  altText?: string;
  /** Recorded as uploaded_by. */
  actor: string;
}

export interface MintedUpload {
  uploadUrl: string;
  cdnUrl: string;
  key: string;
  mediaId: string;
  /** The stored name: the type's extension is appended when it was missing. */
  filename: string;
  expiresIn: number;
  /** Organization storage provider; absent for the platform bucket. */
  storage?: string;
}

/** A refusal of the request itself (size, type, configuration), as opposed to a storage failure. */
export class UploadRequestError extends ConnectionError {}

function sanitize(name: string): string {
  return name.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 100);
}

function platformConfig() {
  const accountId = process.env.R2_ACCOUNT_ID, bucket = process.env.R2_BUCKET, publicBase = process.env.R2_PUBLIC_BASE_URL;
  const accessKeyId = process.env.R2_ACCESS_KEY_ID, secretAccessKey = process.env.R2_SECRET_ACCESS_KEY;
  if (!accountId || !bucket || !publicBase) throw new UploadRequestError('R2 is not configured on this server (set R2_ACCOUNT_ID, R2_BUCKET, R2_PUBLIC_BASE_URL).', 503);
  return { accountId, bucket, publicBase, accessKeyId: accessKeyId ?? '', secretAccessKey: secretAccessKey ?? '' };
}

/** Grant a direct upload and record the media item it will become. */
export async function mintMediaUpload(input: UploadRequest): Promise<MintedUpload> {
  const { orgId, siteId, size } = input;
  const contentType = canonicalMediaType(input.contentType);
  if (!input.filename || !contentType) throw new UploadRequestError('filename and content_type are required', 400);
  if (size && size > MAX_UPLOAD_BYTES) throw new UploadRequestError(uploadTooLargeReason(size)!, 413, 'media_too_large');
  // Also refuses an Office file with macros (.docm) by its name.
  const refused = unsupportedUploadReason(contentType, String(input.filename));
  if (refused) throw new UploadRequestError(refused, 415, 'media_type_unsupported');
  // Static website hosts serve media by file extension: a name without the
  // type's extension gets it appended (415 for a type that cannot be published).
  const filename = withMediaExtension(String(input.filename), contentType);

  // Every grant binds the declared type and exact byte length, so the PUT
  // cannot store other content (every key in the platform bucket is public)
  // or a file of another size (organization and draft storage).
  if (!Number.isSafeInteger(size) || size! < 1 || size! > MAX_UPLOAD_BYTES) {
    throw new UploadRequestError(`size is required: the file's exact byte length (1 to ${MAX_UPLOAD_BYTES}). The upload must send exactly this Content-Length.`, 400, 'media_size_required');
  }
  if (await usesPrivateMedia(orgId, input.site)) {
    const uploaded = await createMediaUpload(orgId, siteId, { filename, contentType, size: size!, altText: input.altText, actor: input.actor });
    return { uploadUrl: uploaded.uploadUrl, cdnUrl: uploaded.cdnUrl, key: uploaded.key, mediaId: uploaded.mediaId, filename: uploaded.filename,
      expiresIn: uploaded.expiresIn, storage: uploaded.storage };
  }
  const { accountId, bucket, publicBase } = platformConfig();
  const prefix = await siteMediaPrefix(orgId, siteId);
  const key = `${prefix}/${Date.now()}-${sanitize(filename)}`;
  // An SVG is PUT to private staging and only its sanitized bytes are published at `key` by finalize.
  const staging = requiresSvgSanitization({ mime_type: contentType, filename }) ? platformSvgStaging(prefix, sanitize(filename)) : null;
  const { S3Client, PutObjectCommand, getSignedUrl } = await import('../net/s3');
  const r2 = new S3Client({
    region: 'auto',
    endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
    credentials: { accessKeyId: process.env.R2_ACCESS_KEY_ID!, secretAccessKey: process.env.R2_SECRET_ACCESS_KEY! },
  });
  const expiresIn = await organizationUploadTtl(orgId);
  const uploadUrl = await getSignedUrl(
    r2,
    new PutObjectCommand({ Bucket: staging?.bucket ?? bucket, Key: staging?.key ?? key, ContentType: contentType, ContentLength: size }),
    { expiresIn, signableHeaders: directUploadSignedHeaders() },
  );
  const cdnUrl = `${publicBase.replace(/\/$/, '')}/${key}`;
  const mediaId = await getStore().addDoc(paths.media(orgId, siteId), {
    filename,
    cdn_url: cdnUrl,
    r2_key: key,
    mime_type: staging ? SVG_MEDIA_TYPE : contentType,
    ...(staging ? { svg_staging_key: staging.key } : {}),
    size_bytes: size,
    alt_text: input.altText ?? undefined,
    uploaded_by: input.actor,
    created_at: new Date().toISOString(),
  });
  return { uploadUrl, cdnUrl, key, mediaId, filename, expiresIn };
}

/**
 * Verify and freeze an uploaded file. `expectedSha256` compares the stored
 * bytes; a mismatch, or a picture whose bytes are not image data, is a
 * MediaIntegrityError carrying its code (organization storage reports the
 * same refusals as a ConnectionError with that code).
 */
export async function finalizeMediaUpload(orgId: string, siteId: string, mediaId: string, expectedSha256?: string): Promise<unknown> {
  const media = await getStore().getDoc<{ storage?: unknown }>(`${paths.media(orgId, siteId)}/${mediaId}`);
  if (media?.storage) return finalizeOrganizationMedia(orgId, siteId, mediaId, expectedSha256);
  const config = platformConfig();
  if (!config.accessKeyId || !config.secretAccessKey) throw new ConnectionError('R2 is not configured on this server', 503);
  const result = await finalizeMedia(orgId, siteId, mediaId, config, { expectedSha256 });
  await requestMediaMigration(orgId, siteId);
  return result;
}

export interface StoredUpload {
  media_id: string;
  cdn_url: string;
  filename: string;
  content_type: string;
  size_bytes: number;
  /** sha256 (hex) of the bytes Typeroll received and stored. */
  sha256: string;
  finalize: unknown;
}

/**
 * Store bytes that reached Typeroll: grant the upload for their exact size
 * and type, send them to storage, then finalize against their own sha256.
 * `expectedSha256` is the sender's hash of the file; a different file is
 * refused before anything is stored. When finalize refuses the stored file
 * (422 media_not_an_image, for example), the record and its objects are
 * deleted again and the refusal is thrown with its own code.
 */
export async function storeMediaBytes(input: Omit<UploadRequest, 'size'> & { bytes: Uint8Array; expectedSha256?: string }): Promise<StoredUpload> {
  const { bytes } = input;
  const contentType = canonicalMediaType(input.contentType);
  if (bytes.byteLength < 1) throw new ConnectionError('The file is empty.', 400, 'media_empty');
  if (bytes.byteLength > MAX_UPLOAD_BYTES) throw new ConnectionError(uploadTooLargeReason(bytes.byteLength)!, 413, 'media_too_large');
  const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  const expected = input.expectedSha256?.trim().toLowerCase();
  if (expected && expected !== sha256) {
    throw new ConnectionError(`The file Typeroll received does not match the sha256 that was sent (received ${sha256}). Send it again.`, 422, 'media_integrity_failed');
  }
  const minted = await mintMediaUpload({ ...input, contentType, size: bytes.byteLength });
  const put = await fetch(minted.uploadUrl, { method: 'PUT', headers: { 'Content-Type': contentType }, body: bytes as BodyInit }).catch(fallBack('direct-upload/storeMediaBytes/fetch', null));
  if (!put?.ok) {
    // A retry mints a new record: remove this one so no "Pending" item is left behind.
    await discardRefusedUpload(input.orgId, input.siteId, minted.mediaId).catch(ignoreError('direct-upload/storeMediaBytes/discardRefusedUpload'));
    throw new ConnectionError(put ? `Storage refused the file (${put.status}). Try again.` : 'Storage could not be reached. Try again.', 502, 'media_storage_failed');
  }
  let finalize: unknown;
  try {
    finalize = await finalizeMediaUpload(input.orgId, input.siteId, minted.mediaId, sha256);
  } catch (error) {
    const refusal = finalizeRefusal(error);
    if (!refusal) throw error;
    // Sending the same bytes again would be refused again, and a retry mints
    // a new record: remove this one so no "Pending" item is left behind.
    await discardRefusedUpload(input.orgId, input.siteId, minted.mediaId);
    throw refusal;
  }
  return { media_id: minted.mediaId, cdn_url: minted.cdnUrl, filename: minted.filename, content_type: contentType, size_bytes: bytes.byteLength, sha256, finalize };
}

/**
 * A finalize failure that is about the file itself (the refusals the portal's
 * uploader also deletes the record for, lib/media/client-upload.ts), as the
 * ConnectionError to report with its specific code; null for anything else.
 */
function finalizeRefusal(error: unknown): ConnectionError | null {
  if (error instanceof MediaIntegrityError) return new ConnectionError(error.message, 422, error.code);
  if (!(error instanceof ConnectionError)) return null;
  if (error.status === 415 || error.status === 422) return error;
  return error.status === 400 && (error.code === 'media_svg_invalid' || error.code === 'media_extension_mismatch') ? error : null;
}

/**
 * Delete a record minted for a refused upload and the objects its bytes were
 * stored at. A record that became ready meanwhile is left alone: its original
 * is content-addressed and may be shared with another record.
 */
async function discardRefusedUpload(orgId: string, siteId: string, mediaId: string): Promise<void> {
  const path = `${paths.media(orgId, siteId)}/${mediaId}`;
  const store = getStore();
  const media = await store.getDoc<Media & { svg_staging_key?: string | null }>(path);
  if (!media || media.storage?.state === 'ready') return;
  await store.deleteDoc(path);
  const failed: string[] = [];
  const { deleteMediaObjects } = await import('../media-deletion');
  const removed = await deleteMediaObjects(orgId, { ...media, id: mediaId }).catch(error => ({ failed: [{ key: media.r2_key ?? '', reason: String(error) }] }));
  failed.push(...removed.failed.map(entry => entry.key));
  if (media.svg_staging_key) {
    // Platform storage stages an SVG in the private bucket until finalize publishes it.
    try {
      const staging = await storageClient(orgId, { provider: 'draft_r2', account_id: process.env.R2_ACCOUNT_ID ?? '', bucket: process.env.R2_PRIVATE_BUCKET ?? '' });
      try { await staging.send(new DeleteObjectCommand({ Bucket: process.env.R2_PRIVATE_BUCKET!, Key: media.svg_staging_key }), { abortSignal: AbortSignal.timeout(20_000) }); }
      finally { staging.destroy(); }
    } catch (error) { logSkipped('direct-upload/discardRefusedUpload/storageClient', error); failed.push(media.svg_staging_key); }
  }
  if (failed.length) console.warn(`[direct-upload] refused upload ${mediaId} of site ${siteId}: record removed, ${failed.length} stored object(s) could not be deleted`);
}
