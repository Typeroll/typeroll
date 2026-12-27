/**
 * Shared body preparation for SEO and Core Web Vitals. Automatic loading
 * defaults can wait until full page composition via deferImageLoading;
 * explicit author loading attributes remain intact.
 *
 *   - Adds loading="lazy" + decoding="async" to every <img> except the
 *     first one (LCP candidate gets eager loading).
 *   - Injects width/height on <img> when missing AND the URL matches a
 *     known Media doc with stored dimensions. Avoids CLS.
 *   - Optionally wraps <img> in <picture> with Cloudflare Image Resizing
 *     srcset variants when the CDN is on Cloudflare. Gated by env var so
 *     non-CF deployments don't get broken URLs.
 *
 * The transform is idempotent: repeated preparation does not accumulate
 * attributes or picture wrappers, including when a page save persists it.
 */

import type { Media, MediaVariant } from '@typeroll/shared';
import { Parser } from 'htmlparser2';
import { efficientImageVariants, verifiedImageByteCost } from './image-variant-selection.js';
import { applyMediaFocalPoints, focalPointOf, type FocalPoint } from './media-focal.js';
import { resolveLogoAnimations } from './logo-animation.js';
import { AUTHOR_WIDTH_SIZES_RENDER_VERSION, BACKGROUND_VARIANTS_RENDER_VERSION, FILE_WIDTH_MARKER, LIBRARY_ALT_MARKER, SITE_LOGO_HEIGHT_ATTRIBUTE, SITE_LOGO_VARIANTS_ATTRIBUTE } from './render-version.js';

interface MediaLookupEntry {
  width?: number;
  height?: number;
  alt?: string;
  /** Media type, used for the share image's og:image:type. */
  mime_type?: string;
  /** Pre-generated AVIF/WebP/JPEG variants at responsive widths, produced
   *  by `lib/image-variants.ts` and stored on the Media doc. When present,
   *  the transform emits a `<picture>` block with `<source>` for each
   *  format so browsers pick the smallest supported variant. */
  variants?: MediaVariant[];
  sourceSha256?: string;
  sourceWidth?: number;
  sourceHeight?: number;
  generatedVariantSources?: unknown;
  registeredVariantAliases?: unknown;
  animated?: boolean;
  /** Prepared logo variants (80, 160 and 240 px) of the site logo; a site logo image lists them from render version 37. */
  logoVariants?: MediaVariant[];
  /** The prepared mid variant (768 px) of an image at least 1024 px wide; its srcset lists it between 640w and 1024w. Absent without one, so the entry and its render dependency are unchanged. */
  midVariants?: MediaVariant[];
  /** The picture's own focal point (media-focal.ts). Absent without one, so the entry and its render dependency are unchanged. */
  focal?: FocalPoint;
  /** The picture is always shown as its original file (Media.use_original): no variants anywhere. Absent otherwise. */
  originalOnly?: boolean;
  /** The sanitized SVG of a Site logo's hover animation (logo-animation.ts). Absent for every other file. */
  animationSvg?: string;
}

/** On an `<img>` in HTML: show the original file, without a <picture> or smaller variants. Removed from the page. */
export const USE_ORIGINAL_ATTRIBUTE = 'data-use-original';

interface MediaLookup {
  /** cdn_url → media metadata for known media docs on this site. */
  byUrl: Map<string, MediaLookupEntry>;
  byVariantUrl?: Map<string, Array<{ url: string; media: MediaLookupEntry }>>;
}

/** A complete current list already has the same verified cost-pruning path.
 * Recording its alias after publication must not change its output or receipt.
 * Legacy/moved lists, animation, ambiguous owners and incomplete proof keep
 * their explicit provenance: adopting those can change the rendered source. */
function redundantCurrentVariantProof(proof: unknown, url: string, media: MediaLookupEntry, unique: (url: string) => boolean): boolean {
  if (!proof || typeof proof !== 'object' || media.animated || !/^[a-f0-9]{64}$/.test(media.sourceSha256 ?? '') ||
      !Number.isSafeInteger(media.width) || media.width! < 1) return false;
  const p = proof as { recipe?: unknown; source_sha256?: unknown; format?: unknown; width?: unknown; variants?: Array<{ slot?: unknown; width?: unknown; url?: unknown }> };
  if (p.recipe !== 'v3' || p.source_sha256 !== media.sourceSha256 || p.width !== media.width ||
      !['avif', 'webp'].includes(p.format as string) || !Array.isArray(p.variants)) return false;
  const widths = [...[320, 640, 1024, 1920].filter(width => width < media.width!), media.width!];
  const current = media.variants?.filter(variant => variant?.format === p.format) ?? [];
  return p.variants.length === widths.length && current.length === widths.length && widths.every((width, index) => {
    const slot = index === widths.length - 1 ? 'original' : `w${width}`;
    const address = `${url}.v3.${slot}.${media.sourceSha256!.slice(0, 16)}.${p.format}`;
    const registered = p.variants![index];
    const matches = current.filter(variant => variant.width === width && variant.cdn_url === address);
    return registered?.slot === slot && registered.width === width && registered.url === address && validVariantLocation(address) &&
      unique(address) && matches.length === 1 && verifiedImageByteCost(matches[0]) !== null;
  });
}

export function buildMediaLookup(media: Media[]): MediaLookup {
  const byUrl = new Map<string, MediaLookupEntry>();
  // Variants that pages no longer show still tell which <picture> in saved HTML is Typeroll's own.
  const unused = new Map<string, MediaVariant[]>();
  for (const m of media) {
    if (!m.cdn_url) continue;
    if (m.use_original === true && m.variants?.length) unused.set(m.cdn_url, m.variants);
    byUrl.set(m.cdn_url, {
      width: m.width,
      height: m.height,
      alt: m.alt_text,
      mime_type: m.mime_type,
      variants: m.use_original === true ? undefined : m.variants,
      sourceSha256: m.sha256,
      sourceWidth: 'source_width' in m && typeof m.source_width === 'number' ? m.source_width : undefined,
      sourceHeight: 'source_height' in m && typeof m.source_height === 'number' ? m.source_height : undefined,
      generatedVariantSources: 'generated_variant_sources' in m ? m.generated_variant_sources : undefined,
      registeredVariantAliases: 'registered_variant_aliases' in m ? m.registered_variant_aliases : undefined,
      animated: 'animated' in m && m.animated === true,
      // Only a site logo has them; every other entry, and its render dependency, is unchanged.
      ...(m.use_original !== true && Array.isArray(m.logo_variants) && m.logo_variants.length ? { logoVariants: m.logo_variants } : {}),
      ...(m.use_original !== true && Array.isArray(m.mid_variants) && m.mid_variants.length ? { midVariants: m.mid_variants } : {}),
      ...(focalPointOf(m.focal_point) ? { focal: focalPointOf(m.focal_point)! } : {}),
      ...(m.use_original === true ? { originalOnly: true } : {}),
      ...(typeof m.logo_animation_svg === 'string' ? { animationSvg: m.logo_animation_svg } : {}),
    });
  }
  const variantOwners = new Map<string, number>();
  for (const media of byUrl.values()) for (const variant of media.variants ?? []) {
    if (variant && validVariantLocation(variant.cdn_url)) variantOwners.set(variant.cdn_url, (variantOwners.get(variant.cdn_url) ?? 0) + 1);
  }
  const byVariantUrl = new Map<string, Array<{ url: string; media: MediaLookupEntry }>>();
  for (const [url, media] of byUrl) {
    // The transform refuses an oversized proof set in full, rather than
    // adopting its first entries. Its dependency projection must do the same.
    const proofs = Array.isArray(media.generatedVariantSources) && media.generatedVariantSources.length <= 100 ? media.generatedVariantSources : [];
    const aliases = Array.isArray(media.registeredVariantAliases) ? media.registeredVariantAliases.slice(0, 2000) : [];
    const candidates = new Set([...(media.variants ?? unused.get(url) ?? []).map(variant => variant?.cdn_url), ...aliases,
      ...proofs.flatMap(proof => Array.isArray(proof?.variants) ? proof.variants.slice(0, 10).map((variant: { url?: unknown }) => variant?.url) : [])]);
    for (const candidate of candidates) {
      if (typeof candidate !== 'string') continue;
      const { registeredVariantAliases: _aliases, generatedVariantSources: _proofs, ...metadata } = media;
      const value = { url, media: { ...metadata, generatedVariantSources: proofs.filter(proof => Array.isArray(proof?.variants) &&
        proof.variants.some((variant: { url?: unknown }) => variant?.url === candidate) &&
        !redundantCurrentVariantProof(proof, url, media, address => variantOwners.get(address) === 1)) } };
      const owners = byVariantUrl.get(candidate) ?? []; owners.push(value); byVariantUrl.set(candidate, owners);
    }
  }
  for (const owners of byVariantUrl.values()) owners.sort((a, b) => a.url.localeCompare(b.url));
  return { byUrl, byVariantUrl };
}

const CF_RESIZE_WIDTHS = [400, 800, 1200, 1600];

/**
 * Last-resort `sizes` value baked into generated `<picture><source>` when the
 * author hasn't set `sizes` on the `<img>` and no per-page/per-site default is
 * configured. Deliberately generic: full viewport on phones, 800px on larger
 * screens. For container-constrained images this over-fetches (a 360px-wide
 * hero pulls the 640w variant) — that's exactly what `defaultSizes` (per-page /
 * per-site) and a per-image `sizes` attribute exist to correct.
 */
export const DEFAULT_IMAGE_SIZES = '(max-width: 768px) 100vw, 800px';
/** The first image on a page without a layout estimate: never undersized on retina screens. */
export const LEADING_IMAGE_SIZES = '100vw';

export interface TransformOptions {
  /** Cloudflare-hosted CDN origin (e.g. "https://cdn.example.com"). When set,
   *  <img src> on this origin get wrapped in <picture> with /cdn-cgi/image/
   *  srcset variants. Optional. */
  cfImageOrigin?: string;
  /**
   * Default `sizes` for generated `<picture><source>` elements, used when the
   * source `<img>` has no `sizes` of its own. Callers resolve this from the
   * page's `image_sizes_default` falling back to the site setting. The
   * precedence the transform applies is:
   *   per-image `sizes` attr  >  this `defaultSizes`  >  DEFAULT_IMAGE_SIZES.
   * Lets container-constrained images (e.g. a 360px hero) advertise their real
   * rendered width so the browser picks the 320w variant instead of 640w.
   */
  defaultSizes?: string;
  /**
   * False for markup outside the page body (header, footer): its images keep
   * their variants and dimensions but never take the page's leading,
   * high-priority slot from the body's first image.
   */
  leadingImage?: boolean;
  /**
   * Which part of the page chrome this markup is. A site logo image
   * (render version 36) loads first with high priority in the header and
   * lazily in the footer.
   */
  chrome?: 'header' | 'footer';
  /** Saved body fragments may later follow a template hero. Keep responsive
   * metadata, but assign automatic loading/priority only to the composed page. */
  deferImageLoading?: boolean;
  /** The site's render version. From BACKGROUND_VARIANTS_RENDER_VERSION,
   * inline `--bg-image` backgrounds use their AVIF/WebP variants. */
  renderVersion?: number;
  /**
   * The render version for `sizes` from an `<img>`'s own width
   * (AUTHOR_WIDTH_SIZES_RENDER_VERSION), where `renderVersion` is not given
   * because backgrounds keep their original (header, footer, live lists).
   * Defaults to `renderVersion`.
   */
  sizesRenderVersion?: number;
  /**
   * The markup is a page's saved HTML. Saving wrote the file's own width on
   * images without one, so that width is not taken for the author's.
   */
  savedHtml?: boolean;
}

/**
 * Transform a page body in place. Returns the modified HTML; never throws.
 * Designed to be cheap (~ms for realistic pages).
 */
/**
 * A core/image with a mobile image renders `<picture data-tr-art-direction>`
 * with one media-queried `<source>`. Give both images their AVIF and WebP
 * variants: the mobile ones under the same media query, the desktop ones
 * after them, each with its own `sizes`, and keep the originals as fallbacks.
 */
function expandArtDirection(html: string, lookup: MediaLookup, opts: TransformOptions): string {
  if (!html.includes('data-tr-art-direction')) return html;
  // The body may have passed an HTML parser first, which writes `<source></source>`
  // and escapes `<` in attribute values; accept both forms.
  return html.replace(/<picture data-tr-art-direction>\s*<source\b([^>]*?)\s*\/?>(?:\s*<\/source>)?\s*(<img\b[^>]*\/?>)\s*<\/picture>/gi, (match, sourceRaw: string, img: string) => {
    const source = parseAttrs(sourceRaw);
    const image = parseAttrs(img.replace(/^<img\b/i, '').replace(/\/?>$/, ''));
    const rawMedia = /\bmedia="([^"]*)"/.exec(sourceRaw)?.[1];
    const mobile = source.srcset ? lookup.byUrl.get(decodeEntities(source.srcset)) : undefined;
    const desktop = image.src ? lookup.byUrl.get(decodeEntities(image.src)) : undefined;
    const sources: string[] = [];
    for (const fmt of ['avif', 'webp'] as const) {
      const srcset = mobile?.variants?.length ? buildVariantSrcset(withMidVariants(mobile), fmt) : null;
      if (srcset && rawMedia) sources.push(`<source media="${rawMedia}" type="image/${fmt}" srcset="${escapeAttr(srcset)}" sizes="auto, 100vw" />`);
    }
    sources.push(`<source${sourceRaw.replace(/\s*\/$/, '')} />`);
    const sizes = layoutSizes(image.sizes ?? opts.defaultSizes ?? DEFAULT_IMAGE_SIZES);
    for (const fmt of ['avif', 'webp'] as const) {
      const srcset = desktop?.variants?.length ? buildVariantSrcset(withMidVariants(desktop), fmt) : null;
      if (srcset) sources.push(`<source type="image/${fmt}" srcset="${escapeAttr(srcset)}" sizes="${escapeAttr(sizes)}" />`);
    }
    return sources.length > 1 ? `<picture>${sources.join('')}${img}</picture>` : match;
  });
}

const decodeEntities = (value: string) => value.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

export function transformBodyForSeo(
  html: string,
  lookup: MediaLookup,
  opts: TransformOptions = {},
): string {
  if (!html) return html;
  // A saved fragment keeps no point: the picture's can change after the save.
  html = applyMediaFocalPoints(html, opts.deferImageLoading ? undefined : lookup, opts);
  // A saved fragment keeps the marks: what they name is written into the finished page only.
  if (!opts.deferImageLoading) html = resolveLogoAnimations(html, lookup, opts.chrome === 'header' ? 'h' : opts.chrome === 'footer' ? 'f' : 'b');
  const protectedMarkup = protectInertImageMarkup(html);
  // Markup the transform leaves alone still gets the library's alt text, and never the marker.
  if (!protectedMarkup) return resolveMarkers(html, lookup, opts);
  const transformed = transformActiveBodyForSeo(protectedMarkup.html, lookup, opts);
  return protectedMarkup.restore(transformed) ?? resolveMarkers(html, lookup, opts);
}

const IMAGE_MARKS = new RegExp(`\\s(?:${FILE_WIDTH_MARKER}|${USE_ORIGINAL_ATTRIBUTE})(?:="[^"]*")?(?=[\\s/>])`, 'gi');

/** Markup the transform leaves alone: its images still lose the marks that must never reach a page. */
function resolveMarkers(html: string, lookup: MediaLookup, opts: TransformOptions): string {
  const resolved = resolveLibraryAltMarkers(html, lookup);
  if (opts.deferImageLoading || !resolved.includes(FILE_WIDTH_MARKER) && !resolved.includes(USE_ORIGINAL_ATTRIBUTE)) return resolved;
  return resolved.replace(/<img\b[^>]*>/gi, tag => tag.replace(IMAGE_MARKS, ''));
}

const LIBRARY_ALT_IMAGE = new RegExp(`<img\\b[^>]*\\s${LIBRARY_ALT_MARKER}(?:="")?(?=[\\s/>])[^>]*>`, 'gi');
const LIBRARY_ALT_ATTRIBUTE = new RegExp(`\\s${LIBRARY_ALT_MARKER}(?:="")?(?=[\\s/>])`, 'i');

/**
 * Gives each image the renderer marked for the media library's alt text
 * (render version 31) that text, and removes the marker, outside the full
 * SEO transform: renderer output that transform skips, and previews. Only
 * renderer markup carries the marker, with its attributes escaped.
 */
export function resolveLibraryAltMarkers(html: string, lookup?: MediaLookup): string {
  if (!html || !html.includes(LIBRARY_ALT_MARKER)) return html;
  return html.replace(LIBRARY_ALT_IMAGE, (tag) => {
    const untagged = tag.replace(LIBRARY_ALT_ATTRIBUTE, '');
    const src = /\ssrc="([^"]*)"/i.exec(untagged)?.[1];
    const alt = src ? lookup?.byUrl.get(decodeEntities(src))?.alt?.trim() : '';
    return alt ? untagged.replace(/\salt=""/i, ` alt="${escapeAttr(alt)}"`) : untagged;
  });
}

const INERT_IMAGE_CONTEXTS = new Set(['script', 'style', 'template', 'noscript', 'textarea', 'title', 'svg', 'math', 'xmp', 'iframe', 'noembed', 'noframes', 'plaintext']);
const IMAGE_MARKER_PREFIX = '\u0000TR_SEO_INERT_';
interface MarkupRange { start: number; end: number }

/** Preserve inert bytes through every transform without letting apparent tags take an image slot. */
function protectInertImageMarkup(html: string): { html: string; restore(value: string): string | null } | null {
  if (html.length > 8 * 1024 * 1024 || html.includes('\u0000')) return null;
  const frames: Array<{ name: string; protectedStart?: number; inert: boolean }> = [], ranges: MarkupRange[] = [];
  let ambiguous = false, tokens = 0, attributeTag = '';
  const bounded = () => { if (++tokens > 100_000) { ambiguous = true; parser.pause(); return false; } return true; };
  const parser = new Parser({
    onopentagname(name) { attributeTag = name; },
    onattribute(_name, value) {
      if (!bounded()) return;
      // The remaining active-tag traversal is intentionally unchanged. An
      // apparent tag inside an attribute must not poison its lexical picture
      // boundary or become a tag when an img attribute is rebuilt.
      if (!frames.at(-1)?.inert && !INERT_IMAGE_CONTEXTS.has(attributeTag) && /<\/?(?:img|picture|source)\b/i.test(attributeTag === 'img' ? decodeAttr(value) : value)) ambiguous = true;
    },
    onopentag(name, _attrs, implied) {
      if (!bounded()) return;
      if (frames.length >= 512) { ambiguous = true; parser.pause(); return; }
      const alreadyInert = frames.at(-1)?.inert ?? false, inert = alreadyInert || INERT_IMAGE_CONTEXTS.has(name);
      if (inert && implied) ambiguous = true;
      frames.push({ name, inert, ...(!alreadyInert && inert ? { protectedStart: parser.startIndex } : {}) });
    },
    onclosetag(name, implied) {
      const frame = frames.pop();
      if (!frame || frame.name !== name) { ambiguous = true; return; }
      if (frame.protectedStart !== undefined) {
        if (implied || !html.slice(parser.startIndex, parser.endIndex + 1).match(new RegExp(`^<\\/${name}\\s*>$`, 'i'))) ambiguous = true;
        else ranges.push({ start: frame.protectedStart, end: parser.endIndex + 1 });
      }
    },
    oncomment() {
      if (!bounded() || frames.at(-1)?.inert) return;
      const raw = html.slice(parser.startIndex, parser.endIndex + 1);
      if (!raw.startsWith('<!--') || !raw.endsWith('-->')) ambiguous = true;
      else ranges.push({ start: parser.startIndex, end: parser.endIndex + 1 });
    },
    onprocessinginstruction() {
      if (bounded() && !frames.at(-1)?.inert) ranges.push({ start: parser.startIndex, end: parser.endIndex + 1 });
    },
  }, { decodeEntities: false });
  try { parser.end(html); } catch { return null; }
  if (ambiguous) return null;
  ranges.sort((a, b) => a.start - b.start);
  const originals: string[] = []; let cursor = 0, active = '';
  for (const range of ranges) {
    if (range.start < cursor || range.end <= range.start || range.end > html.length) return null;
    active += html.slice(cursor, range.start) + IMAGE_MARKER_PREFIX + originals.length + '\u0000';
    originals.push(html.slice(range.start, range.end)); cursor = range.end;
  }
  active += html.slice(cursor);
  return { html: active, restore(value) {
    const seen = new Set<number>(); let mismatch = false;
    const restored = value.replace(/\u0000TR_SEO_INERT_(\d+)\u0000/g, (_match, rawIndex: string) => {
      const index = Number(rawIndex);
      if (!Number.isSafeInteger(index) || index >= originals.length || seen.has(index)) { mismatch = true; return ''; }
      seen.add(index); return originals[index];
    });
    return mismatch || seen.size !== originals.length || restored.includes('\u0000') ? null : restored;
  } };
}

function transformActiveBodyForSeo(html: string, lookup: MediaLookup, opts: TransformOptions): string {
  html = expandArtDirection(html, lookup, opts);
  html = pruneKnownPictureSources(html, lookup);
  html = revisePreparedPictures(html, lookup, opts);
  let imgIndex = 0;

  // Single pass over <img> tags. Don't re-wrap an <img> that is already
  // inside a <picture> — whether one WE emitted on a previous pass
  // (idempotency) or one the AUTHOR hand-wrote to opt out of the generic
  // sizes (e.g. custom media-queried <source>s). Re-wrapping produced
  // invalid nested <picture> markup — see the autopilot.se field report.
  const out = html.replace(/<img\b([^>]*)\/?>/gi, (match, attrsRaw, offset) => {
    // Are we inside an open <picture>? Find the nearest preceding picture
    // boundary across the WHOLE prefix (not a fixed 200-char window — an
    // author's <picture> with several long media-queried <source>s pushes
    // the opening tag well past 200 chars, which is exactly the case that
    // slipped through before and produced nested <picture>). We're inside
    // when the last "<picture" opener comes after the last "</picture>".
    const before = html.slice(0, offset);
    const lastOpen = before.lastIndexOf('<picture');
    const lastClose = before.lastIndexOf('</picture>');
    const insidePicture = lastOpen > lastClose;

    const attrs = parseAttrs(attrsRaw);
    // A site logo image (render version 36) carries its displayed height:
    // it is never the largest paint, and asks for a file of its own width.
    const siteLogo = SITE_LOGO_HEIGHT_ATTRIBUTE in attrs;
    const logoHeight = Number(attrs[SITE_LOGO_HEIGHT_ATTRIBUTE]);
    delete attrs[SITE_LOGO_HEIGHT_ATTRIBUTE];
    // From render version 37 it may also list its small logo variants.
    const withLogoVariants = siteLogo && SITE_LOGO_VARIANTS_ATTRIBUTE in attrs;
    delete attrs[SITE_LOGO_VARIANTS_ATTRIBUTE];
    // The original file, by the author's attribute or the file's own setting. A saved fragment keeps the attribute.
    const original = asksForOriginal(attrs);
    if (!opts.deferImageLoading) delete attrs[USE_ORIGINAL_ATTRIBUTE];
    // The author's own width, before the file's width is added below.
    const ownWidthSizes = opts.deferImageLoading ? undefined : authorWidthSizes(attrs, lookup, opts);
    if (FILE_WIDTH_MARKER in attrs) delete attrs[FILE_WIDTH_MARKER];
    if (siteLogo && !opts.deferImageLoading && opts.chrome === 'header') {
      if (!('loading' in attrs)) attrs.loading = 'eager';
      if (!('fetchpriority' in attrs)) attrs.fetchpriority = 'high';
    }
    if (siteLogo && !opts.deferImageLoading && opts.chrome === 'footer' && !('loading' in attrs)) attrs.loading = 'lazy';
    // Logos and small icons are never the largest paint; they keep their
    // own loading and do not use up the leading slots.
    const candidate = !siteLogo && isLcpCandidate(attrs, html, offset);
    const index = candidate ? imgIndex++ : Infinity;
    // Only the first visual image is the likely largest paint. Every later
    // image loads lazily: an eager second image (a banner after a short
    // article, the next card) competes with it for bandwidth.
    const isLeading = index === 0 && opts.leadingImage !== false;

    // 1. loading / decoding defaults. Block templates mark their images
    //    lazy; the first visual image overrides that, since a lazy LCP
    //    image waits for layout before it starts loading.
    if (!opts.deferImageLoading && isLeading && attrs.loading === 'lazy') attrs.loading = 'eager';
    // Header and footer images keep their own loading: they are usually above the fold.
    if (!opts.deferImageLoading && !('loading' in attrs) && opts.leadingImage !== false) attrs.loading = isLeading ? 'eager' : 'lazy';
    if (!('decoding' in attrs)) attrs.decoding = 'async';
    if (!opts.deferImageLoading && isLeading && attrs.loading !== 'lazy' && !('fetchpriority' in attrs)) attrs.fetchpriority = 'high';
    // High priority on a lazy image contradicts itself; lazy wins.
    if (!opts.deferImageLoading && attrs.loading === 'lazy' && attrs.fetchpriority === 'high') delete attrs.fetchpriority;

    // 2. width/height + alt injection from Media lookup.
    const src = attrs.src;
    // A block image without alt text of its own (render version 31) takes the
    // media library's; the marker never reaches the page.
    if (LIBRARY_ALT_MARKER in attrs) {
      delete attrs[LIBRARY_ALT_MARKER];
      const libraryAlt = src ? lookup.byUrl.get(src)?.alt?.trim() : '';
      if (libraryAlt && !attrs.alt) attrs.alt = libraryAlt;
    }
    if (src) {
      const meta = lookup.byUrl.get(src);
      if (meta) {
        if (meta.width && meta.height && meta.sourceWidth && meta.sourceHeight &&
            (meta.width !== meta.sourceWidth || meta.height !== meta.sourceHeight) &&
            attrs.width === String(meta.sourceWidth) && attrs.height === String(meta.sourceHeight)) {
          attrs.width = String(meta.width); attrs.height = String(meta.height);
        }
        if (!('width' in attrs) && meta.width) attrs.width = String(meta.width);
        if (!('height' in attrs) && meta.height) attrs.height = String(meta.height);
        // Don't overwrite an existing alt (even empty — author may have meant it).
        if (attrs.alt === undefined && meta.alt) attrs.alt = meta.alt;
      }
    }

    // 3. Pre-generated R2 variants — emit a <picture> with AVIF + WebP
    //    sources. This is the path Typeroll itself uses: `lib/image-variants.ts`
    //    builds smaller preset widths plus original width in AVIF/WebP on R2; the Media
    //    doc carries them in `variants`, and we wrap the original <img>
    //    in <picture> so modern browsers pick the smallest matching
    //    format/width. Saves ~70-90% on byte transfer for large PNGs.
    if (!insidePicture && !original && src) {
      const meta = lookup.byUrl.get(src);
      if (meta?.variants && meta.variants.length > 0) {
        // The first image is the largest paint and loads eagerly, so it cannot
        // use `auto`. Without a layout estimate, ask for the full viewport width:
        // it is then sharp on any screen and density, for a few extra kB once.
        const fallback = siteLogoSizes(siteLogo ? logoHeight : 0, meta) ?? ownWidthSizes ?? opts.defaultSizes ?? (isLeading ? LEADING_IMAGE_SIZES : DEFAULT_IMAGE_SIZES);
        // Layout estimates and defaults alike get `auto`; it is removed again
        // below unless the image is lazy with known width and height.
        const sizes = layoutSizes(attrs.sizes ?? fallback);
        const sources: string[] = [];
        // A logo shown 40 to 60 px tall picks one of its small logo variants
        // instead of a 320 px or wider one. Only variants the publication's
        // media data proves were prepared are listed.
        const logoVariants = withLogoVariants ? verifiedLogoVariants(meta) : [];
        // An image at least 1024 px wide also lists its 768 px copy, where the publication prepared one.
        const variants = withMidVariants(meta);
        // <source> order matters: browsers pick the first they support.
        // AVIF first (smallest), then WebP, then fall through to <img>.
        for (const fmt of ['avif', 'webp'] as const) {
          const srcset = buildVariantSrcset(logoVariants.length ? [...logoVariants, ...variants] : variants, fmt);
          if (srcset) {
            sources.push(`<source type="image/${fmt}" srcset="${escapeAttr(srcset)}" sizes="${escapeAttr(sizes)}" />`);
          }
        }
        if (sources.length > 0) {
          const rebuilt = serializeImg(attrs);
          return `<picture>${sources.join('')}${rebuilt}</picture>`;
        }
      }
    }

    // 4. Cloudflare Image Resizing srcset wrap — fallback for sites that
    //    haven't generated R2 variants yet but DO have CF Image Resizing
    //    enabled on their CDN origin.
    if (!insidePicture && !original && opts.cfImageOrigin && src && src.startsWith(opts.cfImageOrigin) && !lookup.byUrl.get(src)?.originalOnly) {
      const rebuilt = serializeImg(attrs);
      const srcset = CF_RESIZE_WIDTHS.map((w) => {
        const variant = `${opts.cfImageOrigin!.replace(/\/$/, '')}/cdn-cgi/image/width=${w},format=auto/${src.slice(opts.cfImageOrigin!.length).replace(/^\//, '')}`;
        return `${variant} ${w}w`;
      }).join(', ');
      const sizes = attrs.sizes ?? layoutSizes(siteLogoSizes(siteLogo ? logoHeight : 0, lookup.byUrl.get(src)) ?? ownWidthSizes ?? opts.defaultSizes ?? DEFAULT_IMAGE_SIZES);
      return `<picture><source type="image/webp" srcset="${escapeAttr(srcset)}" sizes="${escapeAttr(sizes)}" />${rebuilt}</picture>`;
    }

    return serializeImg(attrs);
  });
  const result = withoutAutoSizesOnEagerImages(out, opts.deferImageLoading);
  return (opts.renderVersion ?? 0) >= BACKGROUND_VARIANTS_RENDER_VERSION ? withBackgroundVariants(result, lookup) : result;
}

/** `data-use-original` on the tag. A file with that setting has no variants in the lookup, so it needs no check here. */
function asksForOriginal(attrs: Record<string, string | undefined>): boolean {
  return USE_ORIGINAL_ATTRIBUTE in attrs && attrs[USE_ORIGINAL_ATTRIBUTE]!.toLowerCase() !== 'false';
}

/** The width in pixels an author wrote on an `<img>` without `sizes`, as `sizes`, from render version 42. */
function authorWidthSizes(attrs: Record<string, string | undefined>, lookup: MediaLookup, opts: TransformOptions): string | undefined {
  if ((opts.sizesRenderVersion ?? opts.renderVersion ?? 0) < AUTHOR_WIDTH_SIZES_RENDER_VERSION || 'sizes' in attrs || FILE_WIDTH_MARKER in attrs) return undefined;
  const width = /^\s*(\d{1,5})(?:\.\d+)?(?:px)?\s*$/i.exec(attrs.width ?? '')?.[1];
  if (!width || Number(width) < 1) return undefined;
  if (opts.savedHtml && attrs.src) {
    const meta = lookup.byUrl.get(attrs.src);
    if (meta && [meta.width, meta.sourceWidth].includes(Number(width))) return undefined;
  }
  return `(max-width: ${Number(width)}px) 100vw, ${Number(width)}px`;
}

/** A <picture> without attributes that holds only typed AVIF or WebP sources and one image: the form Typeroll writes. */
const PREPARED_PICTURE = /<picture>\s*((?:<source\b[^>]*>\s*(?:<\/source>\s*)?)+)(<img\b[^>]*>)\s*<\/picture>/gi;

/**
 * Saving a page's HTML may have wrapped its images in a <picture> already.
 * Those keep the original file and the author's width as an image without one
 * does. A <picture> somebody wrote is told apart by its sources, which must
 * all be this image's own prepared variants, and is left alone.
 */
function revisePreparedPictures(html: string, lookup: MediaLookup, opts: TransformOptions): string {
  if (opts.deferImageLoading || !html.includes('<picture>')) return html;
  return html.replace(PREPARED_PICTURE, (picture, sources: string, img: string) => {
    const attrs = parseAttrs(img.replace(/^<img\b/i, '').replace(/\/?>$/, ''));
    const original = asksForOriginal(attrs) || Boolean(attrs.src && lookup.byUrl.get(attrs.src)?.originalOnly), sizes = original ? undefined : authorWidthSizes(attrs, lookup, opts);
    if (!original && !sizes) return picture;
    const list = [...sources.matchAll(/<source\b([^>]*?)\/?>/gi)].map(match => parseAttrs(match[1]!));
    const prepared = list.every(source => Object.keys(source).every(name => ['type', 'srcset', 'sizes'].includes(name)) && /^image\/(?:avif|webp)$/i.test(source.type ?? '') &&
      (source.srcset ?? '').split(/,\s+/).every(candidate => {
        const url = candidate.trim().split(/\s+/)[0]!;
        return Boolean(lookup.byVariantUrl?.get(url)?.some(owner => owner.url === attrs.src)) || Boolean(opts.cfImageOrigin && url.includes('/cdn-cgi/image/width='));
      }));
    if (!prepared) return picture;
    if (original) return img;
    // Only the general size is replaced; any other was chosen by somebody.
    const general = new Set([DEFAULT_IMAGE_SIZES, LEADING_IMAGE_SIZES, ...(opts.defaultSizes ? [opts.defaultSizes] : [])].flatMap(value => [value, layoutSizes(value)]));
    if (!list.every(source => general.has(source.sizes ?? ''))) return picture;
    return picture.replace(/(<source\b[^>]*\ssizes=")[^"]*(")/gi, (_match, before: string, after: string) => `${before}${escapeAttr(layoutSizes(sizes!))}${after}`);
  });
}

/** Phones (below 768px) take the variant at least 1024px wide: a full-width phone at about 2.6 device pixels per CSS pixel. */
const PHONE_BACKGROUND_WIDTH = 1024;
/** Larger screens take the variant at least 1920px wide, or the largest there is. */
const WIDE_BACKGROUND_WIDTH = 1920;
const PHONE_MEDIA = '(max-width: 767px)';
const WIDE_MEDIA = '(min-width: 768px)';

interface BackgroundChoice { avif?: string; webp: string }
interface BackgroundVariants { phone: BackgroundChoice; wide: BackgroundChoice }

/** The variants a background shows on phones and on larger screens; null without WebP variants. */
function backgroundVariants(meta: MediaLookupEntry | undefined): BackgroundVariants | null {
  if (!meta?.variants?.length) return null;
  const pick = (format: 'avif' | 'webp', target: number) => {
    const matching = efficientImageVariants(meta.variants!.filter(v => v && v.format === format && Number.isSafeInteger(v.width) && v.width > 0 && validVariantLocation(v.cdn_url)))
      .sort((a, b) => a.width - b.width);
    return (matching.find(v => v.width >= target) ?? matching.at(-1))?.cdn_url;
  };
  const phone = pick('webp', PHONE_BACKGROUND_WIDTH), wide = pick('webp', WIDE_BACKGROUND_WIDTH);
  if (!phone || !wide) return null;
  return { phone: { webp: phone, avif: pick('avif', PHONE_BACKGROUND_WIDTH) }, wide: { webp: wide, avif: pick('avif', WIDE_BACKGROUND_WIDTH) } };
}

/** `--bg-image:url(X)`, or `--bg-image:var(--tr-bg-<hash>, url(X))` once rewritten. */
const BG_IMAGE = /--bg-image:(var\(--tr-bg-[a-f0-9]{8},\s*)?url\(([^)]*)\)/;

function backgroundUrl(raw: string): string {
  return decodeAttr(raw).trim().replace(/^(['"])(.*)\1$/, '$2');
}

function shortHash(value: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) h = Math.imul(h ^ value.charCodeAt(i), 0x01000193) >>> 0;
  return h.toString(16).padStart(8, '0');
}

/**
 * An inline `--bg-image:url(X)` whose image has variants becomes
 * `var(--tr-bg-<hash>, url(X))`. One <style> defines the variable on :root,
 * before </head> in a whole document and at the very start of a fragment, from
 * where the page moves it into its head (takeBackgroundVariantStyle); inside
 * the body it would change which block is a first child: WebP by default, AVIF where image-set() with
 * type() works, the phone width below 768px and the wide width above. The
 * original stays the fallback. Variant URLs pass validVariantLocation, so
 * they hold no quote, backslash or `<` and are safe in a quoted url().
 */
function withBackgroundVariants(html: string, lookup: MediaLookup): string {
  if (!html.includes('--bg-image:url(')) return html;
  const images = new Map<string, { url: string; variants: BackgroundVariants }>();
  const out = html.replace(/<[a-z][a-z0-9-]*\b[^>]*>/gi, (tag: string) => {
    if (!tag.includes('--bg-image:url(')) return tag;
    const rewritten = tag.replace(/(\sstyle=")([^"]*)"/i, (_attr, prefix: string, style: string) =>
      `${prefix}${style.replace(new RegExp(BG_IMAGE.source, 'g'), (declaration: string, rewrittenAlready: string | undefined, raw: string) => {
        const url = backgroundUrl(raw);
        if (rewrittenAlready || !url) return declaration;
        const variants = backgroundVariants(lookup.byUrl.get(url));
        if (!variants) return declaration;
        const name = `--tr-bg-${shortHash(url)}`;
        const known = images.get(name);
        if (known && known.url !== url) return declaration;
        images.set(name, { url, variants });
        return `--bg-image:var(${name}, url(${raw}))`;
      })}"`);
    return rewritten;
  });
  if (!images.size) return html;
  const css = (url: string) => `url("${url}")`;
  const set = (choice: BackgroundChoice) => choice.avif ? `image-set(${css(choice.avif)} type("image/avif"), ${css(choice.webp)} type("image/webp"))` : css(choice.webp);
  const rules = (declarations: string[]) => declarations.length ? `:root{${declarations.join(';')}}` : '';
  const entries = [...images.entries()];
  const phone = rules(entries.map(([name, { variants }]) => `${name}:${css(variants.phone.webp)}`));
  const wide = rules(entries.filter(([, { variants }]) => variants.wide.webp !== variants.phone.webp).map(([name, { variants }]) => `${name}:${css(variants.wide.webp)}`));
  const differs = ({ phone, wide }: BackgroundVariants) => wide.webp !== phone.webp || wide.avif !== phone.avif;
  const phoneSet = rules(entries.filter(([, { variants }]) => variants.phone.avif).map(([name, { variants }]) => `${name}:${set(variants.phone)}`));
  const wideSet = rules(entries.filter(([, { variants }]) => (variants.phone.avif || variants.wide.avif) && differs(variants)).map(([name, { variants }]) => `${name}:${set(variants.wide)}`));
  const media = (block: string) => block ? `@media ${WIDE_MEDIA}{${block}}` : '';
  const supports = phoneSet || wideSet ? `@supports (background-image:image-set(url("a") type("image/avif"))){${phoneSet}${media(wideSet)}}` : '';
  const style = `<style data-tr-bg-variants>${phone}${media(wide)}${supports}</style>`;
  const head = out.search(/<\/head>/i);
  return head < 0 ? style + out : out.slice(0, head) + style + out.slice(head);
}

/**
 * Split the background variant style a fragment starts with (see
 * withBackgroundVariants) from the fragment, for the page's head.
 */
export function takeBackgroundVariantStyle(html: string): { html: string; style: string } {
  const match = html.match(/^<style data-tr-bg-variants>[^<]*<\/style>/);
  return match ? { html: html.slice(match[0].length), style: match[0] } : { html, style: '' };
}

export interface ImagePreload { href: string; type?: string; media?: string }

/**
 * Preload links for the page's leading background image (see
 * leadingBackgroundImage). A background the transform gave variants preloads
 * the variants its CSS picks: AVIF (else WebP), per screen width. Browsers
 * with AVIF but without image-set() type() paint WebP; they are rare.
 */
export function leadingBackgroundPreloads(html: string | null | undefined, lookup: MediaLookup, opts: { renderVersion?: number } = {}): ImagePreload[] {
  const leading = leadingBackground(html);
  if (!leading) return [];
  const variants = leading.rewritten && (opts.renderVersion ?? 0) >= BACKGROUND_VARIANTS_RENDER_VERSION ? backgroundVariants(lookup.byUrl.get(leading.url)) : null;
  if (!variants) return [{ href: leading.url }];
  const preload = (choice: BackgroundChoice) => choice.avif ? { href: choice.avif, type: 'image/avif' } : { href: choice.webp, type: 'image/webp' };
  const phone = preload(variants.phone), wide = preload(variants.wide);
  return phone.href === wide.href ? [phone] : [{ ...phone, media: PHONE_MEDIA }, { ...wide, media: WIDE_MEDIA }];
}

/**
 * Layout-derived `sizes` start with `auto`: browsers that support it use the
 * width the image is actually rendered at, whatever block or custom block type
 * places it, and the rest of the list is the fallback for browsers that do not.
 */
/** The `sizes` of a site logo image shown `height` CSS px tall: its width at that height. */
function siteLogoSizes(height: number, meta: { width?: number; height?: number } | undefined): string | undefined {
  if (!(height > 0) || !meta?.width || !meta.height) return undefined;
  return `${Math.ceil(height * meta.width / meta.height)}px`;
}

/** A site logo's logo variants with a proven file (SHA-256 and size), narrower than the image itself. */
function verifiedLogoVariants(meta: MediaLookupEntry): MediaVariant[] {
  if (!Array.isArray(meta.logoVariants) || meta.animated) return [];
  return meta.logoVariants.filter(variant => variant && ['avif', 'webp'].includes(variant.format) && [80, 160, 240].includes(variant.width) &&
    (!meta.width || variant.width < meta.width) && validVariantLocation(variant.cdn_url) && verifiedImageByteCost(variant) !== null);
}

/** `.mid-m1.w768.<first 16 hex of the source SHA-256>.<format>`, the address the build gives a mid variant (media-recipe.mjs). */
const MID_VARIANT_ADDRESS = /\.mid-m1\.w768\.([a-f0-9]{16})\.(avif|webp)$/;

/**
 * An image's mid variants with a proven file: 768 px wide, of an image that is
 * not animated and at least 1024 px wide with ordinary variants on both sides
 * (one narrower, one of 1024 px or more) in the same format, at the address
 * the recipe gives this image's bytes, with a SHA-256 and size. Anything else
 * is left out, so a page never names a file that was not prepared.
 */
function verifiedMidVariants(meta: MediaLookupEntry): MediaVariant[] {
  if (!Array.isArray(meta.midVariants) || meta.animated || meta.originalOnly || !Number.isSafeInteger(meta.width) || meta.width! < 1024 ||
      !/^[a-f0-9]{64}$/.test(meta.sourceSha256 ?? '')) return [];
  const beside = (format: string) => {
    const widths = (meta.variants ?? []).filter(variant => variant?.format === format && validVariantLocation(variant.cdn_url)).map(variant => variant.width);
    return widths.some(width => width < 768) && widths.some(width => width >= 1024) && !widths.includes(768);
  };
  const seen = new Set<string>();
  return meta.midVariants.filter(variant => {
    if (!variant || !['avif', 'webp'].includes(variant.format) || variant.width !== 768 || seen.has(variant.format) || !validVariantLocation(variant.cdn_url) ||
        verifiedImageByteCost(variant) === null || !beside(variant.format)) return false;
    const address = MID_VARIANT_ADDRESS.exec(variant.cdn_url);
    if (address?.[1] !== meta.sourceSha256!.slice(0, 16) || address[2] !== variant.format) return false;
    seen.add(variant.format);
    return true;
  });
}

/** The variants an image's srcset is built from: its ordinary ones and, where proven, its mid variant. */
function withMidVariants(meta: MediaLookupEntry): MediaVariant[] {
  const mid = verifiedMidVariants(meta);
  return mid.length ? [...meta.variants ?? [], ...mid] : meta.variants ?? [];
}

function layoutSizes(fallback: string): string {
  return /^\s*auto\b/i.test(fallback) ? fallback : `auto, ${fallback}`;
}

/** The core blocks whose image has `width:auto`, and the end tag that closes their image's surroundings. */
const FILE_WIDTH_BLOCKS: ReadonlyArray<readonly [RegExp, string]> = [
  [/<figure\b[^>]*\sdata-no-upscale="true"/gi, '</figure>'],
  [/<div\b[^>]*\sdata-block="logo_item"/gi, '</div>'],
  [/<a\b[^>]*\sdata-block="site-logo"/gi, '</a>'],
];

/**
 * Where images take their width from the file. `sizes="auto"` would choose the
 * file from that same width: browsers resolve the circle to 0 × 0.
 */
function fileWidthRanges(html: string): Array<[number, number]> {
  return FILE_WIDTH_BLOCKS.flatMap(([open, close]) => [...html.matchAll(open)].map((match): [number, number] => {
    const end = html.indexOf(close, match.index);
    return [match.index!, end < 0 ? html.length : end];
  }));
}

/**
 * `auto` is kept only on <source> elements of a lazy image with known width and
 * height. Never on the <img> itself: browsers give an <img sizes="auto"> a
 * 300×150 placeholder size, which enlarges small images without dimensions.
 */
function withoutAutoSizesOnEagerImages(html: string, deferred = false): string {
  const strip = (markup: string) => markup.replace(/(\ssizes=")auto\s*,\s*/gi, '$1');
  const eligible = (img: string) => (/\sloading="lazy"/i.test(img) || deferred && !/\sloading=/i.test(img)) && /\swidth="\d+"/i.test(img) && /\sheight="\d+"/i.test(img);
  const fileWidths = fileWidthRanges(html);
  return html
    .replace(/<picture\b[^>]*>[\s\S]*?<\/picture>/gi, (picture, offset: number) => {
      const img = /<img\b[^>]*>/i.exec(picture)?.[0] ?? '';
      const sources = picture.slice(0, picture.indexOf(img));
      return (eligible(img) && !fileWidths.some(([start, end]) => offset > start && offset < end) ? sources : strip(sources)) + strip(img) + picture.slice(picture.indexOf(img) + img.length);
    })
    .replace(/<img\b[^>]*>/gi, (img, offset: number, all: string) => {
      const before = all.slice(0, offset);
      return before.lastIndexOf('<picture') > before.lastIndexOf('</picture>') ? img : strip(img);
    });
}

/** Keep malformed legacy descriptors from displacing a valid responsive candidate. */
function validVariantLocation(value: unknown): value is string {
  if (typeof value !== 'string' || !value || /^[?#]/.test(value) || /[\u0000-\u0020\u007f"'<>\\,]/.test(value)) return false;
  try {
    const url = new URL(value, 'https://typeroll.invalid/');
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password;
  } catch { return false; }
}

function buildVariantSrcset(
  variants: MediaVariant[],
  format: MediaVariant['format'],
): string | null {
  const matching = variants
    .filter((v) => v && v.format === format && Number.isSafeInteger(v.width) && v.width > 0 && validVariantLocation(v.cdn_url))
    .sort((a, b) => a.width - b.width);
  if (matching.length === 0) return null;
  return efficientImageVariants(matching).map((v) => `${v.cdn_url} ${v.width}w`).join(', ');
}

/** Prune only existing options whose complete same-image receipt metadata is unambiguous. */
function pruneKnownPictureSources(html: string, lookup: MediaLookup): string {
  if (!/<picture\b/i.test(html)) return html;
  const known = new Map<string, { parent: MediaLookupEntry; variant: MediaVariant } | null>();
  for (const parent of lookup.byUrl.values()) for (const variant of parent.variants ?? []) {
    if (!variant || !validVariantLocation(variant.cdn_url)) continue;
    // Even identical duplicate rows could have come from distinct source media.
    if (known.has(variant.cdn_url)) known.set(variant.cdn_url, null);
    else known.set(variant.cdn_url, ['avif', 'webp'].includes(variant.format) && Number.isSafeInteger(variant.width) && variant.width > 0 &&
      verifiedImageByteCost(variant) !== null ? { parent, variant } : null);
  }
  // The freezer preserves complete registered generated lists before ordinary
  // reference rewriting. Partial aliases or repeated original URLs cannot prove
  // a generated source, even if they look like familiar variant filenames.
  interface GeneratedSource { parent: MediaLookupEntry; format: string; variants: Array<{ url: string; width: number }> }
  const generated = new Map<string, GeneratedSource | null>();
  for (const [url, parent] of lookup.byUrl) {
    if (!/^[a-f0-9]{64}$/.test(parent.sourceSha256 ?? '') || !Array.isArray(parent.generatedVariantSources) || parent.generatedVariantSources.length > 100) continue;
    for (const proof of parent.generatedVariantSources) {
      // Current exact lists use ordinary pruning even after their alias is
      // recorded. This also preserves authored candidate ordering consistently.
      if (redundantCurrentVariantProof(proof, url, parent, address => known.get(address)?.parent === parent)) continue;
      if (!proof || proof.source_sha256 !== parent.sourceSha256 || !['v2', 'v3'].includes(proof.recipe) || !['avif', 'webp'].includes(proof.format) ||
          !Number.isSafeInteger(proof.width) || proof.width < 1 || !Array.isArray(proof.variants)) continue;
      const expected = [...[320, 640, 1024, 1920].filter(width => width < proof.width), proof.width];
      if (proof.variants.length !== expected.length) continue;
      let base: string | undefined;
      const valid = proof.variants.every((variant: { url?: unknown; width?: unknown; slot?: unknown }, index: number) => {
        if (typeof variant.url !== 'string' || !validVariantLocation(variant.url) || variant.width !== expected[index]) return false;
        const slot = index === expected.length - 1 ? 'original' : `w${expected[index]}`;
        const suffix = `.${proof.recipe}.${slot}.${parent.sourceSha256!.slice(0, 16)}.${proof.format}`;
        if (variant.slot !== slot || !variant.url.endsWith(suffix)) return false;
        const origin = variant.url.slice(0, -suffix.length);
        if (base && origin !== base) return false;
        base = origin; return true;
      });
      if (!valid) continue;
      const source: GeneratedSource = { parent, format: proof.format, variants: proof.variants };
      for (const variant of source.variants) generated.set(variant.url, generated.has(variant.url) ? null : source);
    }
  }
  interface SourceToken { attrs: Record<string, string>; duplicates: boolean; value: MarkupRange | null; tag: MarkupRange }
  interface PictureToken { valid: boolean; closed: boolean; images: number; fallback?: string; sources: SourceToken[] }
  interface Frame { name: string; inert: boolean; picture?: PictureToken }
  const frames: Frame[] = [], pictures: PictureToken[] = [], edits: Array<MarkupRange & { value: string }> = [];
  let attributes: Array<{ name: string; value: MarkupRange | null }> = [], ambiguous = false, tokens = 0;
  const parser = new Parser({
    onopentagname() { attributes = []; },
    onattribute(name, _value, quote) {
      if (++tokens > 100_000) { ambiguous = true; parser.pause(); return; }
      let value: MarkupRange | null = null;
      if (name === 'srcset' && (quote === '"' || quote === "'")) {
        const raw = html.slice(parser.startIndex, parser.endIndex + 1), prefix = /^srcset\s*=\s*(["'])/i.exec(raw);
        if (prefix?.[1] === quote) {
          const start = parser.startIndex + prefix[0].length, end = html.indexOf(quote, start);
          if (end >= start && end <= parser.endIndex) value = { start, end };
        }
      }
      attributes.push({ name, value });
    },
    onopentag(name, attrs, implied) {
      if (++tokens > 100_000 || frames.length >= 512) { ambiguous = true; parser.pause(); return; }
      const parent = frames.at(-1), inert = Boolean(parent?.inert || INERT_IMAGE_CONTEXTS.has(name));
      const frame: Frame = { name, inert, picture: parent?.picture };
      if (name === 'picture' && !inert) {
        if (parent?.picture) parent.picture.valid = false;
        frame.picture = { valid: !parent?.picture && !implied && !/\/\s*>$/.test(html.slice(parser.startIndex, parser.endIndex + 1)), closed: false, images: 0, sources: [] };
        pictures.push(frame.picture);
      } else if (parent?.picture) {
        const picture = parent.picture;
        if (inert || implied || parent.name !== 'picture') picture.valid = false;
        else if (name === 'img') { picture.images++; picture.fallback = attrs.src; }
        else if (name === 'source' && picture.images === 0) {
          const duplicates = attributes.filter(attr => attr.name === 'srcset').length !== 1 || attributes.filter(attr => attr.name === 'type').length !== 1;
          picture.sources.push({ attrs, duplicates, value: attributes.find(attr => attr.name === 'srcset')?.value ?? null, tag: { start: parser.startIndex, end: parser.endIndex + 1 } });
        } else picture.valid = false;
      }
      frames.push(frame);
    },
    onclosetag(name, implied) {
      const frame = frames.pop();
      if (!frame || frame.name !== name) { ambiguous = true; return; }
      if (!frame.picture || frame.inert) return;
      if (name === 'picture') frame.picture.closed = !implied && /^<\/picture\s*>$/i.test(html.slice(parser.startIndex, parser.endIndex + 1));
      else if (implied && !['source', 'img'].includes(name)) frame.picture.valid = false;
    },
  }, { decodeEntities: true });
  try { parser.end(html); } catch { return html; }
  if (ambiguous) return html;
  for (const picture of pictures) {
    if (!picture.valid || !picture.closed || picture.images !== 1) continue;
    for (const source of picture.sources) {
      const format = /^image\/(avif|webp)$/i.exec(source.attrs.type ?? '')?.[1].toLowerCase();
      if (source.duplicates || !source.value || !format || !source.attrs.srcset) continue;
      const values = source.attrs.srcset.split(',').map(value => value.trim());
      // Positive AND negative source-specific receipts let newly prepared or
      // imported variants invalidate only the pages that name their URLs.
      for (const value of values) {
        const url = /^(\S+)/.exec(value)?.[1];
        if (url) lookup.byVariantUrl?.get(url);
      }
      const first = /^(\S+)\s+([1-9]\d*)w$/.exec(values[0]), managed = first ? generated.get(first[1]) : null;
      if (managed && lookup.byUrl.get(picture.fallback ?? '') === managed.parent && managed.format === format && managed.variants.length === values.length && values.every(value => {
        const candidate = /^(\S+)\s+([1-9]\d*)w$/.exec(value);
        return candidate && generated.get(candidate[1]) === managed && managed.variants.some(variant => variant.url === candidate[1] && variant.width === Number(candidate[2]));
      }) && new Set(values.map(value => /^(\S+)\s+([1-9]\d*)w$/.exec(value)?.[1])).size === values.length) {
        const selected = managed.parent.variants?.filter(variant => variant.format === format) ?? [];
        if (managed.parent.animated && !selected.length) {
          const close = /^\s*<\/source\s*>/i.exec(html.slice(source.tag.end));
          edits.push({ start: source.tag.start, end: source.tag.end + (close?.[0].length ?? 0), value: '' });
          continue;
        }
        const srcset = selected.length && selected.every(variant => verifiedImageByteCost(variant) !== null) ? buildVariantSrcset(selected, format as 'avif' | 'webp') : null;
        if (srcset) { edits.push({ ...source.value, value: escapeAttr(srcset) }); continue; }
      }
      if (values.length < 2) continue;
      const variants: MediaVariant[] = [], urls = new Set<string>(), widths = new Set<number>();
      let parent: MediaLookupEntry | undefined, valid = true;
      for (const value of values) {
        const parsed = /^(\S+)\s+([1-9]\d*)w$/.exec(value);
        if (!parsed) { valid = false; break; }
        const url = parsed[1], width = Number(parsed[2]), candidate = known.get(url);
        if (!Number.isSafeInteger(width) || !candidate || candidate.variant.width !== width || candidate.variant.format !== format ||
            urls.has(url) || widths.has(width) || parent && parent !== candidate.parent) { valid = false; break; }
        urls.add(url); widths.add(width); parent = candidate.parent; variants.push(candidate.variant);
      }
      if (!valid) continue;
      const retained = new Set(efficientImageVariants(variants));
      if (retained.size === variants.length) continue;
      const srcset = variants.filter(variant => retained.has(variant)).map(variant => `${variant.cdn_url} ${variant.width}w`).join(', ');
      edits.push({ ...source.value, value: escapeAttr(srcset) });
    }
  }
  const chunks: string[] = []; let cursor = 0;
  for (const edit of edits.sort((a, b) => a.start - b.start)) {
    if (edit.start < cursor || edit.end > html.length || edit.start >= edit.end) return html;
    chunks.push(html.slice(cursor, edit.start), edit.value); cursor = edit.end;
  }
  chunks.push(html.slice(cursor));
  return chunks.join('');
}

/**
 * Scan the body for accessibility/SEO issues that we can't auto-fix.
 * Returns warning strings the editor can surface to the user.
 */
export function lintBodyForSeo(html: string): string[] {
  const warnings: string[] = [];
  if (!html) return warnings;

  let missingAlt = 0;
  let totalImg = 0;
  for (const m of html.matchAll(/<img\b([^>]*)\/?>/gi)) {
    totalImg++;
    const attrs = parseAttrs(m[1]);
    // alt="" is intentional (decorative). Only flag when alt is missing
    // entirely. role="presentation" / aria-hidden="true" also exempt.
    if (
      attrs.alt === undefined &&
      attrs['aria-hidden'] !== 'true' &&
      attrs.role !== 'presentation'
    ) {
      missingAlt++;
    }
  }
  if (missingAlt > 0) {
    warnings.push(
      `${missingAlt} of ${totalImg} images are missing alt text. Add a description or mark them aria-hidden="true" if decorative.`,
    );
  }

  // Multiple <h1>: should be exactly one per page.
  const h1Count = (html.match(/<h1\b/gi) ?? []).length;
  if (h1Count === 0) {
    warnings.push('No <h1> on this page. Every page should have exactly one top-level heading.');
  } else if (h1Count > 1) {
    warnings.push(`Found ${h1Count} <h1> elements — there should be only one per page.`);
  }

  // Empty links — usually a sign of a broken template insertion.
  const emptyLinks = (html.match(/<a\b[^>]*>\s*<\/a>/gi) ?? []).length;
  if (emptyLinks > 0) {
    warnings.push(`${emptyLinks} link(s) have no text content. Search engines and screen readers can't follow them.`);
  }

  return warnings;
}

// ─── Helpers ─────────────────────────────────────────────────────────────

/** Logo blocks whose images are never a page's largest paint. */
const LOGO_BLOCK = /<[a-z][^>]*\bdata-block="(?:logo_item|logo_grid|logo_cloud|site_logo|logo)"[^>]*>(?:(?!<\/?(?:div|section|figure|li)\b)[\s\S])*$/i;

/**
 * Whether an <img> can be the largest contentful paint: not a logo block's
 * image, not explicitly decorative-small (both dimensions 96 px or less), and
 * not hidden from everyone.
 */
function isLcpCandidate(attrs: Record<string, string | undefined>, html: string, offset: number): boolean {
  const width = Number(attrs.width), height = Number(attrs.height);
  if (width > 0 && height > 0 && width <= 96 && height <= 96) return false;
  if (attrs.hidden !== undefined) return false;
  if (/\b(?:site-logo|block-logo-link|tr-logo)\b/.test(attrs.class ?? '')) return false;
  const before = html.slice(Math.max(0, offset - 600), offset);
  if (/class="[^"]*\bblock-logo-link\b[^"]*"[^>]*>\s*$/i.test(before)) return false;
  return !LOGO_BLOCK.test(before);
}

/**
 * The background image of the page's first section, when that section shows
 * one, so the head can preload it. Only the opening tags before the first
 * heading, paragraph or image count: a background further down the page is not
 * above the fold. Hero blocks show their background only in the full-image
 * layout and CTA blocks only in the background position.
 */
export function leadingBackgroundImage(html: string | null | undefined): string | null {
  return leadingBackground(html)?.url ?? null;
}

function leadingBackground(html: string | null | undefined): { url: string; rewritten: boolean } | null {
  if (!html) return null;
  const firstContent = html.search(/<(?:h[1-6]|p|img|picture|video|iframe)\b/i);
  const head = firstContent === -1 ? html.slice(0, 20_000) : html.slice(0, firstContent);
  for (const tag of head.matchAll(/<[a-z][a-z0-9-]*\b[^>]*\bdata-block="([a-z_-]+)"[^>]*>/gi)) {
    const kind = tag[1]!.toLowerCase();
    const style = tag[0].match(/\bstyle="([^"]*)"/i)?.[1] ?? '';
    const match = style.match(BG_IMAGE);
    // A rewritten background decodes as the transform did, so its media lookup matches.
    const url = match?.[1] ? backgroundUrl(match[2]!) : match?.[2]?.trim().replace(/^(['"])(.*)\1$/, '$2').replace(/&amp;/g, '&') ?? '';
    if (!url || /^(?:data|javascript):/i.test(url)) continue;
    const shown = kind === 'container' || kind === 'semantic-container'
      || (kind === 'hero' && style.includes('--layout:full-image'))
      || (kind === 'cta' && /\bdata-image-pos="background"/i.test(tag[0]));
    if (shown) return { url, rewritten: Boolean(match![1]) };
  }
  return null;
}

function parseAttrs(raw: string): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {};
  // Quoted, then unquoted, then bare boolean.
  const re = /([\w:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw)) !== null) {
    const key = m[1].toLowerCase();
    // Values are stored decoded and escaped once by formatAttr, so a URL
    // with `&amp;` keeps a single encoding however often the transform runs.
    out[key] = decodeAttr(m[2] ?? m[3] ?? m[4] ?? '');
  }
  return out;
}

function decodeAttr(v: string): string {
  if (!v.includes('&')) return v;
  return v.replace(/&(#x[0-9a-f]+|#[0-9]+|amp|quot|apos|lt|gt);/gi, (entity, name: string) => {
    const lower = name.toLowerCase();
    if (lower.startsWith('#x')) return String.fromCodePoint(parseInt(lower.slice(2), 16));
    if (lower.startsWith('#')) return String.fromCodePoint(parseInt(lower.slice(1), 10));
    return ({ amp: '&', quot: '"', apos: "'", lt: '<', gt: '>' } as Record<string, string>)[lower] ?? entity;
  });
}

function serializeImg(attrs: Record<string, string | undefined>): string {
  const order = ['src', 'srcset', 'sizes', 'alt', 'width', 'height', 'loading', 'decoding', 'fetchpriority'];
  const seen = new Set<string>();
  const parts: string[] = [];
  for (const k of order) {
    if (k in attrs) {
      parts.push(formatAttr(k, attrs[k]));
      seen.add(k);
    }
  }
  for (const [k, v] of Object.entries(attrs)) {
    if (!seen.has(k)) parts.push(formatAttr(k, v));
  }
  return `<img ${parts.join(' ')} />`;
}

function formatAttr(k: string, v: string | undefined): string {
  if (v === undefined || v === '') return k;
  return `${k}="${escapeAttr(v)}"`;
}

function escapeAttr(v: string): string {
  return v.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
}
