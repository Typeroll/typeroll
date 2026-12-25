// Moving a Site's font files from the platform's private draft bucket to the
// Organization's own storage, once that storage is connected.
//
// Runs with the Site's media migration (publishing/media-migration.ts), after
// its media has nothing left to copy. Per font file: the bytes are read from
// the draft bucket and compared with the size and sha256 the font document
// records, written to the same key in the Organization's bucket with the
// sha256 as object metadata, and looked up there again before the document is
// switched. The switch records where the file was (`migration_source`); that
// earlier copy is removed after the grace period by
// publishing/platform-leftovers.ts. Fonts kept in the datastore stay there.
//
// A font that cannot be moved is logged and tried again later: on its own
// until it has failed FONT_MOVE_ATTEMPTS times, after that whenever the Site's
// media chain runs again. It never fails the Site's migration, and the font
// keeps working from where it is.

import { paths, siteTransferFrozen, type Site } from '@typeroll/shared';
import { getStore } from '../datastore';
import { HeadObjectCommand, PutObjectCommand, S3ServiceError, type S3Client } from '../net/s3';
import { connectedOrganizationStorage } from '../publishing/platform-leftovers';
import { storageClient } from '../publishing/media-storage';
import { logWarning } from '../runtime/error-log';
import { getFontObject, sha256Hex, type FontStorage } from './font-storage';

/** Failures per font after which no further attempt is scheduled for it alone. */
export const FONT_MOVE_ATTEMPTS = 5;
/** How long a font that could not be moved waits for its next attempt. */
export const FONT_MOVE_RETRY_MS = 60 * 60_000;
const TIMEOUT_MS = 30_000;

type FontFile = { key: string; bytes: number; sha256: string; format?: string };
type StoredFont = {
  id: string;
  storage?: FontStorage;
  file?: FontFile;
  original?: FontFile;
  migration_attempts?: number;
};

const contentType = (file: FontFile) => `font/${file.format === 'otf' ? 'otf' : file.format === 'woff' ? 'woff' : file.format === 'ttf' ? 'ttf' : 'woff2'}`;

/** Whether the Organization's bucket already holds exactly this file (the size, and the sha256 it was written with). */
async function storedThere(client: S3Client, bucket: string, file: FontFile, requireSha: boolean): Promise<boolean> {
  try {
    const head = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: file.key }), { abortSignal: AbortSignal.timeout(TIMEOUT_MS) });
    if (head.ContentLength !== file.bytes) return false;
    const sha256 = head.Metadata?.sha256;
    return sha256 ? sha256.toLowerCase() === file.sha256 : !requireSha;
  } catch (error) {
    if (error instanceof S3ServiceError && error.$metadata.httpStatusCode === 404) return false;
    throw error;
  }
}

/**
 * Move every font of the Site that is still in the platform's draft bucket.
 * `retry_at` is when a font that failed should be tried again, or null.
 */
export async function moveSiteFonts(orgId: string, siteId: string, options: { budgetMs?: number } = {}): Promise<{ moved: number; failed: number; retry_at: number | null }> {
  const store = getStore(), deadline = Date.now() + (options.budgetMs ?? 20_000);
  const result = { moved: 0, failed: 0, retry_at: null as number | null };
  const fonts = (await store.listDocs<StoredFont>(paths.fonts(orgId, siteId))).filter(font => font.storage?.provider === 'draft_r2');
  if (!fonts.length) return result;
  const organization = await connectedOrganizationStorage(orgId);
  // A Site moving to another Organization keeps its records as they are until it has moved.
  if (!organization || siteTransferFrozen(await store.getDoc<Site>(paths.site(orgId, siteId)))) return result;
  const destination = { provider: 'organization_r2' as const, account_id: organization.account_id, bucket: organization.bucket };
  const target = await storageClient(orgId, destination);
  try {
    for (const font of fonts) {
      const source = font.storage as Exclude<FontStorage, { provider: 'datastore' }>;
      if (Date.now() >= deadline) { result.retry_at = Date.now(); break; }
      // The same bucket configured as both (a self-hosted portal): the file is
      // already where it belongs, so only the document changes and there is no earlier copy.
      const sameBucket = source.account_id === destination.account_id && source.bucket === destination.bucket;
      try {
        const files = [font.file, font.original].filter((file): file is FontFile => Boolean(file?.key));
        if (!files.length) throw new Error('The font document names no file');
        for (const file of files) {
          if (await storedThere(target, destination.bucket, file, !sameBucket)) continue;
          if (sameBucket) throw new Error(`Font file ${file.key} is missing or has another size`);
          const bytes = await getFontObject(orgId, siteId, font.id, source, file.key);
          if (bytes.byteLength !== file.bytes || sha256Hex(bytes) !== file.sha256) throw new Error(`Font file ${file.key} failed integrity verification`);
          await target.send(new PutObjectCommand({ Bucket: destination.bucket, Key: file.key, Body: bytes, ContentType: contentType(file),
            CacheControl: 'private, no-store', Metadata: { sha256: file.sha256 } }), { abortSignal: AbortSignal.timeout(TIMEOUT_MS) });
          if (!await storedThere(target, destination.bucket, file, true)) throw new Error(`Font file ${file.key} could not be verified in the Organization's storage`);
        }
        // Only a font still where it was read is switched: a delete or another pass wins.
        const switched = await store.compareAndUpdateDoc<StoredFont>(paths.font(orgId, siteId, font.id),
          current => current.storage?.provider === 'draft_r2' && current.storage.account_id === source.account_id && current.storage.bucket === source.bucket
            && current.file?.key === font.file?.key && current.original?.key === font.original?.key,
          { storage: destination, migration_attempts: 0,
            ...(sameBucket ? {} : { migration_source: { provider: 'draft_r2', account_id: source.account_id, bucket: source.bucket, recorded_at: new Date().toISOString() } }) });
        if (switched) result.moved++;
      } catch (error) {
        logWarning('font_move_failed', error, { org_id: orgId, site_id: siteId, font_id: font.id });
        result.failed++;
        const attempts = (font.migration_attempts ?? 0) + 1;
        // Only an existing font counts its attempts: one deleted meanwhile is not written back.
        await store.compareAndUpdateDoc<StoredFont>(paths.font(orgId, siteId, font.id), current => current.storage?.provider === 'draft_r2', { migration_attempts: attempts }).catch(() => null);
        if (attempts < FONT_MOVE_ATTEMPTS) result.retry_at ??= Date.now() + FONT_MOVE_RETRY_MS;
      }
    }
  } finally { target.destroy(); }
  return result;
}

/** Whether the Site has a font in the platform's draft bucket: its media chain has work even without media. */
export async function siteHasPlatformFonts(orgId: string, siteId: string): Promise<boolean> {
  return (await getStore().listDocs<StoredFont>(paths.fonts(orgId, siteId))).some(font => font.storage?.provider === 'draft_r2');
}
