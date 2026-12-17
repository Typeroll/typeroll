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

const mappingCache = new WeakMap();
/**
 * The URL a reference mapping gives `raw`, or `raw`: the first pair naming it
 * wins, as a search of the pairs in order would find. The lookup is built once
 * per mapping (and again if pairs are added): searching tens of thousands of
 * pairs for every entry and source made a large Site's media stage quadratic.
 */
export function mappedMediaUrl(publication, raw) {
  const pairs = publication.reference_mapping?.media;
  if (!Array.isArray(pairs)) return pairs?.find(([from]) => from === raw)?.[1] ?? raw;
  let cached = mappingCache.get(pairs);
  if (!cached || cached.length !== pairs.length) {
    const targets = new Map();
    for (const [from, to] of pairs) if (!targets.has(from)) targets.set(from, to);
    cached = { length: pairs.length, targets };
    mappingCache.set(pairs, cached);
  }
  return cached.targets.get(raw) ?? raw;
}

export function matchesShareEntry(publication, entry, raw) {
  const url = mappedMediaUrl(publication, raw);
  if (entry.cdn_url === url || entry.public_path === url || entry.aliases?.some(alias => alias.url === url)) return true;
  try { return Boolean(publication.site_url) && new URL(entry.public_path, publication.site_url).href === url; }
  catch { return false; }
}

const resolvedSourceCache = new WeakMap();
/** The mapped URLs of shareImageSources, kept with that (cached) set. */
function resolvedShareSources(publication) {
  const sources = shareImageSources(publication), pairs = publication.reference_mapping?.media;
  let cached = resolvedSourceCache.get(sources);
  if (!cached || cached.pairs !== pairs || cached.length !== pairs?.length) {
    cached = { pairs, length: pairs?.length, urls: new Set([...sources].map(source => mappedMediaUrl(publication, source))) };
    resolvedSourceCache.set(sources, cached);
  }
  return cached.urls;
}

/**
 * Whether the frozen publication selects this entry for a share image: the
 * same answer as matching the entry against every source in turn, with the
 * entry's own URLs looked up in the set of mapped sources instead.
 */
export function isSelectedShareImage(publication, entry) {
  // The portal marks share images; the build's media stage has no pages to find them.
  if (entry.share_source === true) return true;
  const urls = resolvedShareSources(publication);
  if (!urls.size) return false;
  if (urls.has(entry.cdn_url) || urls.has(entry.public_path) || entry.aliases?.some(alias => urls.has(alias.url))) return true;
  try { return Boolean(publication.site_url) && urls.has(new URL(entry.public_path, publication.site_url).href); }
  catch { return false; }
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
  const url = mappedMediaUrl(publication, raw);
  return (
    entry.cdn_url === url || entry.public_path === url || entry.aliases?.some(alias => alias.url === url)
    || (publication.site_url && new URL(entry.public_path, publication.site_url).href === url));
}
