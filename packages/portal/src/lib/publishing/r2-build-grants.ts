import { randomUUID, createHash } from 'node:crypto';
import { S3Client, GetObjectCommand, PutObjectCommand, getSignedUrl } from '../net/s3';
import { mediaReceiptKey } from '../../../../../scripts/fixtures/static-publication/media-receipt.mjs';

import { MEDIA_VARIANT_SLOTS, MEDIA_RASTER_TYPES, CURRENT_RASTER_TYPES, mediaContentDisposition, mediaRecipe, mediaVariantSuffix, preparedImageReceiptKey, shareCopyTarget, logoVariantTarget, midVariantTarget } from '../../../../../scripts/fixtures/static-publication/media-recipe.mjs';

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
  const legacyPrepared: Record<string, { get: string }> = {};
  const originals: Record<string, string> = {};
  for (const manifest of manifests) for (const entry of manifest.entries) {
    const version = mediaRecipe(manifest);
    if (!entry.source_key.startsWith(`private/${manifest.site_prefix}/originals/`)) throw new Error('Original escaped publication scope');
    originals[entry.source_key] = await read(manifest.original_bucket, entry.source_key);
    const suffixes = [{ suffix: '', mime: entry.mime_type }];
    if ((version === 'v3' ? CURRENT_RASTER_TYPES : MEDIA_RASTER_TYPES).includes(entry.mime_type)) {
      for (const slot of MEDIA_VARIANT_SLOTS) for (const format of ['webp', 'avif']) {
        for (const tail of ['', '.receipt.json']) {
          const key = `private/${manifest.site_prefix}/prepared/${version}/${entry.sha256}/${slot}.${format}${tail}`;
          if (prepared[key] || materializeOnly) continue;
          const headers = { 'content-type': tail ? 'application/json' : `image/${format}`, 'cache-control': 'private, no-store', 'if-none-match': '*' };
          prepared[key] = { get: await read(manifest.original_bucket, key), headers,
            put: await getSignedUrl(client, new PutObjectCommand({ Bucket: manifest.original_bucket, Key: key, ContentType: headers['content-type'], CacheControl: headers['cache-control'], IfNoneMatch: '*' }),
              { expiresIn: ttlSeconds, signableHeaders: new Set(Object.keys(headers)) }) };
        }
        const suffix = mediaVariantSuffix(slot, entry.sha256, format, version);
        suffixes.push({ suffix, mime: `image/${format}` }, { suffix: suffix + '.receipt.json', mime: 'application/json' });
        if (version === 'v3' && !materializeOnly && entry.legacy_prepared_source?.source_sha256 === entry.sha256) {
          for (const tail of ['', '.receipt.json']) {
            const key = `private/${manifest.site_prefix}/prepared/v2/${entry.sha256}/${slot}.${format}${tail}`;
            if (!legacyPrepared[key]) legacyPrepared[key] = { get: await read(manifest.original_bucket, key) };
          }
        }
      }
      if (version === 'v3' && !materializeOnly) {
        const key = preparedImageReceiptKey(manifest.site_prefix, entry.sha256, version, entry.mime_type);
        if (!prepared[key]) {
          const headers = { 'content-type': 'application/json', 'cache-control': 'private, no-store', 'if-none-match': '*' };
          prepared[key] = { get: await read(manifest.original_bucket, key), headers,
            put: await getSignedUrl(client, new PutObjectCommand({ Bucket: manifest.original_bucket, Key: key, ContentType: headers['content-type'], CacheControl: headers['cache-control'], IfNoneMatch: '*' }),
              { expiresIn: ttlSeconds, signableHeaders: new Set(Object.keys(headers)) }) };
        }
      }
    }
    if (manifest.cache_only) continue;
    suffixes.push({ suffix: mediaReceiptKey(manifest, entry).slice(entry.public_key.length), mime: 'application/json' });
    // The og:image copy of a share image on a separate media host, and its receipt.
    const share = shareCopyTarget(manifest, entry);
    if (share) suffixes.push({ suffix: share.suffix, mime: share.mime_type }, { suffix: share.suffix + '.receipt.json', mime: 'application/json' });
    // The site logo's logo variants and their receipt, under the logo's own key only: pages reference no alias of them.
    const logo = logoVariantTarget(manifest, entry);
    const logoSuffixes = new Set(logo ? [...logo.variants.map((variant: { suffix: string }) => variant.suffix), logo.receipt_suffix] : []);
    if (logo) suffixes.push(...logo.variants.map((variant: { suffix: string; mime_type: string }) => ({ suffix: variant.suffix, mime: variant.mime_type })), { suffix: logo.receipt_suffix, mime: 'application/json' });
    // An image's mid variants and their receipt, likewise under its own key only.
    const mid = midVariantTarget(manifest, entry);
    if (mid) {
      for (const suffix of [...mid.variants.map((variant: { suffix: string }) => variant.suffix), mid.receipt_suffix]) logoSuffixes.add(suffix);
      suffixes.push(...mid.variants.map((variant: { suffix: string; mime_type: string }) => ({ suffix: variant.suffix, mime: variant.mime_type })), { suffix: mid.receipt_suffix, mime: 'application/json' });
    }
    for (const base of [entry.public_key, ...(materializeOnly ? [] : entry.aliases ?? []).map((alias: any) => alias.key)]) {
      if (!base.startsWith(`${manifest.site_prefix}/`) || base.split('/').some((part: string) => part === '..' || part === '.')) throw new Error('Public object escaped publication scope');
      for (const { suffix, mime } of suffixes) {
        if (suffix.endsWith('.receipt.json') && base !== entry.public_key) continue;
        if (suffix.startsWith(`.prepared-${version}.`) && base !== entry.public_key) continue;
        if (logoSuffixes.has(suffix) && base !== entry.public_key) continue;
        const key = base + suffix;
        if (objects[key] || materializeOnly && suffix.endsWith('.receipt.json') && !suffix.startsWith(`.prepared-${version}.`) && !suffix.includes('.share-') && !logoSuffixes.has(suffix)) continue;
        if (materializeOnly) { objects[key] = { get: await read(manifest.public_bucket, key) }; continue; }
        // An Office document is stored as a download; the frozen media script sends the granted headers as they are.
        const disposition = suffix ? undefined : mediaContentDisposition(mime);
        const headers: Record<string, string> = { 'content-type': mime, 'cache-control': 'public, max-age=31536000, immutable', 'if-none-match': '*', ...(disposition ? { 'content-disposition': disposition } : {}) };
        objects[key] = { get: await read(manifest.public_bucket, key), headers,
          put: await getSignedUrl(client, new PutObjectCommand({ Bucket: manifest.public_bucket, Key: key, ContentType: mime, ContentDisposition: disposition, CacheControl: headers['cache-control'], IfNoneMatch: '*' }),
            { expiresIn: ttlSeconds, signableHeaders: new Set(Object.keys(headers)) }) };
      }
    }
  }
  // A cache-only manifest adds no public objects (see above).
  const grants = { format: 1, publication_id: publicationId, account_id: base.account_id, original_bucket: base.original_bucket,
    public_bucket: base.public_bucket, expires_at: Date.now() + ttlSeconds * 1000, originals, objects, prepared: { ...legacyPrepared, ...prepared } };
  const bytes = Buffer.from(JSON.stringify(grants));
  const key = `build-grants/${base.site_prefix}/${randomUUID()}.json`;
  await client.send(new PutObjectCommand({ Bucket: base.original_bucket, Key: key, Body: bytes, ContentType: 'application/json', CacheControl: 'private, no-store' }));
  return { grant_url: await read(base.original_bucket, key), sha256: createHash('sha256').update(bytes).digest('hex'), publication_id: publicationId };
}
