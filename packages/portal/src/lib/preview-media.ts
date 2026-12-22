import { Parser } from 'htmlparser2';
import { isOfficeDocumentType } from '@typeroll/shared';

/**
 * Rewrite this site's private media references in signed-preview HTML to the
 * token-authorized `/preview/{siteId}/media/{mediaId}` route.
 *
 * Matching follows `privateMediaReferences` (publication): any origin or none,
 * and any stored media id format. Legacy and imported media use non-UUID ids,
 * and content may carry an origin other than the current PORTAL_PUBLIC_URL, so
 * matching only UUIDs on the current origin left those images unauthorized
 * (401) inside the opaque preview frame.
 */
export function rewritePreviewMediaUrls(html: string, siteId: string, token: string): string {
  const site = encodeURIComponent(siteId).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(
    `(?:https?:\\/\\/[a-zA-Z0-9.-]+(?::\\d+)?)?\\/api\\/sites\\/${site}\\/media\\/([a-zA-Z0-9_%.-]+)\\/content(?=[?#\\s"'<>),\\]\\\\&]|$)`,
    'g',
  );
  return html.replace(pattern, (match, rawId: string) => {
    let mediaId: string;
    try { mediaId = decodeURIComponent(rawId); } catch { return match; }
    if (!mediaId || mediaId.includes('/')) return match;
    return `/preview/${encodeURIComponent(siteId)}/media/${encodeURIComponent(mediaId)}?token=${encodeURIComponent(token)}`;
  });
}

/** Resolve imported PDF and Office document paths before a preview navigates them as site pages.
 * Match stored aliases exactly; a same-named file on a foreign host is never
 * replaced. No publication or public copy is needed for a private preview.
 *
 * Anchors are found and rewritten with a real HTML tokenizer, never a regex
 * over the raw tag: `href='…'` inside another attribute's quoted value is
 * text, and splicing a new href into it would turn the rest of that value
 * into live attributes (stored XSS in the preview). Only the start tag of a
 * matched anchor changes; it is re-serialized from its parsed attributes with
 * every value quoted and escaped. All other bytes are kept as they are.
 */
export function rewritePreviewFileLinks(html: string, media: import('@typeroll/shared').Media[], browseRoot = '', liveOrigin?: string): string {
  const exact = new Map<string, string>(), paths = new Map<string, string>();
  for (const item of media) {
    if (item.mime_type !== 'application/pdf' && !isOfficeDocumentType(item.mime_type)) continue;
    const aliases = [item.cdn_url, item.file_publication?.url, item.public_path, ...item.source_aliases ?? []];
    for (const alias of aliases) {
      if (typeof alias !== 'string') continue;
      exact.set(alias, item.cdn_url);
      try { paths.set(new URL(alias, 'https://preview.invalid').pathname, item.cdn_url); } catch { /* not a URL */ }
    }
  }
  const note = '<span data-preview-file-help="1" role="note"> This file could not be resolved in the preview library. It is only available on the published website.</span>';
  const edits: Array<{ start: number; end: number; text: string }> = [];
  // One entry per open anchor; `note` is inserted after its end tag.
  const open: Array<{ note: boolean }> = [];
  const parser = new Parser({
    onopentag(name, attribs) {
      if (name !== 'a') return;
      const rewrite = previewFileLinkTarget(attribs.href, exact, paths, browseRoot, liveOrigin);
      open.push({ note: !!rewrite?.note });
      if (!rewrite) return;
      edits.push({ start: parser.startIndex, end: parser.endIndex + 1, text: serializePreviewFileLink(attribs, rewrite.href) });
    },
    onclosetag(name, implied) {
      if (name !== 'a') return;
      const anchor = open.pop();
      if (!anchor?.note) return;
      // An implied end tag ends where the token that closed it starts.
      const at = implied ? parser.startIndex : parser.endIndex + 1;
      edits.push({ start: at, end: at, text: note });
    },
  }, { decodeEntities: true, lowerCaseTags: true, lowerCaseAttributeNames: true });
  parser.end(html);
  if (!edits.length) return html;
  edits.sort((a, b) => a.start - b.start || a.end - b.end);
  let out = '', cursor = 0;
  for (const edit of edits) {
    if (edit.start < cursor) continue;
    out += html.slice(cursor, edit.start) + edit.text;
    cursor = edit.end;
  }
  return out + html.slice(cursor);
}

/** Links to files a preview opens from the library instead of navigating them as pages: PDFs and Office documents. */
export const PREVIEW_FILE_LINK = /\.(?:pdf|docx?|xlsx|pptx)(?:[?#]|$)/i;

/** Where a preview anchor should point, or null to leave it untouched. */
function previewFileLinkTarget(rawHref: string | undefined, exact: Map<string, string>, paths: Map<string, string>, browseRoot: string, liveOrigin?: string): { href: string | null; note: boolean } | null {
  if (typeof rawHref !== 'string') return null;
  const href = rawHref;
  const resource = href.split('#')[0]!;
  let source = exact.get(href) ?? exact.get(resource), localPath = '';
  if (!source && href.startsWith('/') && !href.startsWith('//')) {
    localPath = href.split(/[?#]/)[0]!;
    if (browseRoot && localPath.startsWith(browseRoot + '/')) localPath = localPath.slice(browseRoot.length);
    source = paths.get(localPath);
  }
  let note = false;
  if (!source && PREVIEW_FILE_LINK.test(href)) {
    if (/^https?:\/\//i.test(href)) source = href.split('#')[0];
    else if (localPath) {
      source = liveOrigin ? new URL(localPath, liveOrigin).href : undefined;
      note = true;
    }
  }
  if (!source && !note) return null;
  const fragment = href.includes('#') ? '#' + href.split('#').slice(1).join('#') : '';
  return { href: source ? source + fragment : null, note };
}

/** A valid HTML attribute name; anything else is dropped, not re-emitted. */
const ATTRIBUTE_NAME = /^[^\s"'<>\/=\u0000-\u001f\u007f]+$/;

function escapeAttribute(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

/** Re-serialize a parsed anchor start tag with its new href and new-tab rules. */
function serializePreviewFileLink(attribs: Record<string, string>, href: string | null): string {
  const replaced = new Set(['href', 'target', 'rel', 'data-preview-file-link', ...(href === null ? ['aria-disabled'] : [])]);
  let tag = '<a';
  tag += href === null ? ' aria-disabled="true"' : ` href="${escapeAttribute(href)}"`;
  for (const [name, value] of Object.entries(attribs)) {
    if (replaced.has(name) || !ATTRIBUTE_NAME.test(name)) continue;
    tag += ` ${name}="${escapeAttribute(value)}"`;
  }
  return tag + ' data-preview-file-link="1" target="_blank" rel="noopener noreferrer">';
}

/**
 * The same responsive images as a publication, for a review preview: each
 * private image rewritten to the preview media route gets its prepared AVIF
 * and WebP variants (through the same route), its dimensions and the
 * publication's loading rules, by running the publication's image transform.
 * Publishing prepares every still image, so one that is not prepared yet gets
 * the same markup here with its original file in place of each variant.
 * `imageSizes` is the page's own or the site's default `sizes`, as published;
 * `savedHtml` says that the page is saved HTML, not blocks.
 */
export async function withPreviewResponsiveImages(html: string, orgId: string, siteId: string, token: string, imageSizes?: string, renderVersion?: number, savedHtml = false): Promise<string> {
  const { measureRequestStep } = await import('./runtime/request-timing');
  return measureRequestStep('preview_responsive_media', () => responsiveImages(html, orgId, siteId, token, imageSizes, renderVersion, savedHtml));
}

async function responsiveImages(html: string, orgId: string, siteId: string, token: string, imageSizes: string | undefined, renderVersion: number | undefined, savedHtml: boolean): Promise<string> {
  const { getDocuments } = await import('./datastore');
  const { buildMediaLookup, logoAnimationUrls, paths, transformBodyForSeo, takeBackgroundVariantStyle, pageImagePriority, withPageImagePreconnect } = await import('@typeroll/shared');
  const { preparedVariantSlots, preparedImageMetadata, hydratePreparedWidths } = await import('./publishing/media-storage');
  const { registeredVariantAliases, generatedVariantSourcesFor, mediaVariantCandidates, CURRENT_RASTER_TYPES } = await import('../../../../scripts/fixtures/static-publication/media-recipe.mjs');
  const { runMaintenance } = await import('./runtime/background-tasks');
  const base = `/preview/${encodeURIComponent(siteId)}/media/`;
  const suffix = `?token=${encodeURIComponent(token)}`;
  const pageUrl = process.env.PORTAL_PUBLIC_URL ?? 'https://preview.invalid/';
  const priority = pageImagePriority(html, pageUrl);
  const transform = (lookup: ReturnType<typeof buildMediaLookup>) => {
    // Match publication: only the complete composed body gets an automatic
    // leading image. Header/footer retain authored loading and priorities.
    const body = priority.body;
    // As published: only the body's backgrounds take their smaller versions, and their style goes in the head.
    const main = body ? takeBackgroundVariantStyle(transformBodyForSeo(html.slice(body.start, body.end), lookup, { defaultSizes: imageSizes, renderVersion, savedHtml })) : { html: '', style: '' };
    const out = body
      ? withHeadStyle(transformBodyForSeo(html.slice(0, body.start), lookup, { leadingImage: false, chrome: 'header', sizesRenderVersion: renderVersion }), main.style)
        + main.html
        + transformBodyForSeo(html.slice(body.end), lookup, { leadingImage: false, chrome: 'footer', sizesRenderVersion: renderVersion })
      : transformBodyForSeo(html, lookup, { leadingImage: !priority.document, renderVersion, savedHtml });
    return withPageImagePreconnect(out, pageUrl);
  };
  const ids = new Set<string>();
  for (const match of html.matchAll(new RegExp(`${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^?"'\\s<>/]+)\\?token=`, 'g'))) {
    try {
      const id = decodeURIComponent(match[1]!);
      if (id && id !== '.' && id !== '..' && !/[\/\\\0]/.test(id)) ids.add(id);
    } catch { /* not ours */ }
  }
  if (!ids.size) return transform(buildMediaLookup([]));
  const selected = [...ids].slice(0, 500);
  // Site-owned metadata travels in bounded RPC batches, not one round trip per image.
  const items = await getDocuments<import('@typeroll/shared').Media>(selected.map(id => `${paths.media(orgId, siteId)}/${id}`));
  const media = [];
  for (const item of items) {
    if (!item) continue;
    const url = `${base}${encodeURIComponent(item.id)}${suffix}`;
    const prepared = preparedImageMetadata(item);
    const registered = prepared ? registeredVariantAliases(item) : [];
    const slots = preparedVariantSlots(item) ?? [];
    // A GIF or APNG may move, and moving images are published without variants.
    const expected = !prepared && !slots.length && Number.isSafeInteger(item.width) && item.width! > 0 && item.mime_type && CURRENT_RASTER_TYPES.includes(item.mime_type)
      && !['image/gif', 'image/apng'].includes(item.mime_type) ? mediaVariantCandidates(item.width!) as Array<{ width: number }> : [];
    media.push({ ...item, cdn_url: url, ...(prepared ? { width: prepared.width, height: prepared.height, source_width: prepared.source_width, source_height: prepared.source_height,
      animated: prepared.animated, registered_variant_aliases: registered,
      generated_variant_sources: generatedVariantSourcesFor(registered, item.sha256, prepared.source_width, prepared.width) } : {}),
      variants: prepared ? prepared.variants.map(variant => ({ ...variant, cdn_url: `${url}&variant=${variant.slot}.${variant.format}` }))
        : expected.length ? expected.flatMap(({ width }) => (['avif', 'webp'] as const).map(format => ({ width, format, cdn_url: url, size_bytes: 0 })))
        : slots.flatMap(({ slot, width }) => (['avif', 'webp'] as const)
          .map(format => ({ width, format, cdn_url: `${url}&variant=${slot}.${format}`, size_bytes: 0 }))) });
  }
  // Legacy records may predate dimension capture. Render their originals now;
  // Workers keep bounded receipt hydration alive after sending the response.
  // New preparations capture widths when they finish, before a preview needs them.
  await runMaintenance(() => hydratePreparedWidths(orgId, siteId, items.filter(item => item !== null)), 'image dimensions will be retried on the next preview');
  // A Site logo's hover animation is written into the page, as published.
  const animations = logoAnimationUrls(html);
  return transform(buildMediaLookup(animations.length ? await (await import('./media/logo-animation')).withLogoAnimations(orgId, media, animations) : media));
}

/** Put a style before the document's </head>, or in front when there is none. */
function withHeadStyle(html: string, style: string): string {
  if (!style) return html;
  const head = html.search(/<\/head>/i);
  return head < 0 ? style + html : html.slice(0, head) + style + html.slice(head);
}
