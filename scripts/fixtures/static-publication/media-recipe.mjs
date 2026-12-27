/** Shared by exact-object grants, preparation, export and explicit API generation. */
export const MEDIA_RECIPE_VERSION = 'v3';
export const MEDIA_RECIPE_VERSIONS = ['v2', MEDIA_RECIPE_VERSION];
export const MEDIA_RASTER_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/avif', 'image/gif'];
export const CURRENT_RASTER_TYPES = [...MEDIA_RASTER_TYPES, 'image/apng', 'image/tiff', 'image/x-png', 'image/jpg', 'image/pjpeg'];
/** Word, Excel and PowerPoint documents: browsers cannot show them, so the media host serves them as downloads. */
export const DOWNLOAD_MEDIA_TYPES = Object.freeze(['application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'application/vnd.openxmlformats-officedocument.presentationml.presentation']);
/** The Content-Disposition a public media object is stored with, or undefined for one a browser shows itself. */
export const mediaContentDisposition = contentType => DOWNLOAD_MEDIA_TYPES.includes(contentType) ? 'attachment' : undefined;
/** An absent version is a frozen legacy publication, never an implicit upgrade. */
export function mediaRecipe(manifest) {
  const version = manifest?.media_recipe ?? 'v2';
  if (!MEDIA_RECIPE_VERSIONS.includes(version)) throw new Error('Unsupported media recipe');
  return version;
}
export const MEDIA_VARIANT_WIDTHS = [320, 640, 1024, 1920];
// Original dimensions may be unknown until the customer runner reads the image.
// A fixed original slot grants one exact object without granting arbitrary keys.
export const MEDIA_VARIANT_SLOTS = [...MEDIA_VARIANT_WIDTHS.map(width => `w${width}`), 'original'];
export function mediaVariantCandidates(sourceWidth) {
  if (!Number.isSafeInteger(sourceWidth) || sourceWidth < 1) throw new Error('Invalid source image width');
  return [...MEDIA_VARIANT_WIDTHS.filter(width => width < sourceWidth).map(width => ({ width, slot: `w${width}` })),
    { width: sourceWidth, slot: 'original' }];
}
export function mediaVariantSuffix(slot, sourceHash, format, version = MEDIA_RECIPE_VERSION) {
  if (!MEDIA_RECIPE_VERSIONS.includes(version) || !MEDIA_VARIANT_SLOTS.includes(slot) || !/^[a-f0-9]{64}$/.test(sourceHash) || !['webp', 'avif'].includes(format)) throw new Error('Invalid media variant');
  return `.${version}.${slot}.${sourceHash.slice(0, 16)}.${format}`;
}

export function legacyPreparedSource(media) {
  return /^[a-f0-9]{64}$/.test(media?.sha256 ?? '') && media.preparation?.state === 'ready' && media.preparation.recipe === 'v2' && media.preparation.source_sha256 === media.sha256
    ? { source_sha256: media.sha256 } : null;
}

/** Freeze registered original bases and their same-source generated aliases, not guessed URLs. */
export function registeredVariantAliases(media) {
  const registered = new Set([media.cdn_url, media.published_url, ...media.source_aliases ?? [], ...(media.variants ?? []).map(variant => variant.cdn_url)].filter(value => typeof value === 'string'));
  const result = new Set();
  for (const address of registered) {
    const match = /^(https?:\/\/[^\s]+)\.(v2|v3)\.(?:w320|w640|w1024|w1920|original)\.([a-f0-9]{16})\.(?:webp|avif)$/.exec(address);
    if (match && match[3] === media.sha256?.slice(0, 16) && registered.has(match[1])) { result.add(match[1]); result.add(address); }
  }
  return result.size <= 2000 ? [...result].sort() : [];
}

/** Complete matrices are proved with actual source dimensions after preparation. */
export function generatedVariantSourcesFor(aliases, sourceHash, sourceWidth, displayWidth) {
  if (!Array.isArray(aliases) || aliases.length > 2000 || !/^[a-f0-9]{64}$/.test(sourceHash ?? '')) return [];
  const registered = new Set(aliases.filter(value => typeof value === 'string')), bases = new Map();
  for (const address of registered) {
    const match = /^(https?:\/\/[^\s]+)\.(v2|v3)\.(?:w320|w640|w1024|w1920|original)\.([a-f0-9]{16})\.(?:webp|avif)$/.exec(address);
    if (!match || match[3] !== sourceHash.slice(0, 16) || !registered.has(match[1])) continue;
    const versions = bases.get(match[1]) ?? new Set(); versions.add(match[2]); bases.set(match[1], versions);
  }
  const result = [];
  for (const [base, versions] of bases) for (const recipe of versions) {
    const width = recipe === 'v2' ? sourceWidth : displayWidth;
    if (!Number.isSafeInteger(width) || width < 1) continue;
    for (const format of ['webp', 'avif']) {
      const variants = mediaVariantCandidates(width).map(({ width, slot }) => ({ width, slot, url: base + mediaVariantSuffix(slot, sourceHash, format, recipe) }));
      if (variants.every(variant => registered.has(variant.url))) result.push({ source_sha256: sourceHash, recipe, width, format, variants });
    }
  }
  return result;
}

/** Private preparation metadata is never a public image or a website output. */
export function preparedImageReceiptKey(sitePrefix, sourceHash, version = MEDIA_RECIPE_VERSION, mimeType) {
  if (!MEDIA_RECIPE_VERSIONS.includes(version) || !CURRENT_RASTER_TYPES.includes(mimeType) || !/^[a-f0-9]{64}$/.test(sourceHash)) throw new Error('Invalid prepared image identity');
  return `private/${sitePrefix}/prepared/${version}/${sourceHash}/metadata.${mimeType.slice('image/'.length)}.json`;
}

/** Multi-page TIFF/HEIF collections are not necessarily temporal animations. */
export function rasterFrameCount(metadata, mimeType, bytes) {
  if (metadata?.format ? metadata.format !== 'png' : !['image/png', 'image/apng'].includes(mimeType)) return metadata?.pages ?? 1;
  if (!(bytes instanceof Uint8Array) || bytes.length < 20 || ![137, 80, 78, 71, 13, 10, 26, 10].every((value, index) => bytes[index] === value)) throw new Error('PNG animation could not be verified');
  // libvips may decode APNG as one frame. Inspect real bounded PNG chunks,
  // never a byte substring in image payload or metadata.
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let frames = 1, chunks = 0, imageData = false, control = false;
  const known = () => { if (control && frames > 1) return frames; if ((metadata?.pages ?? 1) > 1) return metadata.pages; throw new Error('PNG animation could not be verified'); };
  for (let cursor = 8; cursor + 12 <= bytes.length && ++chunks <= 100_000;) {
    const length = view.getUint32(cursor), end = cursor + length + 12;
    if (end > bytes.length) return known();
    const type = String.fromCharCode(...bytes.subarray(cursor + 4, cursor + 8));
    if (type === 'acTL') {
      if (imageData || length !== 8 || control) return known();
      let crc = 0xffffffff;
      for (let index = cursor + 4; index < end - 4; index++) {
        crc ^= bytes[index];
        for (let bit = 0; bit < 8; bit++) crc = crc >>> 1 ^ (crc & 1 ? 0xedb88320 : 0);
      }
      if ((crc ^ 0xffffffff) >>> 0 !== view.getUint32(end - 4)) return known();
      frames = view.getUint32(cursor + 8);
      if (frames < 1 || frames > 100_000) throw new Error('PNG animation could not be verified');
      control = true;
    }
    if (type === 'IDAT') imageData = true;
    if (type === 'IEND') return length === 0 ? Math.max(frames, metadata?.pages ?? 1) : known();
    cursor = end;
  }
  return known();
}
export function animatedRaster(metadata, mimeType) {
  if (!Number.isSafeInteger(metadata?.pages) || metadata.pages < 2) return false;
  const format = metadata.format ?? ({ 'image/gif': 'gif', 'image/png': 'png', 'image/apng': 'png', 'image/webp': 'webp', 'image/avif': 'heif' })[mimeType];
  return ['gif', 'png', 'webp'].includes(format) || format === 'heif' && Array.isArray(metadata.delay) && metadata.delay.length > 1;
}

/** v3 physically orients the full source; it does not resize its original slot. */
export function validRasterDimensions(width, height, sourceWidth, sourceHeight) {
  return [width, height, sourceWidth, sourceHeight].every(value => Number.isSafeInteger(value) && value > 0 && value <= 100_000) &&
    (width === sourceWidth && height === sourceHeight || width === sourceHeight && height === sourceWidth);
}

/** Validate a complete, bounded source-bound v3 preparation receipt before hydration. */
export function validPreparedImageReceipt(value, sourceHash, version = MEDIA_RECIPE_VERSION, mimeType = value?.mime_type) {
  if (!value || value.format !== 1 || value.recipe !== version || version !== 'v3' || value.source_sha256 !== sourceHash ||
      !validRasterDimensions(value.width, value.height, value.source_width, value.source_height) ||
      !CURRENT_RASTER_TYPES.includes(value.mime_type) || value.mime_type !== mimeType ||
      !['jpeg', 'png', 'webp', 'gif', 'heif', 'tiff'].includes(value.source_format) ||
      typeof value.animated !== 'boolean' || value.animated && (value.pages < 2 || !['gif', 'png', 'webp', 'heif'].includes(value.source_format)) ||
      !value.animated && value.pages > 1 && ['gif', 'png', 'webp'].includes(value.source_format) ||
      !/^[a-f0-9]{64}$/.test(sourceHash) || !/^[a-f0-9]{64}$/.test(value.recipe_sha256 ?? '') ||
      ![value.width, value.height, value.source_width, value.source_height, value.pages].every(n => Number.isSafeInteger(n) && n > 0) ||
      value.width > 100_000 || value.height > 100_000 || value.pages > 100_000 || !Array.isArray(value.variants)) return false;
  const expected = value.animated ? [] : mediaVariantCandidates(value.width).flatMap(({ width, slot }) => ['webp', 'avif'].map(format => ({ width, slot, format })));
  return expected.length === value.variants.length && expected.every((variant, index) => {
    const actual = value.variants[index];
    return actual && actual.width === variant.width && actual.slot === variant.slot && actual.format === variant.format &&
      /^[a-f0-9]{64}$/.test(actual.sha256 ?? '') && Number.isSafeInteger(actual.size_bytes) && actual.size_bytes > 0 && actual.size_bytes <= 25 * 1024 * 1024;
  });
}

// Share copies (og:image) of images served from a separate media host live
// next to their source in the site's R2 namespace. Their key is derived from
// the source bytes and the recipe, never from the output, so Typeroll can
// grant the exact object before the build and an unchanged copy is reused.
export const SHARE_RECIPE_VERSION = 's1';
const SHARE_CARD_TYPES = new Set(['image/svg+xml', 'image/avif', 'image/tiff']);
const SHARE_PHOTO_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
/** `card` letterboxes a format networks cannot show into a PNG; `photo` scales a large raster down to a JPEG. */
export function shareCopyKind(mimeType) {
  const type = String(mimeType ?? '').split(';')[0].trim().toLowerCase();
  return SHARE_CARD_TYPES.has(type) ? 'card' : SHARE_PHOTO_TYPES.has(type) ? 'photo' : null;
}
/** The site background a card is letterboxed on, as #rrggbb. */
export function shareBackground(value) {
  const color = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (/^#[0-9a-f]{6}$/.test(color)) return color;
  if (/^#[0-9a-f]{3}$/.test(color)) return '#' + [...color.slice(1)].map(digit => digit + digit).join('');
  return '#ffffff';
}
export function shareCopySuffix(kind, sourceHash, background = '#ffffff') {
  if (!['card', 'photo'].includes(kind) || !/^[a-f0-9]{64}$/.test(sourceHash) || !/^#[0-9a-f]{6}$/.test(background)) throw new Error('Invalid share copy');
  return kind === 'card' ? `.share-${SHARE_RECIPE_VERSION}.card.${sourceHash.slice(0, 16)}.${background.slice(1)}.png` : `.share-${SHARE_RECIPE_VERSION}.photo.${sourceHash.slice(0, 16)}.jpg`;
}
/** Whether a manifest serves its images from a host other than the website. */
export function separateMediaHost(manifest) {
  return Boolean(manifest) && manifest.delivery !== 'static' && manifest.media_host !== manifest.website_host;
}
/** The share copy an entry may have on its media host, or null. */
export function shareCopyTarget(manifest, entry) {
  const kind = entry.share_source === true && separateMediaHost(manifest) ? shareCopyKind(entry.mime_type) : null;
  if (!kind || !/^[a-f0-9]{64}$/.test(entry.sha256 ?? '')) return null;
  const suffix = shareCopySuffix(kind, entry.sha256, shareBackground(manifest.share_background));
  return { kind, suffix, key: entry.public_key + suffix, url: entry.cdn_url + suffix, receipt_key: entry.public_key + suffix + '.receipt.json',
    receipt_url: entry.cdn_url + suffix + '.receipt.json', mime_type: kind === 'card' ? 'image/png' : 'image/jpeg' };
}

// Logo variants: copies of the site logo 80, 160 and 240 px wide, so a logo
// shown 40 to 60 px tall (render version 37) does not download a 320 px or
// larger variant. They are a role of their own beside the ordinary variants,
// whose MEDIA_RECIPE_VERSION and widths are unchanged: no other image is
// prepared again. Keys derive from the source bytes and this recipe only, so
// Typeroll grants the exact objects before the build and an unchanged logo is
// never encoded again. One receipt names every copy of a source.
export const LOGO_RECIPE_VERSION = 'l1';
export const LOGO_VARIANT_WIDTHS = [80, 160, 240];
export const LOGO_VARIANT_QUALITY = { webp: 80, avif: 60 };
export function logoVariantSuffix(width, sourceHash, format) {
  if (!LOGO_VARIANT_WIDTHS.includes(width) || !/^[a-f0-9]{64}$/.test(sourceHash) || !['webp', 'avif'].includes(format)) throw new Error('Invalid logo variant');
  return `.logo-${LOGO_RECIPE_VERSION}.w${width}.${sourceHash.slice(0, 16)}.${format}`;
}
/** The logo widths a prepared image of this width gets: only smaller ones, never upscaled. */
export function logoVariantWidths(width) {
  return Number.isSafeInteger(width) && width > 0 ? LOGO_VARIANT_WIDTHS.filter(candidate => candidate < width) : [];
}
/**
 * Every logo variant object an entry may have, and their receipt, or null.
 * Only entries the portal marked as the site logo (`logo_source`) with a
 * raster type the v3 recipe prepares have them.
 */
export function logoVariantTarget(manifest, entry) {
  if (entry?.logo_source !== true || manifest?.media_recipe !== 'v3' || !CURRENT_RASTER_TYPES.includes(entry.mime_type) ||
      !/^[a-f0-9]{64}$/.test(entry.sha256 ?? '') || typeof entry.public_key !== 'string' || typeof entry.cdn_url !== 'string') return null;
  const receiptSuffix = `.logo-${LOGO_RECIPE_VERSION}.${entry.sha256.slice(0, 16)}.receipt.json`;
  return { receipt_suffix: receiptSuffix, receipt_key: entry.public_key + receiptSuffix,
    variants: LOGO_VARIANT_WIDTHS.flatMap(width => ['webp', 'avif'].map(format => {
      const suffix = logoVariantSuffix(width, entry.sha256, format);
      return { width, format, suffix, key: entry.public_key + suffix, url: entry.cdn_url + suffix, mime_type: `image/${format}` };
    })) };
}
/** The variants a prepared image of `width` gets, in receipt order (width, then WebP and AVIF). */
export function expectedLogoVariants(target, width) {
  const widths = logoVariantWidths(width);
  return target ? target.variants.filter(variant => widths.includes(variant.width)) : [];
}
/** A complete, source-bound logo receipt for a prepared image of `width`. */
export function validLogoVariantReceipt(value, sourceHash, width) {
  const expected = logoVariantWidths(width).flatMap(candidate => ['webp', 'avif'].map(format => ({ width: candidate, format })));
  return Boolean(value) && value.format === 1 && value.recipe === LOGO_RECIPE_VERSION && value.source_sha256 === sourceHash && value.width === width &&
    expected.length > 0 && Array.isArray(value.variants) && value.variants.length === expected.length && expected.every((variant, index) => {
      const actual = value.variants[index];
      return actual && actual.width === variant.width && actual.format === variant.format && /^[a-f0-9]{64}$/.test(actual.sha256 ?? '') &&
        Number.isSafeInteger(actual.size_bytes) && actual.size_bytes > 0 && actual.size_bytes <= 25 * 1024 * 1024;
    });
}
/**
 * Whether prepared metadata carries the exact logo variants this entry needs.
 * An animated or narrow logo needs none.
 */
export function validPreparedLogoVariants(manifest, entry, media) {
  const expected = media?.animated === true ? [] : expectedLogoVariants(logoVariantTarget(manifest, entry), media?.width);
  if (!expected.length) return media?.logo_variants === undefined;
  const actual = media.logo_variants;
  return Array.isArray(actual) && actual.length === expected.length && expected.every((variant, index) => {
    const value = actual[index];
    return value && value.width === variant.width && value.format === variant.format && value.cdn_url === variant.url &&
      /^[a-f0-9]{64}$/.test(value.sha256 ?? '') && Number.isSafeInteger(value.size_bytes) && value.size_bytes > 0;
  });
}

// Mid variants: one more copy, 768 px wide, of an image at least 1024 px wide,
// so a slot that needs between 640 and 768 device pixels (a 400 px phone at a
// density below 2, a 640 to 768 px wide slot) does not download the 1024 px
// variant. They are a role of their own beside the ordinary variants, exactly
// as the logo variants are: MEDIA_RECIPE_VERSION, MEDIA_VARIANT_WIDTHS, the v3
// receipts and the v3 addresses are unchanged, so no existing variant is
// encoded again and no published address changes. Keys derive from the source
// bytes and this recipe only, so Typeroll grants the exact objects before the
// build and an unchanged image gets its mid variant once. One receipt names
// both formats of a source.
//
// The rule: an image gets the copy when its prepared width (after rotation)
// is 1024 px or more and it is not animated. Its ordinary list then goes
// 640w, 1024w (the w1024 variant, or the original at exactly 1024), and the
// copy sits between the two. A narrower image already has its own width as
// the next candidate after 640w, closer to 640 than 1024 is, so a 768 px copy
// would be the same picture again (768 to 800 px) or save too little to be
// worth a file.
export const MID_RECIPE_VERSION = 'm1';
export const MID_VARIANT_WIDTH = 768;
export const MID_VARIANT_MIN_WIDTH = 1024;
export const MID_VARIANT_QUALITY = { webp: 80, avif: 60 };
export function midVariantSuffix(sourceHash, format) {
  if (!/^[a-f0-9]{64}$/.test(sourceHash) || !['webp', 'avif'].includes(format)) throw new Error('Invalid mid variant');
  return `.mid-${MID_RECIPE_VERSION}.w${MID_VARIANT_WIDTH}.${sourceHash.slice(0, 16)}.${format}`;
}
/** The mid widths a prepared image of this width gets: 768 from 1024 px, else none. */
export function midVariantWidths(width) {
  return Number.isSafeInteger(width) && width >= MID_VARIANT_MIN_WIDTH ? [MID_VARIANT_WIDTH] : [];
}
/**
 * Every mid variant object an entry may have, and their receipt, or null.
 * Only entries the portal marked (`mid_source`) with a raster type the v3
 * recipe prepares have them; whether the image is wide enough is known only
 * once the build has read it.
 */
export function midVariantTarget(manifest, entry) {
  if (entry?.mid_source !== true || manifest?.media_recipe !== 'v3' || !CURRENT_RASTER_TYPES.includes(entry.mime_type) ||
      !/^[a-f0-9]{64}$/.test(entry.sha256 ?? '') || typeof entry.public_key !== 'string' || typeof entry.cdn_url !== 'string') return null;
  const receiptSuffix = `.mid-${MID_RECIPE_VERSION}.${entry.sha256.slice(0, 16)}.receipt.json`;
  return { receipt_suffix: receiptSuffix, receipt_key: entry.public_key + receiptSuffix,
    variants: ['webp', 'avif'].map(format => {
      const suffix = midVariantSuffix(entry.sha256, format);
      return { width: MID_VARIANT_WIDTH, format, suffix, key: entry.public_key + suffix, url: entry.cdn_url + suffix, mime_type: `image/${format}` };
    }) };
}
/** The variants a prepared image of `width` gets, in receipt order (WebP, then AVIF). */
export function expectedMidVariants(target, width) {
  const widths = midVariantWidths(width);
  return target ? target.variants.filter(variant => widths.includes(variant.width)) : [];
}
/** A complete, source-bound mid receipt for a prepared image of `width`. */
export function validMidVariantReceipt(value, sourceHash, width) {
  const expected = midVariantWidths(width).flatMap(candidate => ['webp', 'avif'].map(format => ({ width: candidate, format })));
  return Boolean(value) && value.format === 1 && value.recipe === MID_RECIPE_VERSION && value.source_sha256 === sourceHash && value.width === width &&
    expected.length > 0 && Array.isArray(value.variants) && value.variants.length === expected.length && expected.every((variant, index) => {
      const actual = value.variants[index];
      return actual && actual.width === variant.width && actual.format === variant.format && /^[a-f0-9]{64}$/.test(actual.sha256 ?? '') &&
        Number.isSafeInteger(actual.size_bytes) && actual.size_bytes > 0 && actual.size_bytes <= 25 * 1024 * 1024;
    });
}
/**
 * Whether prepared metadata carries the exact mid variants this entry needs.
 * An animated image, or one narrower than 1024 px, needs none.
 */
export function validPreparedMidVariants(manifest, entry, media) {
  const expected = media?.animated === true ? [] : expectedMidVariants(midVariantTarget(manifest, entry), media?.width);
  if (!expected.length) return media?.mid_variants === undefined;
  const actual = media.mid_variants;
  return Array.isArray(actual) && actual.length === expected.length && expected.every((variant, index) => {
    const value = actual[index];
    return value && value.width === variant.width && value.format === variant.format && value.cdn_url === variant.url &&
      /^[a-f0-9]{64}$/.test(value.sha256 ?? '') && Number.isSafeInteger(value.size_bytes) && value.size_bytes > 0;
  });
}
