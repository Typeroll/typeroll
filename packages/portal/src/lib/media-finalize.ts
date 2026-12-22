// Post-upload finalize for R2-hosted media.
//
// Two problems this module solves:
//
//   1. Presigned PUTs don't apply Cache-Control. The signed URL is just
//      `Bucket+Key+ContentType`, so when the browser PUTs the object,
//      R2 stores it with no Cache-Control header. CDN downstream then
//      uses whatever default (~4h) — every visitor pays for re-fetching
//      hero PNGs. The autopilot.se Lighthouse report flagged 1.1 MiB
//      avoidable transfer from this alone.
//
//   2. Responsive variants are not generated here. The customer build
//      engine's media step generates them for organization storage, and a
//      finalized legacy item is moved there (requestMediaMigration) before it
//      is published. The portal runs on Workers and does not transcode images.
//
// Solution: `finalizeMedia(orgId, siteId, mediaId)` applies the cache headers:
//   - CopyObject in place with `MetadataDirective: 'REPLACE'` to apply
//     immutable Cache-Control (and preserve original ContentType). Same
//     bytes — just rewrites the metadata. Cheap; R2 doesn't bill
//     per-byte for an in-place copy.
//
// SVG is the exception to "same bytes": an SVG opened directly is a document
// in the media origin, so finalize publishes only sanitized bytes
// (lib/media/svg-media.ts). New platform-storage SVG uploads are staged in the
// private bucket by upload-url; older in-place SVGs are rewritten here once.
// One that cannot be sanitized is quarantined as a download only when its
// bytes could run script (svgLooksScriptable); otherwise it is left as it is
// and the record carries `svg_unsanitized` so deploys warn about it.
//
// Idempotent: calling twice on the same media is a no-op the second time
// (CacheControl is already set). That makes the same function usable for
// "call after upload" and "backfill the library" — see the
// `/media/{mediaId}/finalize` endpoint and the bulk variant.

import type { S3Client } from './net/s3';
import { r2Endpoint } from './r2-endpoint';
import { getStore } from './datastore';
import { paths } from '@typeroll/shared';
import type { Media } from '@typeroll/shared';
import { ConnectionError } from './publishing/connections';
import type { SvgMedia } from './media/svg-media';

const IMMUTABLE_CACHE = 'public, max-age=31536000, immutable';
/** The upload limit (upload-url): finalize reads an original whole. */
const MAX_FINALIZE_BYTES = 25 * 1024 * 1024;

export interface FinalizeConfig {
  accountId: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  publicBase: string;
}

export interface FinalizeResult {
  /** True when cache headers were applied (always true on success). */
  cache_headers_applied: boolean;
  /** True when this call generated variants (false when they already existed). */
  variants_generated: boolean;
  /** Number of variant files produced this call. 0 on already-finalized media. */
  variant_count: number;
  /** Source image dimensions, only set when variants were generated this call
   *  or were already on the doc. */
  width?: number;
  height?: number;
  /**
   * sha256 (hex) of the stored original — ALWAYS computed so callers can
   * byte-verify an upload for free. Eval finding #20: a base64 payload
   * mutated in transit uploads "successfully" with the right size and only
   * fails when rendered; comparing this hash against the source bytes is
   * how an agent catches that before referencing the asset.
   */
  sha256: string;
  size_bytes: number;
}

/**
 * Upload corruption, or a picture that is damaged or not image data, detected at
 * finalize. Callers map this to a 422 with `code`.
 */
export class MediaIntegrityError extends Error {
  constructor(message: string, readonly code: 'media_integrity_failed' | 'media_not_an_image' | 'media_heic_renamed' | 'media_damaged' = 'media_integrity_failed') {
    super(message);
  }
}

/** Truncation guard for SVGs: a partial upload loses the closing tag.
 *  (Mid-file mutations are the hash comparison's job — XML is too lenient
 *  to catch a flipped character reliably without a full strict parser.) */
export function svgLooksComplete(bytes: Buffer): boolean {
  const text = bytes.toString('utf8').trimEnd();
  return /<svg[\s>]/i.test(text) && /<\/svg\s*>$/i.test(text);
}

/**
 * Conservative check for an SVG the sanitizer refused: true when the bytes
 * could make a browser run script or load other documents if the object is
 * opened directly. Anything that is not plain UTF-8 text counts as scriptable.
 */
export function svgLooksScriptable(bytes: Buffer): boolean {
  if (bytes.includes(0) || (bytes[0] === 0xfe && bytes[1] === 0xff) || (bytes[0] === 0xff && bytes[1] === 0xfe)) return true;
  const raw = bytes.toString('utf8');
  if (/<\?xml[^>]*encoding\s*=\s*["']?(?!utf-?8|us-ascii)/i.test(raw)) return true;
  // Character references can spell any of the patterns below.
  const text = raw.replace(/&#x([0-9a-f]+);?/gi, (_, hex) => String.fromCodePoint(Math.min(parseInt(hex, 16), 0x10ffff)))
    .replace(/&#(\d+);?/g, (_, dec) => String.fromCodePoint(Math.min(Number(dec), 0x10ffff)));
  return [
    /<\s*(?:[a-z0-9_-]+:)?(?:script|handler|listener|foreignObject|iframe|frame|embed|object|base|meta|link)\b/i,
    /[\s"'/]on[a-z]+\s*=/i,
    /j\s*a\s*v\s*a\s*s\s*c\s*r\s*i\s*p\s*t\s*:|vbscript\s*:|data\s*:\s*(?:text\/html|application\/(?:xhtml|xml)|image\/svg)/i,
    /<!ENTITY|<\?xml-stylesheet|@import/i,
    // Any href that is not an in-document #id, and animation of href.
    /(?:^|[\s"'])(?:[a-z0-9_-]+:)?href\s*=\s*(?!["']?\s*#)/i,
    /attributeName\s*=\s*["']?\s*(?:[a-z0-9_-]+:)?(?:href|on[a-z]+)/i,
  ].some(pattern => pattern.test(text));
}

/**
 * Finalize one media item. Safe to call on already-finalized media (no-op
 * effectively); always safe to call on uploaded-but-untouched media.
 *
 * @throws when the media doc is missing or the R2 object can't be read.
 */
export async function finalizeMedia(
  orgId: string,
  siteId: string,
  mediaId: string,
  config: FinalizeConfig,
  opts?: {
    /** Compare the stored bytes against this sha256 (hex); mismatch throws
     *  MediaIntegrityError. Pass it when the caller knows the source hash
     *  (e.g. an agent that hashed the file before the PUT). */
    expectedSha256?: string;
  },
): Promise<FinalizeResult> {
  const store = getStore();
  const media = await store.getDoc<Media>(`${paths.media(orgId, siteId)}/${mediaId}`);
  if (!media) throw new Error(`Media ${mediaId} not found`);
  if (media.storage) {
    const { finalizeOrganizationMedia } = await import('./media/svg-media');
    const finalized = await finalizeOrganizationMedia(orgId, siteId, mediaId, opts?.expectedSha256);
    return { cache_headers_applied: false, ...finalized, size_bytes: finalized.size_bytes ?? 0 };
  }
  if (!media.r2_key) throw new Error(`Media ${mediaId} has no r2_key — cannot finalize`);

  // Integrity first — never bless corrupted bytes with immutable cache
  // headers. One GetObject per finalize call (finalize is once per upload).
  const { S3Client, CopyObjectCommand, GetObjectCommand } = await import('./net/s3');
  const r2 = new S3Client({
    region: 'auto',
    endpoint: r2Endpoint(config.accountId, config.bucket),
    credentials: {
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
    },
  });
  const svg = await import('./media/svg-media');
  if (svg.requiresSvgSanitization(media)) {
    return finalizePlatformSvg(orgId, siteId, mediaId, media as SvgMedia & { r2_key: string }, r2, config, opts?.expectedSha256);
  }
  const obj = await r2.send(new GetObjectCommand({ Bucket: config.bucket, Key: media.r2_key }));
  // Check the stored size before reading the body into memory.
  if (!obj.Body || (obj.ContentLength !== undefined && obj.ContentLength > MAX_FINALIZE_BYTES)) {
    await (obj.Body as { cancel?: () => Promise<void> } | undefined)?.cancel?.().catch(() => {});
    throw new MediaIntegrityError(`The stored file has an unexpected size (${obj.ContentLength ?? 'unknown'} bytes; limit ${MAX_FINALIZE_BYTES}). Upload it again.`);
  }
  const bytes = Buffer.from(await (obj.Body as { transformToByteArray(): Promise<Uint8Array> }).transformToByteArray());
  if (bytes.length > MAX_FINALIZE_BYTES) {
    throw new MediaIntegrityError(`The stored file has an unexpected size (${bytes.length} bytes; limit ${MAX_FINALIZE_BYTES}). Upload it again.`);
  }
  const { createHash } = await import('node:crypto');
  const sha256 = createHash('sha256').update(bytes).digest('hex');

  if (opts?.expectedSha256 && opts.expectedSha256.toLowerCase() !== sha256) {
    throw new MediaIntegrityError(
      `Stored bytes don't match expected_sha256 (stored: ${sha256}, ${bytes.length} bytes) — ` +
      'the upload was corrupted in transit. Re-upload via create_upload_url + a direct binary PUT ' +
      '(never re-transcribe large payloads through upload_media_inline).',
    );
  }

  // A picture that is not image data, or is damaged, is never given immutable cache headers.
  const { imageFileProblem } = await import('./media/image-content');
  const notAnImage = imageFileProblem(media.mime_type, media.filename, bytes);
  if (notAnImage) throw new MediaIntegrityError(notAnImage.message, notAnImage.code);

  await r2.send(new CopyObjectCommand({
    Bucket: config.bucket,
    Key: media.r2_key,
    CopySource: `${config.bucket}/${media.r2_key}`,
    MetadataDirective: 'REPLACE',
    CacheControl: IMMUTABLE_CACHE,
    ContentType: media.mime_type,
  }));

  // Variants come from the build engine after the item moves to organization
  // storage; existing ones are reported as they are.
  return {
    cache_headers_applied: true,
    variants_generated: false,
    variant_count: media.variants?.length ?? 0,
    ...(media.width && media.height ? { width: media.width, height: media.height } : {}),
    sha256,
    size_bytes: bytes.length,
  };
}

/**
 * Platform storage serves every object publicly, so an SVG is published only
 * as sanitized bytes at its public key. The source is the private staging
 * object for new uploads, or the public object itself for older uploads.
 */
async function finalizePlatformSvg(
  orgId: string,
  siteId: string,
  mediaId: string,
  media: SvgMedia & { r2_key: string },
  r2: S3Client,
  config: FinalizeConfig,
  expectedSha256?: string,
): Promise<FinalizeResult & { svg_sanitized: true; source_sha256: string; removed: string[] }> {
  const svg = await import('./media/svg-media');
  const { CopyObjectCommand, DeleteObjectCommand } = await import('./net/s3');
  const staged = media.svg_staging_key ?? null;
  const stagingBucket = process.env.R2_PRIVATE_BUCKET;
  if (staged && !stagingBucket) throw new Error(`SVG ${mediaId} is staged in private storage, but R2_PRIVATE_BUCKET is not configured.`);
  const marker = media.svg_sanitized;
  // A retry with the hash of the original file compares against what this function stored.
  const sentOriginal = !!expectedSha256 && !!marker && expectedSha256.toLowerCase() === marker.source_sha256;
  let result: Awaited<ReturnType<typeof svg.sanitizeSvgObject>>;
  try {
    result = await svg.sanitizeSvgObject(r2, {
      bucket: staged ? stagingBucket! : config.bucket, key: staged ?? media.r2_key,
      expectedSha256: sentOriginal && !staged ? marker!.sha256 : expectedSha256,
      cacheControl: IMMUTABLE_CACHE, writeBucket: config.bucket, writeKey: media.r2_key,
    });
  } catch (error) {
    const code = error instanceof ConnectionError ? error.code : undefined;
    if (!staged && (code === 'media_svg_invalid' || code === 'media_svg_truncated')) {
      // A public object the sanitizer refused. Quarantine it as a download only
      // when browsers could run it, so a harmless legacy logo keeps working.
      const { GetObjectCommand } = await import('./net/s3');
      const object = await r2.send(new GetObjectCommand({ Bucket: config.bucket, Key: media.r2_key }));
      const raw = Buffer.from(await (object.Body as { transformToByteArray(): Promise<Uint8Array> }).transformToByteArray());
      const quarantined = svgLooksScriptable(raw);
      if (quarantined) {
        await r2.send(new CopyObjectCommand({
          Bucket: config.bucket, Key: media.r2_key, CopySource: `${config.bucket}/${media.r2_key}`, MetadataDirective: 'REPLACE',
          ContentType: 'application/octet-stream', ContentDisposition: 'attachment', CacheControl: 'no-store',
        }));
      }
      const { createHash } = await import('node:crypto');
      await getStore().updateDoc(`${paths.media(orgId, siteId)}/${mediaId}`, {
        svg_unsanitized: { sha256: createHash('sha256').update(raw).digest('hex'), reason: (error as Error).message, quarantined, checked_at: new Date().toISOString() },
      });
      console.warn(`[media-finalize] SVG media ${mediaId} of site ${siteId} could not be sanitized; ${quarantined ? 'served only as a download' : 'left unchanged: no script content found'}`);
    }
    if (error instanceof ConnectionError && (code === 'media_integrity_failed' || code === 'media_svg_truncated')) {
      throw new MediaIntegrityError(error.message);
    }
    throw error;
  }
  if (!result.changed && !staged && marker?.sha256 === result.sha256 && !media.svg_unsanitized) {
    // Rewritten and recorded earlier: nothing to change.
    return { cache_headers_applied: true, variants_generated: false, variant_count: 0, sha256: result.sha256, size_bytes: result.size,
      svg_sanitized: true, source_sha256: marker.source_sha256, removed: marker.removed };
  }
  if (!result.changed && !staged) {
    // Already sanitized: apply the immutable cache headers like any other original.
    await r2.send(new CopyObjectCommand({
      Bucket: config.bucket, Key: media.r2_key, CopySource: `${config.bucket}/${media.r2_key}`,
      MetadataDirective: 'REPLACE', CacheControl: IMMUTABLE_CACHE, ContentType: svg.SVG_MEDIA_TYPE,
    }));
  }
  const value = marker && !result.changed && marker.sha256 === result.sha256
    ? marker
    : { source_sha256: result.source_sha256, sha256: result.sha256, removed: result.removed };
  const store = getStore();
  await store.updateDoc(`${paths.media(orgId, siteId)}/${mediaId}`, {
    mime_type: svg.SVG_MEDIA_TYPE, size_bytes: result.size, svg_sanitized: value, svg_staging_key: null, svg_unsanitized: null,
  });
  if (staged) {
    await r2.send(new DeleteObjectCommand({ Bucket: stagingBucket!, Key: staged })).catch(() => {
      console.warn(`[media-finalize] could not remove SVG staging object for ${mediaId}`);
    });
  }
  return {
    cache_headers_applied: true,
    variants_generated: false,
    variant_count: 0,
    sha256: result.sha256,
    size_bytes: result.size,
    svg_sanitized: true,
    source_sha256: value.source_sha256,
    removed: value.removed,
  };
}

/**
 * Finalize every media item in a site's library that hasn't been finalized
 * yet. Cheap per-media (CopyObject is just metadata; variant skip is one
 * doc read). Used by the bulk-backfill endpoint to fix sites uploaded
 * before this pipeline existed.
 *
 * Returns counts so the caller can surface progress.
 */
export async function finalizeAllMedia(
  orgId: string,
  siteId: string,
  config: FinalizeConfig,
): Promise<{
  total: number;
  finalized: number;
  skipped: number;
  errors: Array<{ media_id: string; error: string }>;
}> {
  const store = getStore();
  const list = await store.listDocs<Media>(paths.media(orgId, siteId));
  let finalized = 0;
  let skipped = 0;
  const errors: Array<{ media_id: string; error: string }> = [];
  for (const m of list) {
    if (!m.r2_key) {
      // Legacy media uploaded before r2_key was stored — can't finalize.
      skipped++;
      continue;
    }
    try {
      const result = await finalizeMedia(orgId, siteId, m.id, config);
      if (result.variants_generated || result.cache_headers_applied) {
        finalized++;
      } else {
        skipped++;
      }
    } catch (e) {
      errors.push({
        media_id: m.id,
        error: e instanceof Error ? e.message : String(e),
      });
    }
  }
  return { total: list.length, finalized, skipped, errors };
}
