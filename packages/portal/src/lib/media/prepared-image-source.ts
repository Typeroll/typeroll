import type { Media } from '@typeroll/shared';
import { efficientImageVariants } from '@typeroll/shared/image-variants';
import { validPreparedImageReceipt } from '../../../../../scripts/fixtures/static-publication/media-recipe.mjs';

/** Use a verified small private WebP for editor thumbnails, never a guessed R2
 * address or signed grant. The content route authorizes the Site on every read. */
export function preparedImageSource(item: Media, requestedWidth: number): string | null {
  const metadata = item.prepared_image;
  if (!Number.isFinite(requestedWidth) || requestedWidth <= 0 || !item.cdn_url || item.storage?.state !== 'ready' ||
      item.storage.provider !== 'organization_r2' || item.preparation?.state !== 'ready' || item.preparation.recipe !== 'v3' ||
      item.preparation.source_sha256 !== item.sha256 || !validPreparedImageReceipt(metadata, item.sha256, 'v3', item.mime_type) ||
      !metadata) return null;
  // An old still-image derivative must never override a proven animated original.
  if (metadata.animated) return item.cdn_url;
  const candidates = efficientImageVariants(metadata.variants.filter(variant => variant.format === 'webp'))
    .sort((a, b) => a.width - b.width);
  const chosen = candidates.find(variant => variant.width >= requestedWidth) ?? candidates.at(-1);
  if (!chosen) return null;
  try {
    const url = new URL(item.cdn_url, 'https://typeroll.invalid');
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return null;
    const match = /^\/api\/sites\/[^/]+\/media\/([^/]+)\/content$/.exec(url.pathname);
    if (!match || decodeURIComponent(match[1]) !== item.id) return null;
    url.searchParams.set('variant', `${chosen.slot}.${chosen.format}`);
    return item.cdn_url.startsWith('/') && !item.cdn_url.startsWith('//') ? url.pathname + url.search + url.hash : url.href;
  } catch { return null; }
}
