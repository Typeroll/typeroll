import { createHash } from 'node:crypto';
import { MEDIA_RECIPE_VERSION, SHARE_RECIPE_VERSION } from './media-recipe.mjs';
import { mediaReceiptKey } from './media-receipt.mjs';
import { shareFallbackPlan, validPreparedShareCopy } from './share-fallback.mjs';
import { isSiteIconEntry, isSelectedShareImage, isShareImageEntry, needsShareDerivative } from './media-roles.mjs';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

/** Prepared metadata belongs to the exact entry, delivery paths and local rendering role. */
export function preparedEntryKey(publication, manifest, entry, remoteShareOnly = manifest === publication.media_manifest && Boolean(shareFallbackPlan(publication))) {
  return hash(JSON.stringify({ format: 1, recipe: MEDIA_RECIPE_VERSION, share_recipe: SHARE_RECIPE_VERSION,
    receipt: mediaReceiptKey(manifest, entry), delivery: manifest.delivery, website_host: manifest.website_host, media_host: manifest.media_host, share_background: manifest.share_background,
    cdn_url: entry.cdn_url, icon: isSiteIconEntry(publication, entry), share: isSelectedShareImage(publication, entry),
    remote_share_only: remoteShareOnly }));
}

/** One decision shared by ordinary materialization and the credential-free warm prepass. */
export function preparedMediaReuse(publication, manifest, entry, reusableFiles, preparedEntries, remoteShareOnly = manifest === publication.media_manifest && Boolean(shareFallbackPlan(publication))) {
  const key = preparedEntryKey(publication, manifest, entry, remoteShareOnly), prior = preparedEntries[key];
  const reusable = prior?.media?.[0]?.id === entry.id && Array.isArray(prior.files) &&
    !isSiteIconEntry(publication, entry) && (!isShareImageEntry(publication, entry) || remoteShareOnly) &&
    (!remoteShareOnly || validPreparedShareCopy(publication, manifest, entry, prior.media[0],
      isShareImageEntry(publication, entry) || needsShareDerivative(publication, entry, prior.media[0].width))) &&
    prior.files.every(file => !file.local_only && typeof file.path === 'string' &&
      reusableFiles[file.path.slice(1)]?.sha256 === file.sha256 && reusableFiles[file.path.slice(1)]?.size === file.size);
  return { key, prior, reusable };
}

