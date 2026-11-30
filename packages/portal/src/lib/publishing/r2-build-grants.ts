import { randomUUID, createHash } from 'node:crypto';
import { S3Client, GetObjectCommand, PutObjectCommand, getSignedUrl } from '../net/s3';
import { mediaReceiptKey } from '../../../../../scripts/fixtures/static-publication/media-receipt.mjs';

import { MEDIA_RECIPE_VERSION, MEDIA_VARIANT_SLOTS, mediaVariantSuffix, shareCopyTarget } from '../../../../../scripts/fixtures/static-publication/media-recipe.mjs';

/**
 * Grants authorize exact objects and methods, never a bucket, listing, deletion, or parent key.
 * Each entry is granted with its own manifest (receipt keys, share copies and cache-only depend
 * on it), as the engine prepares it; all manifests must share one storage target.
 */
export async function createBuildMediaGrants(client: S3Client, scope: any, publicationId: string, ttlSeconds = 21600, materializeOnly = false) {
  const manifests: any[] = Array.isArray(scope) ? scope : [scope];
  const base = manifests[0];
  if (!/^[a-f0-9]{64}$/.test(publicationId) || !base?.site_prefix || !Number.isSafeInteger(ttlSeconds) || ttlSeconds < 1 || ttlSeconds > 86400 ||
      manifests.some(manifest => ['site_prefix', 'account_id', 'original_bucket', 'public_bucket'].some(field => manifest[field] !== base[field]))) throw new Error('Invalid media grant scope');
  const read = (bucket: string, key: string) => getSignedUrl(client, new GetObjectCommand({ Bucket: bucket, Key: key }), { expiresIn: ttlSeconds });
  const objects: Record<string, { get: string; put?: string; headers?: Record<string, string> }> = {};
  const prepared: Record<string, { get: string; put: string; headers: Record<string, string> }> = {};
  const originals: Record<string, string> = {};
  for (const manifest of manifests) for (const entry of manifest.entries) {
    if (!entry.source_key.startsWith(`private/${manifest.site_prefix}/originals/`)) throw new Error('Original escaped publication scope');
    originals[entry.source_key] = await read(manifest.original_bucket, entry.source_key);
    const suffixes = [{ suffix: '', mime: entry.mime_type }];
    if (['image/jpeg', 'image/png', 'image/webp', 'image/avif', 'image/gif'].includes(entry.mime_type)) {
      for (const slot of MEDIA_VARIANT_SLOTS) for (const format of ['webp', 'avif']) {
        for (const tail of ['', '.receipt.json']) {
          const key = `private/${manifest.site_prefix}/prepared/${MEDIA_RECIPE_VERSION}/${entry.sha256}/${slot}.${format}${tail}`;
          if (prepared[key] || materializeOnly) continue;
          const headers = { 'content-type': tail ? 'application/json' : `image/${format}`, 'cache-control': 'private, no-store', 'if-none-match': '*' };
          prepared[key] = { get: await read(manifest.original_bucket, key), headers,
            put: await getSignedUrl(client, new PutObjectCommand({ Bucket: manifest.original_bucket, Key: key, ContentType: headers['content-type'], CacheControl: headers['cache-control'], IfNoneMatch: '*' }),
              { expiresIn: ttlSeconds, signableHeaders: new Set(Object.keys(headers)) }) };
        }
        const suffix = mediaVariantSuffix(slot, entry.sha256, format);
        suffixes.push({ suffix, mime: `image/${format}` }, { suffix: suffix + '.receipt.json', mime: 'application/json' });
      }
    }
    if (manifest.cache_only) continue;
    suffixes.push({ suffix: mediaReceiptKey(manifest, entry).slice(entry.public_key.length), mime: 'application/json' });
    // The og:image copy of a share image on a separate media host, and its receipt.
    const share = shareCopyTarget(manifest, entry);
    if (share) suffixes.push({ suffix: share.suffix, mime: share.mime_type }, { suffix: share.suffix + '.receipt.json', mime: 'application/json' });
    for (const base of [entry.public_key, ...(materializeOnly ? [] : entry.aliases ?? []).map((alias: any) => alias.key)]) {
      if (!base.startsWith(`${manifest.site_prefix}/`) || base.split('/').some((part: string) => part === '..' || part === '.')) throw new Error('Public object escaped publication scope');
      for (const { suffix, mime } of suffixes) {
        if (suffix.endsWith('.receipt.json') && base !== entry.public_key) continue;
        if (suffix.startsWith(`.prepared-${MEDIA_RECIPE_VERSION}.`) && base !== entry.public_key) continue;
        const key = base + suffix;
        if (objects[key] || materializeOnly && suffix.endsWith('.receipt.json') && !suffix.startsWith(`.prepared-${MEDIA_RECIPE_VERSION}.`) && !suffix.includes('.share-')) continue;
        if (materializeOnly) { objects[key] = { get: await read(manifest.public_bucket, key) }; continue; }
        const headers = { 'content-type': mime, 'cache-control': 'public, max-age=31536000, immutable', 'if-none-match': '*' };
        objects[key] = { get: await read(manifest.public_bucket, key), headers,
          put: await getSignedUrl(client, new PutObjectCommand({ Bucket: manifest.public_bucket, Key: key, ContentType: mime, CacheControl: headers['cache-control'], IfNoneMatch: '*' }),
            { expiresIn: ttlSeconds, signableHeaders: new Set(Object.keys(headers)) }) };
      }
    }
  }
  // A cache-only manifest adds no public objects (see above).
  const grants = { format: 1, publication_id: publicationId, account_id: base.account_id, original_bucket: base.original_bucket,
    public_bucket: base.public_bucket, expires_at: Date.now() + ttlSeconds * 1000, originals, objects, prepared };
  const bytes = Buffer.from(JSON.stringify(grants));
  const key = `build-grants/${base.site_prefix}/${randomUUID()}.json`;
  await client.send(new PutObjectCommand({ Bucket: base.original_bucket, Key: key, Body: bytes, ContentType: 'application/json', CacheControl: 'private, no-store' }));
  return { grant_url: await read(base.original_bucket, key), sha256: createHash('sha256').update(bytes).digest('hex'), publication_id: publicationId };
}
