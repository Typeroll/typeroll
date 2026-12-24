// Imported originals always go directly to the organization’s verified storage.
import { copyWithTransferService } from '../media/remote-transfer';
import { importStorageStatus, requireImportStorage } from '../media/import-policy';
import { canonicalMediaType, paths, type Media } from '@typeroll/shared';
import type { ReadWriteStore } from '../datastore';
import { finalizeTransferredMedia, reserveMediaTransfer, storageClient } from '../publishing/media-storage';
import { preferredPublicMediaPath, wordpressMediaPath } from '../media/public-path';
import { durableTransfer, remoteMediaTransfers, transferPath } from '../media/transfer';
import { MediaImportPendingError, permanentImportFailure, scheduleImportRetry, type ImportingMedia } from '../media/import-retry';
import { DeleteObjectCommand } from '../net/s3';
import { requiresSvgSanitization, sanitizeTransferredSvg, SvgRejectedError, SVG_MEDIA_TYPE } from '../media/svg-media';
import { ConnectionError } from '../publishing/connections';
import { allowedMediaExtensions, withMediaExtension } from '../media/file-types';
import type { WPMedia } from './client';

export interface UploadedMedia {
  oldUrl: string;
  cdnUrl: string;
  altText: string;
  width?: number;
  height?: number;
  contentType: string;
  mediaId: string;
}

export async function mediaTransferAvailability(orgId: string, _siteId: string) {
  const status = await importStorageStatus(orgId);
  return { configured: status.ready, private: true, destination: status.ready ? 'the organization’s private R2 storage' : null };
}

export class WPMediaTransfer {
  // In-process cache: avoid re-uploading the same WP image when it appears
  // on multiple pages. Survives only the lifetime of the workflow run.
  private urlCache = new Map<string, UploadedMedia>();
  // Cache in-flight transfers so two concurrent pages referencing the same
  // image don't both upload it.
  private inFlight = new Map<string, Promise<UploadedMedia>>();

  constructor(
    private orgId: string,
    private siteId: string,
    private store: ReadWriteStore,
    /** The Site's media migration passes false: it records failures itself and must not requeue its own running job. */
    private options: { queueMigrationOnFailure?: boolean } = {},
  ) {}

  /**
   * Just-in-time entry point: ensure a WP image URL is on the new CDN,
   * returning the new URL after verified storage has accepted the file.
   *
   * Called per-image-actually-used-on-a-page, instead of pre-fetching the
   * entire WP media library. Idempotent and cached.
   *
   * @param wpUrl    the source URL from <img src> or similar
   * @param altHint  optional alt text to record on the media doc (when the
   *                 image came from a builder that knew the alt)
   */
  async ensureUrl(wpUrl: string, altHint?: string): Promise<UploadedMedia> {
    await requireImportStorage(this.orgId);
    const cached = this.urlCache.get(wpUrl);
    if (cached) return cached;
    const pending = this.inFlight.get(wpUrl);
    if (pending) return pending;

    const promise = this.transferByUrl(wpUrl, altHint);
    this.inFlight.set(wpUrl, promise);
    try {
      const result = await promise;
      this.urlCache.set(wpUrl, result);
      return result;
    } finally {
      this.inFlight.delete(wpUrl);
    }
  }

  /**
   * Look up by URL: check existing media docs first (idempotent across
   * workflow runs), upload to R2 if not already there.
   */
  private async transferByUrl(wpUrl: string, altHint?: string): Promise<UploadedMedia> {
    const cleanFilename = sanitizeFilename(filenameFromUrl(wpUrl));
    const contentType = guessMimeType(cleanFilename);

    return this.declareUploads(await this.transferPrivate(wpUrl, cleanFilename, contentType, altHint ?? ''), wpUrl);
  }

  /** Import a source URL with optional metadata from the public API or an agent. */
  async importUrl(sourceUrl: string, options: { filename?: string; contentType?: string; altText?: string } = {}): Promise<UploadedMedia> {
    await requireImportStorage(this.orgId);
    const derived = options.filename ?? sanitizeFilename(filenameFromUrl(sourceUrl));
    const contentType = options.contentType ? canonicalMediaType(options.contentType) : guessMimeType(derived);
    // A name without the type's extension gets it appended, whether chosen or
    // taken from the source URL; reserveMediaTransfer answers 415 for other types.
    const filename = derivedFilename(derived, contentType);
    const publicPath = options.filename === undefined ? undefined : preferredPublicMediaPath({ filename, mime_type: contentType } as Media);
    return this.transferPrivate(sourceUrl, filename, contentType, options.altText ?? '', undefined, undefined, publicPath);
  }

  async transfer(item: WPMedia): Promise<UploadedMedia> {
    await requireImportStorage(this.orgId);
    const derived = sanitizeFilename(filenameFromUrl(item.source_url));
    const contentType = item.mime_type ? canonicalMediaType(item.mime_type) : guessMimeType(derived);
    return this.declareUploads(await this.transferPrivate(item.source_url, derivedFilename(derived, contentType), contentType, item.alt_text ?? '', item.media_details?.width, item.media_details?.height), item.source_url);
  }

  private async declareUploads(result: UploadedMedia, source: string): Promise<UploadedMedia> {
    const wp = wordpressMediaPath(source);
    if (wp) await this.store.updateDoc(`${paths.media(this.orgId, this.siteId)}/${result.mediaId}`, { wordpress_upload_prefix: wp.prefix });
    return result;
  }

  private async transferPrivate(oldUrl: string, filename: string, contentType: string, altText: string, width?: number, height?: number, publicPath?: string): Promise<UploadedMedia> {
    // Readiness must be checked even when reusing an import. A disconnected
    // customer account must never silently fall back to the old WordPress host.
    await requireImportStorage(this.orgId);
    return durableTransfer(this.store, paths.site(this.orgId, this.siteId), oldUrl, () =>
      remoteMediaTransfers.run(new URL(oldUrl).host, 1, () => this.copyPrivate(oldUrl, filename, contentType, altText, width, height, publicPath)),
      async result => (await this.store.getDoc<Media>(`${paths.media(this.orgId, this.siteId)}/${result.mediaId}`))?.storage?.state === 'ready');
  }

  private async copyPrivate(oldUrl: string, filename: string, contentType: string, altText: string, width?: number, height?: number, publicPath?: string): Promise<UploadedMedia> {
    const candidates = await this.store.listDocs<ImportingMedia>(paths.media(this.orgId, this.siteId),
      { filters: [{ field: 'source_url', op: '==', value: oldUrl }], limit: 10 });
    const existing = candidates.find(item => item.storage?.state === 'ready');
    if (existing) return { oldUrl, cdnUrl: existing.cdn_url, altText: existing.alt_text ?? altText,
      width: existing.width, height: existing.height, contentType: existing.mime_type ?? contentType, mediaId: existing.id };
    const rejected = candidates.find(item => item.import_rejected);
    if (rejected) throw new ConnectionError(rejected.import_error ?? 'The source SVG was rejected.', 400, 'media_svg_invalid');
    const pending = candidates.find(item => item.import_pending && item.storage?.state === 'uploading');
    const upload = pending ? { mediaId: pending.id, key: pending.storage!.key, cdnUrl: pending.cdn_url } : await reserveMediaTransfer(this.orgId, this.siteId, { filename, contentType, altText, actor: 'wordpress-import' });
    const mediaPath = `${paths.media(this.orgId, this.siteId)}/${upload.mediaId}`;
    await this.store.updateDoc(mediaPath, { source_url: oldUrl, source_aliases: [oldUrl], import_pending: true, ...(!pending && publicPath ? { public_path: publicPath } : {}) });
    const media = await this.store.getDoc<Media>(mediaPath);
    const r2 = await storageClient(this.orgId, media!.storage!);
    try {
      let receipt = await copyWithTransferService({ orgId: this.orgId, sourceUrl: oldUrl, client: r2, bucket: media!.storage!.bucket, key: upload.key, contentType });
      // SVG is stored only in sanitized form; freezing then pins the sanitized version.
      const svg = requiresSvgSanitization({ mime_type: contentType, filename: media!.filename });
      if (svg) receipt = await sanitizeTransferredSvg(this.orgId, this.siteId, upload.mediaId, r2, { bucket: media!.storage!.bucket, key: upload.key }, receipt);
      await finalizeTransferredMedia(this.orgId, this.siteId, upload.mediaId, receipt);
      // A copy that succeeds clears every earlier failure, including a file an
      // earlier migration pass had set aside, so it is not reported as skipped.
      await this.store.updateDoc(mediaPath, { import_pending: false, import_error: null, import_error_code: null, import_failures: 0, import_retry_at: null,
        migration_failed: false, migration_error: null, ...(width === undefined ? {} : { width }), ...(height === undefined ? {} : { height }) });
      await this.resetFileTransfer(upload.mediaId);
      return { oldUrl, cdnUrl: upload.cdnUrl, altText, width, height, contentType: svg ? SVG_MEDIA_TYPE : contentType, mediaId: upload.mediaId };
    } catch (error) {
      // A source that is not a usable SVG cannot succeed on retry: record why and stop retrying it.
      if (error instanceof SvgRejectedError) await this.store.updateDoc(mediaPath, { import_pending: false, import_rejected: true, import_error: error.message, import_error_code: 'media_svg_invalid' });
      else if ((await this.store.getDoc<Media>(mediaPath))?.storage?.state !== 'ready') {
        if (permanentImportFailure(error)) {
          // A refused source (4xx) would only fail again. Remove a new record;
          // keep an older identity for reference repair, with an explicit
          // stopped failure instead of its stale automatic retry promise.
          if (!pending) {
            await this.store.deleteDoc(mediaPath);
            await r2.send(new DeleteObjectCommand({ Bucket: media!.storage!.bucket, Key: upload.key }), { abortSignal: AbortSignal.timeout(20_000) }).catch(() => {});
          } else {
            const failure = { code: error instanceof ConnectionError ? error.code ?? 'media_transfer_unavailable' : 'media_transfer_unavailable', message: error instanceof Error ? error.message : 'The source file could not be copied.' };
            await this.store.updateDoc(mediaPath, { import_error: failure.message, import_error_code: failure.code, import_retry_at: null,
              migration_failed: true, migration_error: { ...failure, at: new Date().toISOString(), transient: false } });
          }
          throw error;
        }
        // A passing failure keeps the record pending. The Site's migration is
        // the one retrying it: an import someone requested now starts the
        // retry schedule and queues that migration, so the copy is retried
        // even if the caller gives up. The migration itself records its own
        // attempts. No other Site is read or rebuilt.
        if (this.options.queueMigrationOnFailure === false) throw error;
        const retryAt = await scheduleImportRetry(this.store, mediaPath, error, { restart: true });
        await this.resetFileTransfer(upload.mediaId);
        const { requestMediaMigration } = await import('../publishing/media-migration');
        await requestMediaMigration(this.orgId, this.siteId).catch(() => {});
        throw new MediaImportPendingError(upload.mediaId, error, retryAt);
      }
      throw error;
    } finally { r2.destroy(); }
  }

  /** The migration's attempt record for this file starts over, so an old failure does not count against it. */
  private async resetFileTransfer(mediaId: string) {
    const media = await this.store.getDoc<Media>(`${paths.media(this.orgId, this.siteId)}/${mediaId}`);
    if (media?.storage?.provider !== 'organization_r2') return;
    const recordPath = transferPath(paths.site(this.orgId, this.siteId), `storage:${media.storage.account_id}:${media.storage.bucket}:${mediaId}`);
    await this.store.compareAndUpdateDoc<{ state: string }>(recordPath, record => record.state === 'failed', { state: 'queued', attempts: 0, lease_until: 0, error_code: null }).catch(() => {});
  }
}

function filenameFromUrl(url: string): string {
  try {
    return decodeURIComponent(new URL(url).pathname.split('/').pop() ?? 'file');
  } catch {
    return 'file';
  }
}

/** A long name is cut before its extension, so the file keeps its type. */
export function sanitizeFilename(s: string): string {
  const safe = s.replace(/[^a-zA-Z0-9._-]/g, '_');
  const extension = /\.[a-zA-Z0-9]{1,5}$/.exec(safe)?.[0] ?? '';
  return (safe.slice(0, safe.length - extension.length).slice(0, 80 - extension.length) + extension) || 'file';
}

/** Names keep their extension only when it matches the type; otherwise the type's extension is appended. Unsupported types are refused by reserveMediaTransfer. */
function derivedFilename(filename: string, contentType: string): string {
  return allowedMediaExtensions(contentType).length ? withMediaExtension(filename, contentType) : filename;
}

function guessMimeType(filename: string): string {
  const ext = filename.split('.').pop()?.toLowerCase();
  switch (ext) {
    case 'jpg':
    case 'jpeg': return 'image/jpeg';
    case 'png':  return 'image/png';
    case 'gif':  return 'image/gif';
    case 'webp': return 'image/webp';
    case 'avif': return 'image/avif';
    case 'svg':  return 'image/svg+xml';
    case 'pdf':  return 'application/pdf';
    case 'docx': return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    case 'doc':  return 'application/msword';
    case 'xlsx': return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    case 'pptx': return 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
    case 'mp4':  return 'video/mp4';
    case 'webm': return 'video/webm';
    case 'mp3':  return 'audio/mpeg';
    case 'm4a':  return 'audio/mp4';
    case 'ogg':
    case 'oga':  return 'audio/ogg';
    default:     return 'application/octet-stream';
  }
}

export function buildMediaMap(items: UploadedMedia[]): Map<string, string> {
  const m = new Map<string, string>();
  for (const item of items) {
    m.set(item.oldUrl, item.cdnUrl);
    // Also map the URL without query string — WP often serves images both ways.
    try {
      const u = new URL(item.oldUrl);
      m.set(`${u.origin}${u.pathname}`, item.cdnUrl);
    } catch {
      /* ignore */
    }
  }
  return m;
}
