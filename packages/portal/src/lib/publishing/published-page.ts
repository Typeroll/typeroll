import { createHash } from 'node:crypto';
import { paths, publicContentPage, contentPagePath, pageMarkdown, type Page, type ContentType } from '@typeroll/shared';
import { pageUrlFromDoc } from '../page-paths';
import { getStore } from '../datastore';
import { verifiedBaseline } from './impact-preview';
import { publishedMarkdownToHtml } from './published-markdown-html';

export const PUBLISHED_BODY_DEFAULT_MAX_CHARS = 32_000;
export const PUBLISHED_BODY_MIN_CHARS = 100;
export const PUBLISHED_BODY_MAX_CHARS = 100_000;

export interface PublishedBodyOptions {
  /** Characters of `body.text` to return; default 32000, 100–100000. */
  max_chars?: number;
  /** Where `body.text` starts in the whole rendition; pass the previous `next_offset`. */
  offset?: number;
  /** Also return `body.html` for the same part of the rendition. */
  include_html?: boolean;
}

export interface PublishedBody {
  text: string;
  html?: string;
  truncated: boolean;
  next_offset: number | null;
}

/** Reads `max_chars`, `offset` and `include_html` from a query string. */
export function publishedBodyOptions(query: URLSearchParams): PublishedBodyOptions | { error: string } {
  const integer = (name: string, min: number, max: number) => {
    const raw = query.get(name);
    if (raw === null) return undefined;
    const value = /^\d{1,15}$/.test(raw) ? Number(raw) : NaN;
    return value >= min && value <= max ? value : { error: `${name} must be an integer from ${min} to ${max}` };
  };
  const maxChars = integer('max_chars', PUBLISHED_BODY_MIN_CHARS, PUBLISHED_BODY_MAX_CHARS);
  if (typeof maxChars === 'object') return maxChars;
  const offset = integer('offset', 0, Number.MAX_SAFE_INTEGER);
  if (typeof offset === 'object') return offset;
  const html = query.get('include_html');
  if (html !== null && html !== 'true' && html !== 'false') return { error: 'include_html must be true or false' };
  return { max_chars: maxChars, offset, include_html: html === 'true' };
}

/** Where a part of at most `end - start` characters should end: a paragraph, line or word boundary in its second half, else `end`. */
function partEnd(text: string, start: number, end: number): number {
  const earliest = start + Math.floor((end - start) / 2);
  for (const separator of ['\n\n', '\n', ' ']) {
    const at = text.lastIndexOf(separator, end - separator.length);
    if (at >= earliest) return at + separator.length;
  }
  // Never split a surrogate pair.
  const code = text.charCodeAt(end - 1);
  return code >= 0xd800 && code <= 0xdbff ? end - 1 : end;
}

/** One part of a page's readable rendition. Consecutive parts join to the whole text. */
export function publishedBodyPart(text: string, options: PublishedBodyOptions = {}): PublishedBody {
  const maxChars = Math.min(Math.max(options.max_chars ?? PUBLISHED_BODY_DEFAULT_MAX_CHARS, PUBLISHED_BODY_MIN_CHARS), PUBLISHED_BODY_MAX_CHARS);
  const start = Math.min(Math.max(options.offset ?? 0, 0), text.length);
  const limit = Math.min(start + maxChars, text.length);
  const end = limit < text.length ? partEnd(text, start, limit) : limit;
  const part = text.slice(start, end);
  const nextOffset = end < text.length ? end : null;
  return { text: part, ...(options.include_html ? { html: publishedMarkdownToHtml(part) } : {}), truncated: nextOffset !== null, next_offset: nextOffset };
}

export function publishedPageProjection(publication: Record<string, any>, pageId: string, bodyOptions: PublishedBodyOptions = {}) {
  const page = (publication.pages as Page[] | undefined)?.find(page => page.id === pageId);
  if (!page || !['published', 'unlisted'].includes(page.status)) return null;
  const type = (publication.contentTypes as ContentType[] | undefined)?.find(type => type.id === (page.content_type ?? 'page'));
  const publicPage = type ? publicContentPage(page, type) : { ...page, fields: {} };
  const fields = publicPage.fields ?? {};
  const path = type ? contentPagePath(page, type) : pageUrlFromDoc(page);
  if (!path || typeof publication.site_url !== 'string') return null;
  const base = new URL(publication.site_url);
  if (!['https:', 'http:'].includes(base.protocol) || base.username || base.password) return null;
  const url = new URL(path, base);
  if (url.origin !== base.origin) return null;
  const safe = { id: page.id, title: page.title, content_type: page.content_type ?? 'page', status: page.status, fields, url: url.href };
  // The same Markdown rendition a publication serves as `<page>/index.md`,
  // from this frozen page's public fields and its visible blocks or HTML.
  const text = pageMarkdown(publicPage, { url: url.href, contentType: type });
  // The revision stays a digest of the public facts above, as before; the
  // publication ID identifies the body.
  return { page: safe, revision: createHash('sha256').update(JSON.stringify(safe)).digest('hex'), body: publishedBodyPart(text, bodyOptions) };
}

/** Reads only the last verified frozen source. Never overlays a working copy. */
export async function readPublishedPage(orgId: string, siteId: string, versionId: string, pageId: string, bodyOptions: PublishedBodyOptions = {}) {
  const target = await getStore().getDoc<{ last_publication?: unknown }>(`${paths.site(orgId, siteId)}/publishing_targets/${versionId}`);
  const baseline = await verifiedBaseline(orgId, siteId, versionId, target?.last_publication);
  if (!baseline.snapshot) return null;
  const page = publishedPageProjection(baseline.publication, pageId, bodyOptions);
  return page ? { ...page, publication_id: baseline.publication_id } : null;
}
