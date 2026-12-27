import { createHash } from 'node:crypto';
import { mediaRecipe, generatedVariantSourcesFor, SHARE_RECIPE_VERSION, LOGO_RECIPE_VERSION, logoVariantTarget, validPreparedLogoVariants, MID_RECIPE_VERSION, midVariantTarget, validPreparedMidVariants } from './media-recipe.mjs';
import { mediaReceiptKey } from './media-receipt.mjs';
import { shareFallbackPlan, validPreparedShareCopy } from './share-fallback.mjs';
import { isSiteIconEntry, isSelectedShareImage, isShareImageEntry, needsShareDerivative } from './media-roles.mjs';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

/** Ordinary and supervisor warm paths refresh current registration without I/O. */
export function materializedPreparedMedia(manifest, entry, prior) {
  const cached = prior.media[0];
  const generated = Object.fromEntries(['width', 'height', 'source_width', 'source_height', 'variants', 'animated', 'share_copy', 'logo_variants', 'mid_variants']
    .filter(name => Object.hasOwn(cached, name)).map(name => [name, cached[name]]));
  generated.generated_variant_sources = generatedVariantSourcesFor(entry.registered_variant_aliases, entry.sha256,
    mediaRecipe(manifest) === 'v2' ? cached.width : cached.source_width, cached.width);
  return { ...entry, ...generated };
}

/** Prepared metadata belongs to the exact entry, delivery paths and local rendering role. */
export function preparedEntryKey(publication, manifest, entry, remoteShareOnly = manifest === publication.media_manifest && Boolean(shareFallbackPlan(publication))) {
  return hash(JSON.stringify({ format: 1, recipe: mediaRecipe(manifest), share_recipe: SHARE_RECIPE_VERSION,
    receipt: mediaReceiptKey(manifest, entry), delivery: manifest.delivery, website_host: manifest.website_host, media_host: manifest.media_host, share_background: manifest.share_background,
    cdn_url: entry.cdn_url, icon: isSiteIconEntry(publication, entry), share: isSelectedShareImage(publication, entry),
    remote_share_only: remoteShareOnly,
    // Only a site logo names its logo recipe: every other entry keeps its key, and its reuse.
    ...(logoVariantTarget(manifest, entry) ? { logo_recipe: LOGO_RECIPE_VERSION } : {}),
    // An image that may get a mid variant names that recipe: its first publication with it prepares the copy, once.
    ...(midVariantTarget(manifest, entry) ? { mid_recipe: MID_RECIPE_VERSION } : {}) }));
}

/** One decision shared by ordinary materialization and the credential-free warm prepass. */
export function preparedMediaReuse(publication, manifest, entry, reusableFiles, preparedEntries, remoteShareOnly = manifest === publication.media_manifest && Boolean(shareFallbackPlan(publication))) {
  const key = preparedEntryKey(publication, manifest, entry, remoteShareOnly), prior = preparedEntries[key];
  const reusable = prior?.media?.[0]?.id === entry.id && Array.isArray(prior.files) &&
    !isSiteIconEntry(publication, entry) && (!isShareImageEntry(publication, entry) || remoteShareOnly) &&
    (!remoteShareOnly || validPreparedShareCopy(publication, manifest, entry, prior.media[0],
      isShareImageEntry(publication, entry) || needsShareDerivative(publication, entry, prior.media[0].width))) &&
    validPreparedLogoVariants(manifest, entry, prior.media[0]) &&
    validPreparedMidVariants(manifest, entry, prior.media[0]) &&
    prior.files.every(file => !file.local_only && typeof file.path === 'string' &&
      reusableFiles[file.path.slice(1)]?.sha256 === file.sha256 && reusableFiles[file.path.slice(1)]?.size === file.size);
  return { key, prior, reusable };
}
