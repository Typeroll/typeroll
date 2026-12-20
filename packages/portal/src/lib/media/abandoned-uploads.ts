import { fallBack } from '../runtime/error-log';
import { paths, type Media } from '@typeroll/shared';
import { getStore } from '../datastore';
import { unfinishedUpload } from './readiness';

/**
 * How long a direct upload that was never finalized is kept after its upload
 * URL expired. Until then finalize can be retried on the same media id (the
 * PUT may have succeeded while finalize failed); afterwards the record is an
 * orphan and is removed with its uploaded object.
 */
export const ABANDONED_UPLOAD_GRACE_MS = 24 * 60 * 60 * 1000;
/** A Site's abandoned uploads are looked for at most this often per process. */
const SWEEP_INTERVAL_MS = 60 * 60 * 1000;
const swept = new Map<string, number>();

/** An unfinished direct upload whose upload URL expired more than ABANDONED_UPLOAD_GRACE_MS ago. */
export function abandonedUpload(media: Media, now = Date.now()): boolean {
  if (!unfinishedUpload(media)) return false;
  const expired = Date.parse(media.storage?.grant_expires_at ?? '');
  // A record without a readable upload grant is judged by when it was created.
  const since = Number.isFinite(expired) ? expired : Date.parse(media.created_at ?? '');
  return Number.isFinite(since) && now - since > ABANDONED_UPLOAD_GRACE_MS;
}

/**
 * Remove the Site's abandoned uploads: the uploaded object first, then the
 * record, re-read just before so a finalize that completed meanwhile is kept.
 * A record whose object could not be removed stays (unlisted) for the next
 * sweep. Returns the removed media ids.
 */
export async function removeAbandonedUploads(orgId: string, siteId: string, now = Date.now()): Promise<string[]> {
  const store = getStore(), collection = paths.media(orgId, siteId), removed: string[] = [];
  const candidates = (await store.listDocs<Media>(collection)).filter(media => abandonedUpload(media, now));
  if (!candidates.length) return removed;
  const { deleteMediaObjects } = await import('../media-deletion');
  for (const candidate of candidates) {
    const path = `${collection}/${candidate.id}`;
    const current = await store.getDoc<Media>(path);
    if (!current || !abandonedUpload(current, now)) continue;
    const objects = await deleteMediaObjects(orgId, { ...current, id: candidate.id }).catch(fallBack('abandoned-uploads/removeAbandonedUploads/deleteMediaObjects', null));
    if (!objects || objects.failed.length) continue;
    const latest = await store.getDoc<Media>(path);
    if (!latest || !abandonedUpload(latest, now)) continue;
    await store.deleteDoc(path);
    removed.push(candidate.id);
  }
  if (removed.length) console.info(JSON.stringify({ event: 'media_abandoned_uploads_removed', org_id: orgId, site_id: siteId, media_ids: removed }));
  return removed;
}

/**
 * The sweep run when a new upload starts on a Site, throttled per process.
 * Best effort: a failure never blocks the new upload.
 */
export async function sweepAbandonedUploads(orgId: string, siteId: string, now = Date.now()): Promise<void> {
  const key = `${orgId}/${siteId}`;
  if (now - (swept.get(key) ?? 0) < SWEEP_INTERVAL_MS) return;
  swept.set(key, now);
  try { await removeAbandonedUploads(orgId, siteId, now); }
  catch (error) { console.warn(`[media] abandoned uploads of ${key} were not removed: ${error instanceof Error ? error.message : String(error)}`); }
}
