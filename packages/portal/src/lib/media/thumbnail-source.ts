import type { Media } from '@typeroll/shared';
import { preparedImageSource } from './prepared-image-source';

/** The smallest prepared image variant that still fills a thumbnail, else the original. */
export function thumbnailSource(item: Media, width: number): string {
  const prepared = preparedImageSource(item, width);
  if (prepared) return prepared;
  if (item.preparation?.recipe === 'v3') return item.cdn_url;
  const variants = (item.variants ?? []).filter((variant) => variant.cdn_url && variant.width && variant.width >= width);
  variants.sort((a, b) => (a.width ?? 0) - (b.width ?? 0) || (a.format === 'webp' ? -1 : 1));
  return variants[0]?.cdn_url ?? item.cdn_url;
}
