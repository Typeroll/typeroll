// Pure shared role selection: usable by frozen media and the trusted supervisor.
export const SHARE_WIDTH = 1200;
const RASTERIZE = new Set(['image/svg+xml', 'image/avif', 'image/tiff']);
export const RASTER_SHARE = new Set(['image/jpeg', 'image/png', 'image/webp']);
export const SHARE_MAX_BYTES = 300_000;
const essence = type => String(type ?? '').split(';')[0].trim().toLowerCase();
const text = value => typeof value === 'string' ? value.trim() : '';

const sourceCache = new WeakMap();
/** Every URL a page or the site can select as its share image. */
export function shareImageSources(publication) {
  if (sourceCache.has(publication)) return sourceCache.get(publication);
  const sources = new Set();
  const add = value => { if (text(value)) sources.add(text(value)); };
  add(publication.settings?.default_og_image);
  add(publication.settings?.logo);
  const mapped = new Map();
  for (const type of publication.contentTypes ?? []) {
    const fields = Object.entries(type.schema_field_map ?? {}).filter(([, property]) => property === 'image').map(([field]) => field);
    if (fields.length) mapped.set(type.id, fields);
  }
  for (const page of publication.pages ?? []) {
    add(page.og_image);
    for (const field of mapped.get(page.content_type ?? 'page') ?? []) add(page.fields?.[field]);
  }
  sourceCache.set(publication, sources);
  return sources;
}

export function matchesShareEntry(publication, entry, raw) {
  const url = publication.reference_mapping?.media?.find(([from]) => from === raw)?.[1] ?? raw;
  if (entry.cdn_url === url || entry.public_path === url || entry.aliases?.some(alias => alias.url === url)) return true;
  try { return Boolean(publication.site_url) && new URL(entry.public_path, publication.site_url).href === url; }
  catch { return false; }
}

/** Whether the frozen publication selects this entry for a share image. */
export function isSelectedShareImage(publication, entry) {
  // The portal marks share images; the build's media stage has no pages to find them.
  if (entry.share_source === true) return true;
  for (const source of shareImageSources(publication)) if (matchesShareEntry(publication, entry, source)) return true;
  return false;
}

/** A selected image that networks cannot show as it is. */
export function isShareImageEntry(publication, entry) {
  return RASTERIZE.has(essence(entry.mime_type)) && isSelectedShareImage(publication, entry);
}

/** True when some page or the site may share this entry and it is a raster image too large to share as it is. */
export function needsShareDerivative(publication, entry, width, sizeBytes = entry.size_bytes) {
  if (!RASTER_SHARE.has(essence(entry.mime_type)) || !(Number(sizeBytes) > SHARE_MAX_BYTES || Number(width) > SHARE_WIDTH)) return false;
  return isSelectedShareImage(publication, entry);
}

export function isSiteIconEntry(publication, entry) {
  return [publication.settings?.favicon, publication.settings?.icon_192, publication.settings?.apple_touch_icon].filter(Boolean).some(url => matchesIcon(publication, entry, url));
}

export function matchesIcon(publication, entry, raw) {
  const url = publication.reference_mapping?.media?.find(([from]) => from === raw)?.[1] ?? raw;
  return (
    entry.cdn_url === url || entry.public_path === url || entry.aliases?.some(alias => alias.url === url)
    || (publication.site_url && new URL(entry.public_path, publication.site_url).href === url));
}
