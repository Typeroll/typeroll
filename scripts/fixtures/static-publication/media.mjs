import { preparedMediaReuse, materializedPreparedMedia } from './media-prepared.mjs';
export { preparedEntryKey } from './media-prepared.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { S3Client, GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import sharp from 'sharp';
import { mediaReceiptKey } from './media-receipt.mjs';
import { MEDIA_VARIANT_WIDTHS, MEDIA_RASTER_TYPES, CURRENT_RASTER_TYPES, SHARE_RECIPE_VERSION, mediaContentDisposition, mediaRecipe, mediaVariantCandidates, mediaVariantSuffix, rasterFrameCount, animatedRaster, validRasterDimensions, generatedVariantSourcesFor, preparedImageReceiptKey, validPreparedImageReceipt, shareBackground, shareCopyTarget, LOGO_RECIPE_VERSION, LOGO_VARIANT_QUALITY, logoVariantTarget, expectedLogoVariants, validLogoVariantReceipt,
  MID_RECIPE_VERSION, MID_VARIANT_QUALITY, midVariantTarget, expectedMidVariants, validMidVariantReceipt } from './media-recipe.mjs';
import { isSiteIconEntry } from './site-icons.mjs';
import { shareFallbackPlan } from './share-fallback.mjs';
import { isShareImageEntry, needsShareDerivative, shareVariantWidth, renderShareImage, renderShareDerivative } from './share-images.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
/**
 * The formula preparedEntryKey and preparedMediaReuse (media-prepared.mjs) use
 * to name and reuse prepared entries. An engine narrows its media grant with its
 * own bundled copy of them, so the coordinator negotiates narrowed grants only
 * when this frozen source declares the format its own engine code has. Bump it
 * whenever either function changes. 3: the recipe comes from mediaRecipe(manifest)
 * (Core 0.3.75). 4: a site logo's key names its logo recipe and its reuse needs
 * its logo variants (Core 0.3.131). 5: an image that may get a mid variant names
 * its mid recipe and its reuse needs that variant (Core 0.3.179). Sources without
 * this line get full grants.
 */
export const PREPARED_ENTRY_KEY_FORMAT = 5;
// Only this module can pass a whole-publication proof into its bounded slices.
const verifiedRemoteShareFallback = Symbol('verifiedRemoteShareFallback');
const cache = 'public, max-age=31536000, immutable';
async function boundedBytes(response, limit = 25 * 1024 * 1024) {
  const chunks = []; let size = 0;
  for await (const chunk of response) { size += chunk.length; if (size > limit) throw new Error('Media response is too large'); chunks.push(Buffer.from(chunk)); }
  return Buffer.concat(chunks);
}
/**
 * Whether a receipt may be reused. The recipe hash records the exact encoder
 * that produced the bytes, and new receipts keep recording it, but it does not
 * decide reuse: every receipted variant is verified against its own SHA-256,
 * and the transformation contract (widths, formats, quality) is versioned by
 * MEDIA_RECIPE_VERSION in every object key. Requiring the current encoder made
 * a sharp patch release (0.35.4 -> 0.35.5 in Core 0.2.72) fail every site with
 * already-published images on its next publication.
 */
const knownRecipe = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
// Encoding has its own CPU gate, separate from overlapping storage transfers.
let encoding = false; const encoders = [];
async function encode(operation) {
  await new Promise(resolve => { if (!encoding) { encoding = true; resolve(); } else encoders.push(resolve); });
  try { return await operation(); }
  finally { const next = encoders.shift(); if (next) next(); else encoding = false; }
}
// Reserve original, comparison and verification buffers plus variant overhead.
// Small files can overlap; large or unknown files reduce the group automatically.
let transferConcurrency = 16, healthyTransfers = 0;
export function mediaTransferGroupSize(entries, cursor, maximum = transferConcurrency) {
  let bytes = 0, count = 0;
  while (cursor + count < entries.length && count < maximum) {
    const entry = entries[cursor + count].entry ?? entries[cursor + count];
    const size = Number.isSafeInteger(entry.size_bytes) && entry.size_bytes > 0 && entry.size_bytes <= 25 * 1024 * 1024 ? entry.size_bytes : 25 * 1024 * 1024;
    const reserved = size * 3 + 8 * 1024 * 1024;
    if (bytes + reserved > 200 * 1024 * 1024) break;
    bytes += reserved; count++;
  }
  return count;
}
function recoveredTransfers(count) {
  healthyTransfers += count;
  if (healthyTransfers >= 16) { transferConcurrency = Math.min(16, transferConcurrency + 1); healthyTransfers = 0; }
}
// Context is per file, including concurrent batches; never log signed storage URLs.
const mediaContext = new AsyncLocalStorage();
const diagnosticValue = value => JSON.stringify(String(value ?? 'publication').split(/[?#]/)[0].replace(/[\x00-\x1f\x7f]/g, '').slice(0, 140));
function operationLabel(step, key) {
  const entry = mediaContext.getStore();
  return `step=${step} media=${diagnosticValue(entry?.id)} file=${diagnosticValue(entry?.public_path)} object=${diagnosticValue(key?.split('/').at(-1))}`;
}
const transient = (cause, delay = 0) => Object.assign(new Error('media_transfer_interrupted'), { transient: true, delay, cause });
async function mediaOperation(step, key, operation) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try { return await operation(); }
    catch (error) {
      if (error.transient && attempt < 3) {
        transferConcurrency = Math.max(1, Math.floor(transferConcurrency / 2)); healthyTransfers = 0;
        console.warn(`TYPEROLL_MEDIA_RETRY ${operationLabel(step, key)} attempt=${attempt} next=${attempt + 1}`);
        await new Promise(resolve => setTimeout(resolve, Math.max(250 * 2 ** (attempt - 1), Math.min(error.delay || 0, 30000))));
        continue;
      }
      // A fixed locator is printed separately from the cause, which the executor
      // redacts. Preserve the original error code for the coordinator's retry policy.
      error.mediaDiagnostic = `TYPEROLL_MEDIA_FAILURE ${operationLabel(step, key)} attempts=${attempt}`;
      console.error(error.mediaDiagnostic);
      throw error;
    }
  }
}
const responseBytes = response => response.mediaBytes !== undefined ? response.mediaBytes : boundedBytes(response.body);

/**
 * Variants of one image promoted at once: all of them, since an image has at
 * most 10 (5 widths × WebP and AVIF). Entries already overlap in groups, and
 * variants are smaller than the original the group size reserves for.
 */
export const VARIANT_CONCURRENCY = 10;
/**
 * Run tasks with bounded concurrency and keep their order. After a failure no
 * new task starts, but tasks in flight finish before the first error is thrown,
 * so nothing keeps writing after this entry has failed.
 */
export async function boundedAll(tasks, limit) {
  const results = new Array(tasks.length); let next = 0, failed = false, failure;
  await Promise.all(Array.from({ length: Math.min(limit, tasks.length) }, async () => {
    while (!failed && next < tasks.length) {
      const index = next++;
      try { results[index] = await tasks[index](); }
      catch (error) { if (!failed) { failed = true; failure = error; } }
    }
  }));
  if (failed) throw failure;
  return results;
}

/** Runs on the customer's build machine. No original or generated image is committed to Git. */
export async function prepareMedia(publication, root, options = {}) {
  const remoteShareOnly = options[verifiedRemoteShareFallback] === true || Boolean(shareFallbackPlan(publication));
  options.access ??= {};
  const retainedFiles = [];
  for (const previous of publication.retained_media_manifests ?? []) {
    retainedFiles.push(...await prepareMedia({ ...publication, media_manifest: previous, media: previous.entries.map(entry => ({ ...entry })), retained_media_manifests: [] }, root, options));
  }
  const manifest = publication.media_manifest;
  if (!manifest?.entries?.length) return retainedFiles;
  const version = mediaRecipe(manifest);
  const imageTypes = new Set(version === 'v3' ? CURRENT_RASTER_TYPES : MEDIA_RASTER_TYPES);
  const recipe = { version, encoder: sharp.versions, widths: MEDIA_VARIANT_WIDTHS, include_original: true, quality: { webp: 80, avif: 60 },
    ...(version === 'v3' ? { auto_orient: true, preserve_animation: true } : {}) };
  const recipeHash = hash(JSON.stringify(recipe));
  const variantSuffix = (slot, sha256, format) => mediaVariantSuffix(slot, sha256, format, version);
  let credentials;
  try { credentials = options.access.credentials ?? JSON.parse(process.env.TYPEROLL_BUILD_MEDIA_ACCESS ?? ''); }
  catch { throw new Error('Media build access is missing or expired. Redeploy from Typeroll, or provide scoped R2 build credentials when building independently.'); }
  let grants = credentials.objects && credentials.originals ? credentials : null;
  if (credentials.grant_url) {
    const location = new URL(credentials.grant_url);
    if (location.protocol !== 'https:' || location.hostname !== `${manifest.account_id}.r2.cloudflarestorage.com`) throw new Error('Unexpected media grant origin');
    const response = await request(location, {}, 'read_grant', 32 * 1024 * 1024);
    if (!response.ok) throw new Error('Media build access expired. Redeploy from Typeroll.');
    const bytes = await responseBytes(response);
    if (hash(bytes) !== credentials.sha256) throw new Error('Media grants failed integrity verification');
    grants = JSON.parse(bytes.toString());
    if (grants.publication_id !== publication.publication_id || grants.expires_at <= Date.now()) throw new Error('Media grants do not match this publication or have expired');
    credentials = grants;
    options.access.credentials = grants;
  }
  if (grants && (grants.publication_id !== publication.publication_id || grants.expires_at <= Date.now())) throw new Error('Media grants do not match this publication or have expired');
  if (credentials.account_id !== manifest.account_id || credentials.original_bucket !== manifest.original_bucket || credentials.public_bucket !== manifest.public_bucket) throw new Error('Media build access belongs to another publication target');
  options.access.credentials = credentials;
  const client = access => new S3Client({ region: 'auto', endpoint: `https://${manifest.account_id}.r2.cloudflarestorage.com`, credentials: access,
    maxAttempts: 1, forcePathStyle: true, requestChecksumCalculation: 'WHEN_REQUIRED', responseChecksumValidation: 'WHEN_REQUIRED' });
  const source = grants ? null : client(credentials.original);
  const target = grants ? null : client(credentials.public);
  async function request(url, options = {}, step = options.method === 'PUT' ? 'write_object' : 'read_object', limit = 25 * 1024 * 1024) {
    if (!url) throw new Error('This object is outside the publication grant');
    const location = new URL(url);
    if (location.protocol !== 'https:' || location.hostname !== `${manifest.account_id}.r2.cloudflarestorage.com`) throw new Error('Unexpected media storage origin');
    return mediaOperation(step, location.pathname, async () => {
      let response;
      try { response = await fetch(location, { ...options, redirect: 'error', signal: AbortSignal.timeout(30000) }); }
      catch (error) { throw transient(error); }
      if (response.status === 429 || response.status >= 500) {
        const value = response.headers.get('retry-after');
        const delay = value ? (Number.isFinite(Number(value)) ? Number(value) * 1000 : Date.parse(value) - Date.now()) : 0;
        await response.body?.cancel();
        throw transient(undefined, delay);
      }
      if (!response.ok && !(options.method !== 'PUT' && response.status === 404) && !(options.method === 'PUT' && response.status === 412)) {
        await response.body?.cancel();
        throw new Error(`Media storage rejected access (HTTP ${response.status}). Check or renew publication access.`);
      }
      if (options.method !== 'PUT' && response.ok) {
        try { response.mediaBytes = await boundedBytes(response.body, limit); }
        catch (error) {
          if (error.message === 'Media response is too large') throw error;
          throw transient(error);
        }
      }
      return response;
    });
  }
  async function sdkOperation(step, key, operation) {
    return mediaOperation(step, key, async () => {
      try { return await operation(); }
      catch (error) {
        const status = error?.$metadata?.httpStatusCode;
        if (status === 429 || status >= 500 || ['TimeoutError', 'NetworkingError'].includes(error.name) ||
            ['ECONNRESET', 'ETIMEDOUT', 'EPIPE', 'EAI_AGAIN'].includes(error.code)) throw transient(error);
        throw error;
      }
    });
  }
  async function read(bucket, key, original = false, role = original ? 'original' : key.endsWith('.receipt.json') ? 'variant_receipt' : 'variant') {
    const started = Date.now(), counter = options.diagnostics && (options.diagnostics.roles[role] ??= { reads: 0, bytes: 0, ms: 0 });
    if (counter) counter.reads++;
    try {
      let bytes;
      if (grants) {
        const response = await request(original ? grants.originals[key] : grants.objects[key]?.get);
        if (response.status === 404) { await response.body?.cancel(); return null; }
        bytes = await responseBytes(response);
      } else bytes = await sdkOperation('read_object', key, async () => {
        try {
          const result = await (original ? source : target).send(new GetObjectCommand({ Bucket: bucket, Key: key }));
          return await boundedBytes(result.Body);
        } catch (error) { if (error?.$metadata?.httpStatusCode === 404) return null; throw error; }
      });
      if (counter) counter.bytes += bytes?.length ?? 0;
      return bytes;
    } finally { if (counter) counter.ms += Date.now() - started; }
  }
  async function write(key, bytes, contentType) {
    if (grants) {
      const grant = grants.objects[key];
      const response = await request(grant?.put, { method: 'PUT', headers: grant?.headers, body: bytes });
      await response.body?.cancel();
    } else {
      await sdkOperation('write_object', key, async () => {
        try { await target.send(new PutObjectCommand({ Bucket: manifest.public_bucket, Key: key, Body: bytes, ContentType: contentType, ...(mediaContentDisposition(contentType) ? { ContentDisposition: mediaContentDisposition(contentType) } : {}), CacheControl: cache, IfNoneMatch: '*' })); }
        catch (error) { if (error?.$metadata?.httpStatusCode !== 412) throw error; }
      });
    }
  }
  /** Write an immutable public object once. An existing object is kept, and the stored bytes are returned. */
  async function putOnce(key, bytes, contentType) {
    const existing = await read(manifest.public_bucket, key);
    if (existing) return existing;
    await write(key, bytes, contentType);
    const stored = await read(manifest.public_bucket, key);
    if (!stored) throw new Error('Published media failed byte verification');
    return stored;
  }
  /**
   * The og:image copy of a share image served from a separate media host goes
   * to that host's namespace, next to its variants, instead of the website.
   * Its key depends on the source and recipe only: an unchanged copy, with its
   * receipt, is reused and never rendered again. A copy that cannot be written
   * fails this entry, so the previous publication stays live.
   */
  async function prepareShareCopy(entry, media, readSource) {
    const target = shareCopyTarget(manifest, entry);
    if (!target || options.cacheOnly || !media) return;
    if (target.kind === 'card' ? !isShareImageEntry(publication, entry) : !needsShareDerivative(publication, entry, media.width)) return;
    // Without exact grants for both objects the page keeps its website copy.
    if (grants && !(grants.objects[target.key] && grants.objects[target.receipt_key])) return;
    const valid = receipt => receipt?.format === 1 && receipt.kind === target.kind && receipt.source_sha256 === entry.sha256 && receipt.mime_type === target.mime_type &&
      /^[a-f0-9]{64}$/.test(receipt.sha256) && [receipt.size_bytes, receipt.width, receipt.height].every(value => Number.isSafeInteger(value) && value > 0);
    let receipt, copy;
    const receiptBytes = await read(manifest.public_bucket, target.receipt_key, false, 'share_receipt');
    if (receiptBytes) {
      try { receipt = JSON.parse(receiptBytes.toString()); } catch { receipt = null; }
      if (!valid(receipt)) throw new Error('Invalid share copy receipt');
      copy = await read(manifest.public_bucket, target.key, false, 'share_copy');
      if (!copy || hash(copy) !== receipt.sha256 || copy.length !== receipt.size_bytes) throw new Error('Prepared media failed byte verification');
    } else {
      if (options.materializeOnly) return;
      copy = await read(manifest.public_bucket, target.key, false, 'share_copy');
      if (!copy) {
        const source = await readSource(target.kind);
        if (!source) return;
        let rendered;
        // An image the encoder cannot copy keeps its page as it is, as at build time; storage failures still stop the build.
        try {
          rendered = target.kind === 'card'
            ? await encode(() => renderShareImage(source, shareBackground(manifest.share_background)))
            : (await encode(() => renderShareDerivative(source))).bytes;
        } catch (error) { console.warn(`share_image_copy_skipped: ${error instanceof Error ? error.name : 'error'}`); return; }
        copy = await putOnce(target.key, rendered, target.mime_type);
      }
      // An earlier, interrupted attempt may have stored the copy without its receipt: describe those bytes.
      const metadata = await sharp(copy).metadata();
      receipt = { format: 1, recipe: SHARE_RECIPE_VERSION, kind: target.kind, source_sha256: entry.sha256, mime_type: target.mime_type,
        sha256: hash(copy), size_bytes: copy.length, width: metadata.width, height: metadata.height };
      const saved = JSON.parse((await putOnce(target.receipt_key, Buffer.from(JSON.stringify(receipt)), 'application/json')).toString());
      if (!valid(saved) || saved.sha256 !== receipt.sha256) throw new Error('A public media path already contains different bytes. Choose a new path to preserve published versions.');
    }
    for (const alias of options.materializeOnly ? [] : entry.aliases ?? []) {
      if (alias.key === entry.public_key) continue;
      if (hash(await putOnce(alias.key + target.suffix, copy, target.mime_type)) !== receipt.sha256) throw new Error('A public media path already contains different bytes. Choose a new path to preserve published versions.');
    }
    if (!options.prepareOnly) {
      media.share_copy = { kind: target.kind, url: target.url, mime_type: target.mime_type, width: receipt.width, height: receipt.height, sha256: receipt.sha256, size_bytes: receipt.size_bytes };
      // With proven space for every possible remote share redirect, rendering
      // never needs this local fallback. Cold preparation still verifies bytes.
      if (remoteShareOnly && !isSiteIconEntry(publication, entry)) return true;
      // The offline renderer normally links to this verified remote copy. Keep
      // these same bytes for its website fallback instead of downloading and
      // rendering the source again when the redirect budget is exhausted.
      const localPath = entry.public_path + target.suffix;
      const destination = path.resolve(root, '.publication-media', localPath.slice(1));
      if (!destination.startsWith(path.resolve(root, '.publication-media') + path.sep)) throw new Error('Invalid share copy output path');
      await fs.mkdir(path.dirname(destination), { recursive: true });
      await fs.writeFile(destination, copy);
      sameHostFiles.push({ source: destination, path: localPath, local_only: true, share_copy_sha256: receipt.sha256 });
    }
    return true;
  }
  /**
   * Logo variants (LOGO_VARIANT_WIDTHS) of the site logo, for its srcset from
   * render version 37. Like a share copy, their keys depend on the source and
   * recipe only, and one receipt, written after every copy was read back,
   * names their bytes: an unchanged logo is never encoded again. Without
   * exact grants, or when the encoder cannot read the logo, the page keeps
   * its markup without them; storage failures still stop the build.
   */
  async function prepareLogoVariants(entry, media, readSource) {
    if (media && !options.prepareOnly) delete media.logo_variants;
    const target = logoVariantTarget(manifest, entry);
    if (!target || options.cacheOnly || !media || media.animated === true) return;
    const expected = expectedLogoVariants(target, media.width);
    if (!expected.length || grants && !(grants.objects[target.receipt_key] && expected.every(variant => grants.objects[variant.key]))) return;
    let receipt;
    const copies = [];
    const receiptBytes = await read(manifest.public_bucket, target.receipt_key, false, 'logo_receipt');
    if (receiptBytes) {
      try { receipt = JSON.parse(receiptBytes.toString()); } catch { receipt = null; }
      if (!validLogoVariantReceipt(receipt, entry.sha256, media.width)) throw new Error('Invalid logo variant receipt');
      for (const [index, variant] of expected.entries()) {
        const bytes = await read(manifest.public_bucket, variant.key, false, 'logo_variant');
        if (!bytes || hash(bytes) !== receipt.variants[index].sha256 || bytes.length !== receipt.variants[index].size_bytes) throw new Error('Prepared media failed byte verification');
        copies.push(bytes);
      }
    } else {
      if (options.materializeOnly) return;
      const source = await readSource();
      if (!source) return;
      for (const variant of expected) {
        let bytes = await read(manifest.public_bucket, variant.key, false, 'logo_variant');
        if (!bytes) {
          let encoded;
          try {
            encoded = await encode(() => sharp(source).rotate()
              .resize({ width: variant.width, withoutEnlargement: true })[variant.format]({ quality: LOGO_VARIANT_QUALITY[variant.format] }).toBuffer());
          } catch (error) { console.warn(`logo_variants_skipped: ${error instanceof Error ? error.name : 'error'}`); return; }
          // An earlier, interrupted attempt may have stored this copy: its bytes are the ones described.
          bytes = await putOnce(variant.key, encoded, variant.mime_type);
        }
        copies.push(bytes);
      }
      receipt = { format: 1, recipe: LOGO_RECIPE_VERSION, source_sha256: entry.sha256, width: media.width,
        variants: expected.map((variant, index) => ({ width: variant.width, format: variant.format, sha256: hash(copies[index]), size_bytes: copies[index].length })) };
      const saved = JSON.parse((await putOnce(target.receipt_key, Buffer.from(JSON.stringify(receipt)), 'application/json')).toString());
      if (!validLogoVariantReceipt(saved, entry.sha256, media.width) || JSON.stringify(saved.variants) !== JSON.stringify(receipt.variants)) throw new Error('A public media path already contains different bytes. Choose a new path to preserve published versions.');
    }
    if (options.prepareOnly) return true;
    media.logo_variants = expected.map((variant, index) => ({ width: variant.width, format: variant.format, cdn_url: variant.url,
      size_bytes: receipt.variants[index].size_bytes, sha256: receipt.variants[index].sha256 }));
    // A website that serves its own media publishes the copies beside the logo.
    if (manifest.delivery === 'static' || manifest.media_host === manifest.website_host) {
      for (const [index, variant] of expected.entries()) {
        const publicPath = entry.public_path + variant.suffix, { sha256, size_bytes } = receipt.variants[index];
        const reusable = options.reusableFiles?.[publicPath.slice(1)];
        if (reusable?.sha256 === sha256 && reusable.size === size_bytes) { sameHostFiles.push({ path: publicPath, reused: true, sha256, size: size_bytes }); continue; }
        const destination = path.resolve(root, '.publication-media', publicPath.slice(1));
        if (!destination.startsWith(path.resolve(root, '.publication-media') + path.sep)) throw new Error('Invalid media output path');
        await fs.mkdir(path.dirname(destination), { recursive: true });
        await fs.writeFile(destination, copies[index]);
        sameHostFiles.push({ source: destination, path: publicPath });
      }
    }
    return true;
  }
  /**
   * The mid variant (MID_VARIANT_WIDTH) of an image at least 1024 px wide, for
   * its srcset between 640w and 1024w. Prepared exactly as the logo variants:
   * keys depend on the source and recipe only, and one receipt, written after
   * both copies were read back, names their bytes, so an unchanged image is
   * never encoded again. Without exact grants, or when the encoder cannot
   * read the image, the page keeps its srcset without the copy; storage
   * failures still stop the build.
   */
  async function prepareMidVariants(entry, media, readSource) {
    if (media && !options.prepareOnly) delete media.mid_variants;
    const target = midVariantTarget(manifest, entry);
    if (!target || options.cacheOnly || !media || media.animated === true) return;
    const expected = expectedMidVariants(target, media.width);
    if (!expected.length || grants && !(grants.objects[target.receipt_key] && expected.every(variant => grants.objects[variant.key]))) return;
    let receipt;
    const copies = [];
    const receiptBytes = await read(manifest.public_bucket, target.receipt_key, false, 'mid_receipt');
    if (receiptBytes) {
      try { receipt = JSON.parse(receiptBytes.toString()); } catch { receipt = null; }
      if (!validMidVariantReceipt(receipt, entry.sha256, media.width)) throw new Error('Invalid mid variant receipt');
      for (const [index, variant] of expected.entries()) {
        const bytes = await read(manifest.public_bucket, variant.key, false, 'mid_variant');
        if (!bytes || hash(bytes) !== receipt.variants[index].sha256 || bytes.length !== receipt.variants[index].size_bytes) throw new Error('Prepared media failed byte verification');
        copies.push(bytes);
      }
    } else {
      if (options.materializeOnly) return;
      const source = await readSource();
      if (!source) return;
      for (const variant of expected) {
        let bytes = await read(manifest.public_bucket, variant.key, false, 'mid_variant');
        if (!bytes) {
          let encoded;
          try {
            encoded = await encode(() => sharp(source).rotate()
              .resize({ width: variant.width, withoutEnlargement: true })[variant.format]({ quality: MID_VARIANT_QUALITY[variant.format] }).toBuffer());
          } catch (error) { console.warn(`mid_variants_skipped: ${error instanceof Error ? error.name : 'error'}`); return; }
          // An earlier, interrupted attempt may have stored this copy: its bytes are the ones described.
          bytes = await putOnce(variant.key, encoded, variant.mime_type);
        }
        copies.push(bytes);
      }
      receipt = { format: 1, recipe: MID_RECIPE_VERSION, source_sha256: entry.sha256, width: media.width,
        variants: expected.map((variant, index) => ({ width: variant.width, format: variant.format, sha256: hash(copies[index]), size_bytes: copies[index].length })) };
      const saved = JSON.parse((await putOnce(target.receipt_key, Buffer.from(JSON.stringify(receipt)), 'application/json')).toString());
      if (!validMidVariantReceipt(saved, entry.sha256, media.width) || JSON.stringify(saved.variants) !== JSON.stringify(receipt.variants)) throw new Error('A public media path already contains different bytes. Choose a new path to preserve published versions.');
    }
    if (options.prepareOnly) return true;
    media.mid_variants = expected.map((variant, index) => ({ width: variant.width, format: variant.format, cdn_url: variant.url,
      size_bytes: receipt.variants[index].size_bytes, sha256: receipt.variants[index].sha256 }));
    // A website that serves its own media publishes the copies beside the image.
    if (manifest.delivery === 'static' || manifest.media_host === manifest.website_host) {
      for (const [index, variant] of expected.entries()) {
        const publicPath = entry.public_path + variant.suffix, { sha256, size_bytes } = receipt.variants[index];
        const reusable = options.reusableFiles?.[publicPath.slice(1)];
        if (reusable?.sha256 === sha256 && reusable.size === size_bytes) { sameHostFiles.push({ path: publicPath, reused: true, sha256, size: size_bytes }); continue; }
        const destination = path.resolve(root, '.publication-media', publicPath.slice(1));
        if (!destination.startsWith(path.resolve(root, '.publication-media') + path.sep)) throw new Error('Invalid media output path');
        await fs.mkdir(path.dirname(destination), { recursive: true });
        await fs.writeFile(destination, copies[index]);
        sameHostFiles.push({ source: destination, path: publicPath });
      }
    }
    return true;
  }
  /** Verified original bytes, read only when a logo or mid variant must be encoded. */
  const originalSource = (entry, original) => async () => {
    const bytes = original ?? await read(manifest.original_bucket, entry.source_key, true);
    return bytes && hash(bytes) === entry.sha256 ? bytes : null;
  };
  /** Verified bytes a share copy is made from: the original for a card, the chosen WebP variant for a photo. */
  const shareSource = (entry, media, original) => async kind => {
    if (kind === 'card') {
      const bytes = original ?? await read(manifest.original_bucket, entry.source_key, true);
      return bytes && hash(bytes) === entry.sha256 ? bytes : null;
    }
    const webp = (media.variants ?? []).filter(variant => variant.format === 'webp');
    const width = shareVariantWidth(webp.map(variant => variant.width));
    const variant = webp.find(candidate => candidate.width === width);
    if (!variant) return null;
    const bytes = await read(manifest.public_bucket, entry.public_key + variantSuffix(width === media.width ? 'original' : `w${width}`, entry.sha256, 'webp'));
    return bytes && hash(bytes) === variant.sha256 ? bytes : null;
  };
  const sameHostFiles = [];
  try {
    const processEntry = async entry => {
      if (!entry.source_key.startsWith(`private/${manifest.site_prefix}/originals/`) || !entry.public_key.startsWith(`${manifest.site_prefix}/`)) throw new Error('Media entry escaped its site namespace');
      const completionKey = mediaReceiptKey(manifest, entry);
      const canComplete = !options.cacheOnly && (!grants || Boolean(grants.objects[completionKey]));
      const completionBytes = canComplete ? await read(manifest.public_bucket, completionKey, false, 'completion_receipt') : null;
      const media = publication.media.find(item => item.id === entry.id);
      if (completionBytes) {
        const completed = JSON.parse(completionBytes.toString());
        if (completed.format !== 1 || completed.key !== completionKey || !knownRecipe(completed.recipe_sha256) ||
            !Array.isArray(completed.variants)) throw new Error('Invalid media completion receipt');
        if (version === 'v3' && imageTypes.has(entry.mime_type) && (!Number.isSafeInteger(completed.pages) || completed.pages < 1 || completed.pages > 100_000 ||
            !validRasterDimensions(completed.width, completed.height, completed.source_width, completed.source_height) ||
            !['jpeg', 'png', 'webp', 'gif', 'heif', 'tiff'].includes(completed.source_format) || typeof completed.animated !== 'boolean' ||
            completed.animated && (completed.pages < 2 || !['gif', 'png', 'webp', 'heif'].includes(completed.source_format)) ||
            !completed.animated && completed.pages > 1 && ['gif', 'png', 'webp'].includes(completed.source_format))) throw new Error('Invalid media completion receipt');
        const expected = imageTypes.has(entry.mime_type) && !(version === 'v3' && completed.animated) ? mediaVariantCandidates(completed.width).flatMap(({ width }) => ['webp', 'avif'].map(format => ({ width, format }))) : [];
        if ((imageTypes.has(entry.mime_type) && (!Number.isSafeInteger(completed.width) || completed.width < 1 || !Number.isSafeInteger(completed.height) || completed.height < 1)) ||
            expected.length !== completed.variants.length || expected.some((variant, index) => {
              const actual = completed.variants[index];
              return actual.width !== variant.width || actual.format !== variant.format || !/^[a-f0-9]{64}$/.test(actual.sha256) || !Number.isSafeInteger(actual.size_bytes) || actual.size_bytes < 1;
            })) throw new Error('Invalid media completion receipt');
        media.width = completed.width; media.height = completed.height;
        if (version === 'v3') { media.source_width = completed.source_width; media.source_height = completed.source_height; }
        media.generated_variant_sources = generatedVariantSourcesFor(entry.registered_variant_aliases, entry.sha256, version === 'v3' ? completed.source_width : completed.width, completed.width);
        if (version === 'v3' && imageTypes.has(entry.mime_type)) media.animated = completed.animated;
        media.variants = completed.variants.map(variant => ({ width: variant.width, format: variant.format, size_bytes: variant.size_bytes, sha256: variant.sha256,
          cdn_url: entry.cdn_url + variantSuffix(variant.width === completed.width ? 'original' : `w${variant.width}`, entry.sha256, variant.format) }));
        const sharedCopy = await prepareShareCopy(entry, media, shareSource(entry, media));
        await prepareLogoVariants(entry, media, originalSource(entry));
        await prepareMidVariants(entry, media, originalSource(entry));
        // Without a verified remote share copy, the offline renderer still
        // needs the prepared WebP variant for its local JPEG fallback.
        const websiteServed = manifest.delivery === 'static' || manifest.media_host === manifest.website_host;
        if (!options.prepareOnly && !websiteServed && sharedCopy && options.diagnostics &&
            (needsShareDerivative(publication, entry, completed.width) || (!isSiteIconEntry(publication, entry) && isShareImageEntry(publication, entry)))) options.diagnostics.share_sources_avoided++;
        if (!options.prepareOnly && !websiteServed && !sharedCopy && needsShareDerivative(publication, entry, completed.width)) {
          const width = shareVariantWidth(completed.variants.filter(variant => variant.format === 'webp').map(variant => variant.width));
          const variant = completed.variants.find(candidate => candidate.format === 'webp' && candidate.width === width);
          if (variant) {
            const suffix = variantSuffix(variant.width === completed.width ? 'original' : `w${variant.width}`, entry.sha256, 'webp');
            const destination = path.resolve(root, '.publication-media', (entry.public_path + suffix).slice(1));
            if (!destination.startsWith(path.resolve(root, '.publication-media') + path.sep)) throw new Error('Invalid media output path');
            const bytes = await read(manifest.public_bucket, entry.public_key + suffix);
            if (bytes && hash(bytes) === variant.sha256) {
              await fs.mkdir(path.dirname(destination), { recursive: true });
              await fs.writeFile(destination, bytes);
              sameHostFiles.push({ source: destination, path: entry.public_path + suffix, local_only: true });
            }
          }
        }
        // A durable completion receipt replaces library-wide revalidation. Only
        // artifacts included in this static output need downloading and hashing.
        // A share image on a separate media host is read locally for its PNG copy, never published on the website host.
        const shareOnly = !sharedCopy && !(manifest.delivery === 'static' || manifest.media_host === manifest.website_host || isSiteIconEntry(publication, entry)) && isShareImageEntry(publication, entry);
        if (!options.prepareOnly && (manifest.delivery === 'static' || manifest.media_host === manifest.website_host || isSiteIconEntry(publication, entry) || shareOnly)) {
          const artifacts = [{ key: entry.source_key, original: true, sha256: entry.sha256, size_bytes: entry.size_bytes, path: entry.public_path },
            ...completed.variants.map(variant => { const suffix = variantSuffix(variant.width === completed.width ? 'original' : `w${variant.width}`, entry.sha256, variant.format); return { ...variant, key: entry.public_key + suffix, path: entry.public_path + suffix }; })];
          for (const artifact of artifacts) {
            if (manifest.delivery !== 'static' && manifest.media_host !== manifest.website_host && !artifact.original) continue;
            const reusable = options.reusableFiles?.[artifact.path.slice(1)];
            if (!(artifact.original && (isSiteIconEntry(publication, entry) || isShareImageEntry(publication, entry))) && reusable?.sha256 === artifact.sha256 && reusable.size === artifact.size_bytes) {
              sameHostFiles.push({ path: artifact.path, reused: true, sha256: artifact.sha256, size: artifact.size_bytes });
              continue;
            }
            const destination = path.resolve(root, '.publication-media', artifact.path.slice(1));
            if (!destination.startsWith(path.resolve(root, '.publication-media') + path.sep)) throw new Error('Invalid media output path');
            let bytes = await fs.readFile(destination).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
            if (!bytes) bytes = await read(artifact.original ? manifest.original_bucket : manifest.public_bucket, artifact.key, artifact.original);
            if (!bytes || hash(bytes) !== artifact.sha256 || (artifact.size_bytes && bytes.length !== artifact.size_bytes)) throw new Error('Prepared media failed byte verification');
            await fs.mkdir(path.dirname(destination), { recursive: true });
            await fs.writeFile(destination, bytes);
            // On a separate media host a site icon is read locally for its favicon files only; its
            // website path may be redirected to that host.
            const localOnly = shareOnly || !(manifest.delivery === 'static' || manifest.media_host === manifest.website_host);
            sameHostFiles.push({ source: destination, path: artifact.path, ...(localOnly ? { local_only: true } : {}) });
          }
        }
        return;
      }
      const completedVariants = [];
      const bytes = await read(manifest.original_bucket, entry.source_key, true);
      if (!bytes || hash(bytes) !== entry.sha256 || (entry.size_bytes && bytes.length !== entry.size_bytes)) throw new Error('Original image failed SHA-256 verification');
      async function store(bytes, key, contentType, publicPath, copyToWebsite = true, verifiedExisting = undefined) {
        if (!key.startsWith(`${manifest.site_prefix}/`)) throw new Error('Media alias escaped its site namespace');
        const digest = hash(bytes);
        if (!options.materializeOnly) {
          const existing = verifiedExisting === undefined ? await read(manifest.public_bucket, key) : verifiedExisting;
          if (existing && hash(existing) !== digest) throw new Error('A public media path already contains different bytes. Choose a new path to preserve published versions.');
          if (!existing) {
            await write(key, bytes, contentType);
            const verified = await read(manifest.public_bucket, key);
            if (!verified || hash(verified) !== digest) throw new Error('Published media failed byte verification');
          }
        }
        const sameHost = manifest.delivery === 'static' || manifest.media_host === manifest.website_host || (publicPath === entry.public_path && isSiteIconEntry(publication, entry));
        const shareOnly = !sameHost && publicPath === entry.public_path && isShareImageEntry(publication, entry);
        if (copyToWebsite && !options.prepareOnly && (sameHost || shareOnly)) {
          const destination = path.resolve(root, '.publication-media', publicPath.slice(1));
          if (!destination.startsWith(path.resolve(root, '.publication-media') + path.sep)) throw new Error('Invalid media output path');
          const retained = await fs.readFile(destination).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
          if (retained && hash(retained) !== hash(bytes)) throw new Error('Static media paths contain conflicting retained assets');
          await fs.mkdir(path.dirname(destination), { recursive: true });
          await fs.writeFile(destination, bytes);
          const localOnly = shareOnly || !(manifest.delivery === 'static' || manifest.media_host === manifest.website_host);
          sameHostFiles.push({ source: destination, path: publicPath, ...(localOnly ? { local_only: true } : {}) });
        }
      }
      // The original and its variants are independent objects. Promote them
      // concurrently: a first publication after background preparation copies
      // every variant from the private cache, and doing that one variant at a
      // time made it as slow as the preparation itself (Moveria FR-02).
      const promoteOriginal = async () => {
        if (!options.cacheOnly) await store(bytes, entry.public_key, entry.mime_type, entry.public_path);
        for (const alias of options.cacheOnly || options.materializeOnly ? [] : entry.aliases ?? []) if (alias.key !== entry.public_key) await store(bytes, alias.key, entry.mime_type, new URL(alias.url).pathname, false);
      };
      const prepareVariants = async () => {
        if (!imageTypes.has(entry.mime_type)) return;
        const metadata = await mediaOperation('inspect_image', entry.public_key, () => sharp(bytes).metadata());
        const dimensions = version === 'v3' ? metadata.autoOrient ?? metadata : metadata;
        media.width = dimensions.width; media.height = dimensions.height; media.variants = [];
        media.generated_variant_sources = generatedVariantSourcesFor(entry.registered_variant_aliases, entry.sha256, metadata.width, media.width);
        if (version === 'v3') {
          media.pages = await mediaOperation('inspect_image', entry.public_key, () => rasterFrameCount(metadata, entry.mime_type, bytes));
          media.animated = animatedRaster({ ...metadata, pages: media.pages }, entry.mime_type);
          media.source_format = metadata.format;
          media.source_width = metadata.width; media.source_height = metadata.height;
          if (media.animated) return;
        }
        const websiteServed = manifest.delivery === 'static' || manifest.media_host === manifest.website_host;
        const shareWidth = !options.prepareOnly && !websiteServed && needsShareDerivative(publication, entry, media.width)
          ? shareVariantWidth(mediaVariantCandidates(media.width).map(candidate => candidate.width)) : null;
        const tasks = mediaVariantCandidates(media.width).flatMap(({ width, slot }) => ['webp', 'avif'].map(format => async () => {
            // A receipt is written only after reading back the immutable variant.
            // It binds reuse to the original, exact encoder and transformation recipe.
            const suffix = variantSuffix(slot, entry.sha256, format);
            const key = entry.public_key + suffix;
            const receiptKey = key + '.receipt.json';
            const publicPath = entry.public_path + suffix;
            const hasReceiptAccess = !grants || Boolean(grants.objects[receiptKey]);
            const receiptBytes = !options.cacheOnly && hasReceiptAccess ? await read(manifest.public_bucket, receiptKey) : null;
            let variant, verifiedVariant, variantRecipe = recipeHash;
            if (receiptBytes) {
              let receipt;
              try { receipt = JSON.parse(receiptBytes.toString()); } catch { throw new Error('Invalid media preparation receipt'); }
              if (receipt.source_sha256 !== entry.sha256 || !knownRecipe(receipt.recipe_sha256) || receipt.width !== width || receipt.format !== format ||
                  !/^[a-f0-9]{64}$/.test(receipt.sha256) || !Number.isSafeInteger(receipt.size_bytes) || receipt.size_bytes < 1) throw new Error('Media preparation recipe changed. Prepare a new versioned media path.');
              variant = await read(manifest.public_bucket, key);
              if (variant && (hash(variant) !== receipt.sha256 || variant.length !== receipt.size_bytes)) throw new Error('Prepared media failed byte verification');
              verifiedVariant = variant; if (variant) variantRecipe = receipt.recipe_sha256;
            }
            const preparedKey = `private/${manifest.site_prefix}/prepared/${version}/${entry.sha256}/${slot}.${format}`;
            const cachedGrant = grants?.prepared?.[preparedKey], cachedReceiptGrant = grants?.prepared?.[preparedKey + '.receipt.json'];
            let cachedReceipt;
            if (!options.materializeOnly && cachedReceiptGrant) {
              const response = await request(cachedReceiptGrant.get, {}, 'read_variant_receipt', 8192);
              if (response.ok) {
                cachedReceipt = JSON.parse((await responseBytes(response)).toString());
                if (cachedReceipt.source_sha256 === entry.sha256 && knownRecipe(cachedReceipt.recipe_sha256) && cachedReceipt.width === width && cachedReceipt.format === format) {
                  // A public variant may already be verified. Read its private
                  // receipt too, so warm builds do not repeat conditional PUTs.
                  if (!variant) {
                    const cached = await request(cachedGrant.get);
                    if (cached.ok) { variant = await responseBytes(cached); variantRecipe = cachedReceipt.recipe_sha256; }
                    else { await cached.body?.cancel(); if (cached.status !== 404) throw new Error('media_transfer_interrupted'); }
                  }
                  if (variant && (hash(variant) !== cachedReceipt.sha256 || variant.length !== cachedReceipt.size_bytes)) throw new Error('Prepared media failed byte verification');
                } else throw new Error('Invalid media preparation receipt');
              } else { await response.body?.cancel(); if (response.status !== 404) throw new Error('media_transfer_interrupted'); }
            }
            if (!variant && options.materializeOnly) throw new Error('Prepared media is unavailable. Redeploy to prepare the missing variant.');
            // A v2-ready source can keep its exact verified encodings when
            // auto-orientation and animation preservation change no pixels.
            // New uploads have no legacy grant or probe; oriented/animated
            // sources and newly supported TIFF never enter this path.
            if (!variant && version === 'v3' && entry.legacy_prepared_source?.source_sha256 === entry.sha256 &&
                (!metadata.orientation || metadata.orientation === 1) && media.width === metadata.width && media.height === metadata.height &&
                !media.animated && ['jpeg', 'png', 'webp', 'gif', 'heif'].includes(metadata.format)) {
              const legacyKey = `private/${manifest.site_prefix}/prepared/v2/${entry.sha256}/${slot}.${format}`;
              const legacy = grants?.prepared?.[legacyKey], legacyReceipt = grants?.prepared?.[legacyKey + '.receipt.json'];
              if (legacy && legacyReceipt) {
                const received = await request(legacyReceipt.get, {}, 'read_variant_receipt', 8192);
                if (received.ok) {
                  const prior = JSON.parse((await responseBytes(received)).toString());
                  if (prior.source_sha256 !== entry.sha256 || prior.width !== width || prior.format !== format || !knownRecipe(prior.recipe_sha256) ||
                      !/^[a-f0-9]{64}$/.test(prior.sha256 ?? '') || !Number.isSafeInteger(prior.size_bytes) || prior.size_bytes < 1 || prior.size_bytes > 25 * 1024 * 1024) throw new Error('Invalid legacy prepared media receipt');
                  const object = await request(legacy.get);
                  if (object.ok) {
                    variant = await responseBytes(object);
                    if (hash(variant) !== prior.sha256 || variant.length !== prior.size_bytes) throw new Error('Prepared media failed byte verification');
                    variantRecipe = prior.recipe_sha256;
                  } else await object.body?.cancel();
                } else await received.body?.cancel();
              }
            }
            if (!variant) variant = await mediaOperation('encode_variant', key, () => encode(() => {
              const image = sharp(bytes);
              return (version === 'v3' ? image.rotate() : image).resize({ width, withoutEnlargement: true })[format]({ quality: recipe.quality[format] }).toBuffer();
            }));
            if (!options.materializeOnly && !cachedReceipt && cachedGrant && cachedReceiptGrant) {
              const saved = await request(cachedGrant.put, { method: 'PUT', headers: cachedGrant.headers, body: variant });
              await saved.body?.cancel();
              if (!saved.ok && saved.status !== 412) throw new Error('media_transfer_interrupted');
              const verified = await request(cachedGrant.get);
              if (!verified.ok || hash(await responseBytes(verified)) !== hash(variant)) throw new Error('Prepared media failed byte verification');
              const body = JSON.stringify({ source_sha256: entry.sha256, recipe_sha256: variantRecipe, width, format, sha256: hash(variant), size_bytes: variant.length });
              const savedReceipt = await request(cachedReceiptGrant.put, { method: 'PUT', headers: cachedReceiptGrant.headers, body });
              await savedReceipt.body?.cancel();
              if (!savedReceipt.ok && savedReceipt.status !== 412) throw new Error('media_transfer_interrupted');
            }
            const result = { variant: { width, format, size_bytes: variant.length, sha256: hash(variant), cdn_url: entry.cdn_url + suffix }, completed: { width, format, sha256: hash(variant), size_bytes: variant.length } };
            if (options.cacheOnly) return result;
            await store(variant, key, `image/${format}`, publicPath, true, verifiedVariant);
            // The WebP a large share image is copied from at build time (share-images.mjs), read locally only for that.
            if (format === 'webp' && width === shareWidth && !options.cacheOnly) {
              const destination = path.resolve(root, '.publication-media', publicPath.slice(1));
              if (!destination.startsWith(path.resolve(root, '.publication-media') + path.sep)) throw new Error('Invalid media output path');
              await fs.mkdir(path.dirname(destination), { recursive: true });
              await fs.writeFile(destination, variant);
              sameHostFiles.push({ source: destination, path: publicPath, local_only: true });
            }
            // A reused variant keeps the receipt, and the encoder, that describe its bytes.
            const receipt = verifiedVariant && receiptBytes ? receiptBytes : Buffer.from(JSON.stringify({ source_sha256: entry.sha256, recipe_sha256: variantRecipe, width, format, sha256: hash(variant), size_bytes: variant.length }));
            if (hasReceiptAccess && !options.materializeOnly) await store(receipt, receiptKey, 'application/json', '', false, receiptBytes);
            for (const alias of options.materializeOnly ? [] : entry.aliases ?? []) if (alias.key !== entry.public_key) await store(variant, alias.key + suffix, `image/${format}`, new URL(alias.url).pathname + suffix, false);
            return result;
        }));
        // Results keep candidate order, which the completion receipt checks.
        for (const result of await boundedAll(tasks, VARIANT_CONCURRENCY)) if (result) { media.variants.push(result.variant); completedVariants.push(result.completed); }
      };
      const [original, variants] = await Promise.allSettled([promoteOriginal(), prepareVariants()]);
      if (original.status === 'rejected') throw original.reason;
      if (variants.status === 'rejected') throw variants.reason;
      // Private metadata is published last, after every variant's bytes have
      // been read back. Previews never need to decode images or guess costs.
      const metadataKey = version === 'v3' && imageTypes.has(entry.mime_type) ? preparedImageReceiptKey(manifest.site_prefix, entry.sha256, version, entry.mime_type) : null;
      const metadataGrant = metadataKey && !options.materializeOnly ? grants?.prepared?.[metadataKey] : null;
      if (metadataGrant) {
        const value = { format: 1, recipe: version, source_sha256: entry.sha256, recipe_sha256: recipeHash, mime_type: entry.mime_type, width: media.width, height: media.height,
          source_width: media.source_width, source_height: media.source_height, pages: media.pages, animated: media.animated, source_format: media.source_format,
          variants: completedVariants.map(variant => ({ ...variant, slot: variant.width === media.width ? 'original' : `w${variant.width}` })) };
        if (!validPreparedImageReceipt(value, entry.sha256, version, entry.mime_type)) throw new Error('Invalid prepared image metadata');
        const same = prior => validPreparedImageReceipt(prior, entry.sha256, version, entry.mime_type) && ['width', 'height', 'source_width', 'source_height', 'pages', 'animated', 'source_format', 'variants'].every(field => JSON.stringify(prior[field]) === JSON.stringify(value[field]));
        let response = await request(metadataGrant.get, {}, 'read_image_metadata', 16384);
        if (response.ok) {
          if (!same(JSON.parse((await responseBytes(response)).toString()))) throw new Error('Prepared image metadata changed');
        } else {
          if (response.status !== 404) throw new Error('Prepared image metadata unavailable');
          const saved = await request(metadataGrant.put, { method: 'PUT', headers: metadataGrant.headers, body: JSON.stringify(value) });
          await saved.body?.cancel();
          if (!saved.ok && saved.status !== 412) throw new Error('Prepared image metadata unavailable');
          response = await request(metadataGrant.get, {}, 'read_image_metadata', 16384);
          if (!response.ok || !same(JSON.parse((await responseBytes(response)).toString()))) throw new Error('Prepared image metadata failed verification');
        }
      }
      await prepareShareCopy(entry, media, shareSource(entry, media, bytes));
      await prepareLogoVariants(entry, media, originalSource(entry, bytes));
      await prepareMidVariants(entry, media, originalSource(entry, bytes));
      // Publish last: a partial or interrupted preparation never counts as ready.
      if (canComplete && !options.materializeOnly) {
        const receipt = Buffer.from(JSON.stringify({ format: 1, key: completionKey, recipe_sha256: recipeHash,
          width: media.width, height: media.height, ...(version === 'v3' && imageTypes.has(entry.mime_type) ? { pages: media.pages, animated: media.animated, source_format: media.source_format, source_width: media.source_width, source_height: media.source_height } : {}), variants: completedVariants }));
        await store(receipt, completionKey, 'application/json', '', false);
      }
    };
    const prepareEntry = async entry => {
      try { return await processEntry(entry); }
      catch (error) {
        error.mediaDiagnostic ??= `TYPEROLL_MEDIA_FAILURE ${operationLabel('prepare_media', entry.public_key)} attempts=1`;
        console.error(error.mediaDiagnostic);
        throw error;
      }
    };
    // Bounded parallel reads keep final materialization from becoming another
    // library-wide timeout. Drain the group before closing clients on failure.
    for (let offset = 0; offset < manifest.entries.length;) {
      const count = options.prepareOnly ? 1 : mediaTransferGroupSize(manifest.entries, offset);
      const results = await Promise.allSettled(manifest.entries.slice(offset, offset + count).map(entry => mediaContext.run(entry, () => prepareEntry(entry))));
      const failure = results.find(result => result.status === 'rejected');
      if (failure) {
        // Match the locator to the chosen cause, not the last concurrent failure.
        if (failure.reason.mediaDiagnostic) console.error(failure.reason.mediaDiagnostic);
        throw failure.reason;
      }
      offset += count; recoveredTransfers(count);
    }
  } finally { source?.destroy(); target?.destroy(); }
  return [...retainedFiles, ...sameHostFiles];
}

/**
 * Capability for updated supervisors: no storage access, no output bytes, only
 * references into their already verified receipt. Older engines keep using
 * prepareMediaBatch's unchanged <=100-entry cursor protocol.
 */
export function preparedMediaWindows(publication, { reusableFiles = {}, preparedEntries = {} } = {}) {
  const manifests = [...(publication.retained_media_manifests ?? []), ...(publication.media_manifest ? [publication.media_manifest] : [])];
  const entries = manifests.flatMap(manifest => manifest.entries.map(entry => ({ manifest, entry })));
  const remoteShareOnly = Boolean(shareFallbackPlan(publication)), windows = [];
  for (let cursor = 0; cursor < entries.length; cursor += 100) {
    const group = entries.slice(cursor, cursor + 100);
    const candidates = group.map(({ manifest, entry }) => preparedMediaReuse(publication, manifest, entry, reusableFiles,
      preparedEntries, manifest === publication.media_manifest && remoteShareOnly));
    windows.push({ cursor, keys: candidates.every(value => value.reusable) ? candidates.map(value => value.key) : null });
  }
  return { format: 1, publication_id: publication.publication_id, total: entries.length, windows };
}

/** Prepare a bounded slice of the frozen library; the coordinator owns the cursor. */
export async function prepareMediaBatch(publication, root, cursor = 0, { maxEntries = 100, budgetMs = 120000, clock = Date.now, cacheOnly = false, materialize = false, reusableFiles = {}, preparedEntries = {}, captureMetadata = false, access = {} } = {}) {
  const manifests = [...(publication.retained_media_manifests ?? []), ...(publication.media_manifest ? [publication.media_manifest] : [])];
  const entries = manifests.flatMap(manifest => manifest.entries.map(entry => ({ manifest, entry })));
  if (!Number.isSafeInteger(cursor) || cursor < 0 || cursor > entries.length || !Number.isSafeInteger(maxEntries) || maxEntries < 1 || !Number.isFinite(budgetMs) || budgetMs <= 0) throw new Error('Invalid media preparation cursor');
  const started = clock(), files = [], media = [], prepared = {}, diagnostics = { roles: {}, share_sources_avoided: 0 }; let next = cursor, metadataReused = 0;
  const metadataEnabled = captureMetadata || Object.keys(preparedEntries).length > 0;
  const remoteShareOnly = Boolean(shareFallbackPlan(publication));
  while (next < entries.length && next - cursor < maxEntries && (next === cursor || clock() - started < budgetMs)) {
    // Prime the shared grant once, then overlap independent files. Only a fully
    // verified contiguous group advances the cursor; drain siblings on failure.
    const size = next === cursor ? 1 : mediaTransferGroupSize(entries, next, Math.min(transferConcurrency, maxEntries - (next - cursor)));
    const group = entries.slice(next, next + size);
    const results = await Promise.allSettled(group.map(async ({ manifest, entry }) => {
      const currentRemoteShareOnly = manifest === publication.media_manifest && remoteShareOnly;
      const { key, prior, reusable } = metadataEnabled
        ? preparedMediaReuse(publication, manifest, entry, reusableFiles, preparedEntries, currentRemoteShareOnly)
        : { key: null, prior: undefined, reusable: false };
      if (materialize && reusable) {
        files.push(...prior.files.map(file => ({ path: file.path, sha256: file.sha256, size: file.size, reused: true })));
        const currentMedia = materializedPreparedMedia(manifest, entry, prior);
        if (manifest === publication.media_manifest) {
          media.push(currentMedia);
        }
        prepared[key] = { ...prior, media: [currentMedia] }; metadataReused++;
        return;
      }
      const current = { ...publication, retained_media_manifests: [], media_manifest: { ...manifest, entries: [entry] }, media: [{ ...entry }] };
      const output = await mediaContext.run(entry, () => prepareMedia(current, root, { prepareOnly: !materialize, materializeOnly: materialize, cacheOnly, access, reusableFiles, diagnostics,
        [verifiedRemoteShareFallback]: currentRemoteShareOnly }));
      if (materialize) {
        files.push(...output); if (manifest === publication.media_manifest) media.push(...current.media);
        // Older engines do not consume this index; keep their I/O unchanged.
        if (!metadataEnabled) return;
        // Metadata is captured before any customer rendering, never with local paths.
        const descriptors = await Promise.all(output.map(async file => {
          if (file.reused) return { path: file.path, sha256: file.sha256, size: file.size };
          const bytes = await fs.readFile(file.source);
          return { path: file.path, sha256: hash(bytes), size: bytes.length, ...(file.local_only ? { local_only: true } : {}) };
        }));
        prepared[key] = { media: current.media, files: descriptors };
      }
    }));
    const failure = results.find(result => result.status === 'rejected');
    if (failure) {
      // Concurrent failures may finish in a different order from the selected cause.
      if (failure.reason.mediaDiagnostic) console.error(failure.reason.mediaDiagnostic);
      throw failure.reason;
    }
    next += group.length;
  }
  if (materialize) console.log('TYPEROLL_MEDIA_IO ' + JSON.stringify({ ...diagnostics, duration_ms: Math.max(0, clock() - started), metadata_reused: metadataReused }));
  return { cursor: next, total: entries.length, ...(materialize ? { files, media, prepared_entries: prepared, metadata_reused: metadataReused } : {}) };
}
