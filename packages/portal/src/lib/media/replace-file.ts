// Replace the bytes behind one library file and keep its identity.
//
// The person uploads the new file through the normal flow (upload-url, PUT,
// finalize), which gives a verified temporary record. Its content then moves
// onto the library file: same media id, filename, library address (`cdn_url`,
// the private content route, which already serves by record id) and
// descriptions, so every Page that uses the file shows the new bytes in
// previews at once. The temporary record is deleted in the same guarded
// transaction; its objects now belong to the library file.
//
// Published copies are never touched here. Publishing stays an explicit act,
// and public media URLs are immutable per byte identity: the build writes each
// public object once (If-None-Match), serves it with a one-year `immutable`
// Cache-Control, and `media_public_paths` binds a public name to its sha256
// for good. So the next publication does not put the new bytes at the old
// public URL; allocatePublicMediaPaths gives them the next free name
// (`photo-2.jpg`), rewrites every reference to it, and earlier publications
// keep serving the old bytes at the old URL. No URL ever changes its bytes,
// so no cache purge is needed or made.

import { paths, type Media } from '@typeroll/shared';
import { getStore } from '../datastore';
import { ConnectionError } from '../publishing/connections';
import { deleteMediaObjects, type MediaDeletionResult } from '../media-deletion';
import {
  applyCopyRemoval, copyScope, emptySubject, existingClaims, findCopies, findMediaReferences, identityUrls, mediaIdentity,
  privateCopiesSummary, validMediaId,
} from './public-copies';
import { mediaNameMatchesType, mediaTypeEssence, passiveTypeForName, requiresSvgSanitization } from './file-types';
import { preferredPublicMediaPath } from './public-path';
import { withMediaFileOperation } from './file-publication';

type ContentRecord = Media & Record<string, unknown>;

/**
 * Fields that describe the stored bytes and their processing state. They move
 * from the uploaded record to the library file, and are removed from it when
 * the upload has none (old dimensions or prepared variants would describe
 * the old bytes). Everything else (identity, names, addresses, descriptions,
 * publication history) stays with the library file.
 */
const CONTENT_FIELDS = [
  'storage', 'r2_key', 'sha256', 'size_bytes', 'width', 'height', 'mime_type', 'variants',
  'preparation_pending', 'preparation', 'prepared_width', 'prepared_image',
  'svg_sanitized', 'svg_staging_key', 'svg_unsanitized', 'migration_source',
  'migration_failed', 'migration_error', 'migration_failures', 'migration_retry_at',
  'import_pending', 'import_rejected', 'import_error', 'import_error_code', 'import_failures', 'import_retry_at',
] as const;

const SHA256 = /^[a-f0-9]{64}$/;

export interface ReplaceFileCleanup {
  /** sha256 of the bytes the library file had before. */
  previous_sha256: string | null;
  /**
   * `removed`: the old private objects were deleted (best effort; see failed).
   * `kept_for_publications`: an earlier publication may still serve the old
   * bytes, and its next rebuild reads them from the private original, so they
   * stay. `none`: there was nothing to remove (the same bytes, or no storage).
   */
  state: 'removed' | 'kept_for_publications' | 'none';
  private_objects: MediaDeletionResult;
  prepared_variants: ReturnType<typeof privateCopiesSummary> | null;
  warnings: string[];
}

export interface ReplaceFileResult {
  media: Media;
  cleanup: ReplaceFileCleanup;
}

function refuse(message: string, status: number, code: string): never {
  throw new ConnectionError(message, status, code);
}

/** The type a record's bytes have, for records stored before mime_type was recorded. */
function recordType(media: Media): string {
  return mediaTypeEssence(media.mime_type) || mediaTypeEssence(passiveTypeForName(media.filename ?? ''));
}

/** Whether an earlier publication (website or explicit PDF) may have served these exact bytes. */
function mayBePublished(media: Media): boolean {
  const sha = media.sha256;
  return !!media.published_url || !!media.published_path ||
    (!!sha && (media.public_path_allocation?.sha256 === sha || (media.public_path_history ?? []).some(old => old.sha256 === sha) || media.file_publication?.sha256 === sha));
}

/** The library file with the uploaded file's content; its own identity, names and history stay. */
export function replacedContent(original: ContentRecord, upload: ContentRecord, now: string): Record<string, unknown> {
  const { id: _id, ...next } = original as Record<string, unknown>;
  for (const field of CONTENT_FIELDS) delete next[field];
  for (const field of CONTENT_FIELDS) if (upload[field] !== undefined) next[field] = upload[field];
  // Demo content is cleared once the file is replaced (Media.demo).
  delete next.demo;
  // Records named before allocation existed carry no claim on their public
  // name. When their old bytes may be live, reserve that name for the old
  // bytes, so the next publication gives the new bytes a new address instead
  // of writing different bytes to a URL caches keep for a year.
  const oldSha = original.sha256;
  if (oldSha && SHA256.test(oldSha) && oldSha !== upload.sha256 && !original.public_path_allocation && mayBePublished(original)) {
    try {
      const path = preferredPublicMediaPath(original);
      const history = [...(original.public_path_history ?? [])];
      if (!history.some(old => old.path === path && old.sha256 === oldSha)) history.push({ path, sha256: oldSha });
      next.public_path_history = history;
    } catch { /* A name that cannot be published reserves nothing. */ }
  }
  next.updated_at = now;
  return next;
}

/**
 * Move the verified upload `uploadId` onto the library file `mediaId`, delete
 * the upload's record, then remove the library file's old private objects
 * (best effort, after the swap; objects another record or an earlier
 * publication still needs are kept). Never touches published copies.
 */
export async function replaceMediaFile(orgId: string, siteId: string, mediaId: string, uploadId: unknown): Promise<ReplaceFileResult> {
  if (uploadId === undefined || uploadId === null || uploadId === '') refuse('Send upload_media_id: the id of the finalized upload that holds the new file.', 400, 'upload_media_id_required');
  if (!validMediaId(mediaId) || !validMediaId(uploadId)) refuse('Use valid media IDs from this site.', 400, 'invalid_media_id');
  if (uploadId === mediaId) refuse('Upload the new file first, then send its id as upload_media_id.', 400, 'media_replace_same_file');
  const store = getStore();
  const path = (id: string) => `${paths.media(orgId, siteId)}/${id}`;
  if (!await store.getDoc(path(mediaId))) refuse('Media not found on this site.', 404, 'media_not_found');

  // The file-operation lease keeps an explicit PDF publication or a removal of
  // this file from running while its bytes change.
  const swapped = await withMediaFileOperation(orgId, siteId, mediaId, async () => {
    const [original, upload] = await Promise.all([store.getDoc<ContentRecord>(path(mediaId)), store.getDoc<ContentRecord>(path(uploadId))]);
    if (!original) refuse('Media not found on this site.', 404, 'media_not_found');
    if (!upload) refuse('The uploaded file was not found on this site. Upload it again.', 404, 'media_not_found');
    if (original.replacement_media_id) refuse('This file is shown as another library file. Clear that replacement before replacing its file.', 409, 'media_replaced');
    // A record without storage is a file in the platform's public bucket: its
    // library address is the public URL of those exact bytes, which cannot
    // serve different bytes. Such files move to private storage first.
    if (!original.storage || !upload.storage) refuse('This file is stored at its own public address, so its file cannot be replaced in place. Upload the new file as a new library file instead, or connect organization storage so the library moves to private storage first.', 409, 'media_storage_unsupported');
    const svgReady = !requiresSvgSanitization(upload) || (upload as { svg_sanitized?: { sha256?: string } }).svg_sanitized?.sha256 === upload.sha256;
    if (upload.storage.state !== 'ready' || !SHA256.test(upload.sha256 ?? '') || !svgReady) refuse('Finish uploading and verifying the new file first.', 409, 'media_not_ready');
    // The filename and its extension stay, and static hosts serve a file by
    // its extension, so the new bytes must be the same kind of file.
    const expected = recordType(original), actual = mediaTypeEssence(upload.mime_type);
    if (!actual || (expected ? expected !== actual : !mediaNameMatchesType(original.filename, actual)))
      refuse(`Choose a file of the same type (${expected || 'the type of its name'}). The new file is ${actual || 'of an unknown type'}.`, 409, 'media_type_mismatch');
    // The upload's record is deleted, so it must be a temporary record nothing uses yet.
    if (upload.replacement_media_id || mayBePublished(upload) || upload.public_path_allocation)
      refuse('The uploaded file is already a library file in use. Upload the new file again and use that upload.', 409, 'media_upload_in_use');
    const [forwarded, references] = await Promise.all([
      store.listDocs<Media>(paths.media(orgId, siteId), { filters: [{ field: 'replacement_media_id', op: '==', value: uploadId }] }),
      findMediaReferences(orgId, siteId, { urls: identityUrls(mediaIdentity(upload)), mediaIds: [uploadId] }),
    ]);
    if (forwarded.length || references.content_total || references.redirects.length)
      refuse('The uploaded file is already used on this site. Upload the new file again and use that upload.', 409, 'media_upload_in_use');

    const data = replacedContent(original, upload, new Date().toISOString());
    // One guarded transaction: a concurrent change to either record (another
    // replacement, a finalize, a metadata edit) refuses the swap instead of
    // losing it, and the upload's record goes only together with the swap.
    const committed = await store.compareAndReplaceDoc(path(mediaId), original as unknown as Record<string, unknown>, data,
      [{ path: path(uploadId), expected: upload as unknown as Record<string, unknown>, data: {}, delete: true }]);
    if (!committed) refuse('The file changed while it was being replaced. Refresh it and try again.', 409, 'media_revision_conflict');
    return { original: original as Media, upload: upload as Media };
  });

  const cleanup = await removePreviousObjects(orgId, siteId, mediaId, swapped.original, swapped.upload);
  await requestFollowUps(orgId, siteId, mediaId, swapped.upload);
  const media = await store.getDoc<Media>(path(mediaId));
  if (!media) refuse('Media not found on this site.', 404, 'media_not_found');
  return { media, cleanup };
}

/** Best effort, after the swap has happened: what failed is reported, never thrown. */
async function removePreviousObjects(orgId: string, siteId: string, mediaId: string, original: Media, upload: Media): Promise<ReplaceFileCleanup> {
  const cleanup: ReplaceFileCleanup = { previous_sha256: original.sha256 ?? null, state: 'none', private_objects: { deleted: 0, failed: [], kept: [] }, prepared_variants: null, warnings: [] };
  const sameKey = original.storage?.key === upload.storage?.key && original.storage?.bucket === upload.storage?.bucket;
  if (!original.storage || sameKey) return cleanup;
  if (mayBePublished(original)) {
    // Earlier publications keep serving the old bytes at their old address,
    // and a later rebuild of that history (a domain change, website-served
    // media) reads them from this private original. Removing it would make a
    // future publication fail.
    cleanup.state = 'kept_for_publications';
    return cleanup;
  }
  cleanup.state = 'removed';
  try {
    const store = getStore();
    const [records, scope] = await Promise.all([store.listDocs<Media>(paths.media(orgId, siteId)), copyScope(orgId, siteId)]);
    // Claims come from the library as it is now, the replaced file included:
    // the same bytes imported or uploaded twice share content-addressed objects.
    const claims = existingClaims(records, scope, new Set());
    // Only the old private locations. Legacy variants and a legacy platform
    // object (`legacy_r2` migration source) are public copies, which a
    // replacement never removes.
    const previous = {
      id: `${mediaId}~previous`, storage: original.storage, r2_key: original.r2_key,
      ...(original.migration_source?.provider === 'draft_r2' ? { migration_source: original.migration_source } : {}),
    } as Media;
    cleanup.private_objects = await deleteMediaObjects(orgId, previous, { claims });
    const oldSha = original.sha256;
    if (oldSha && SHA256.test(oldSha) && oldSha !== upload.sha256 && original.storage.provider === 'organization_r2') {
      const subject = emptySubject(mediaId);
      subject.prepared_shas.add(oldSha);
      const plan = await findCopies(orgId, siteId, { scope, subjects: [subject], claims });
      const removal = await applyCopyRemoval(orgId, siteId, plan, { dryRun: false });
      cleanup.prepared_variants = privateCopiesSummary(removal);
      for (const error of removal.errors) cleanup.warnings.push(`Prepared images of the previous file were not removed (${error.reason}).`);
    }
  } catch (error) {
    cleanup.warnings.push(`The previous file's private objects were not removed: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (cleanup.private_objects.failed.length) cleanup.warnings.push(`${cleanup.private_objects.failed.length} private object(s) of the previous file could not be removed. The file was replaced; they are left in storage.`);
  for (const warning of cleanup.warnings) console.warn(`[replace-file] site ${siteId} media ${mediaId}: ${warning}`);
  return cleanup;
}

/** Queue what the upload's own finalize queued under its old id: preparation, and migration from draft storage. */
async function requestFollowUps(orgId: string, siteId: string, mediaId: string, upload: Media) {
  try {
    const { requestMediaPreparation } = await import('./preparation');
    await requestMediaPreparation(orgId, siteId, mediaId);
  } catch (error) { console.warn(`[replace-file] site ${siteId} media ${mediaId}: image preparation was not queued: ${error instanceof Error ? error.message : String(error)}`); }
  if (upload.storage?.provider !== 'draft_r2') return;
  try {
    const { requestMediaMigration } = await import('../publishing/media-migration');
    await requestMediaMigration(orgId, siteId);
  } catch (error) { console.warn(`[replace-file] site ${siteId} media ${mediaId}: media migration was not queued: ${error instanceof Error ? error.message : String(error)}`); }
}
