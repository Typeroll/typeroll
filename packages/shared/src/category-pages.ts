// Category pages of a list of Pages (render version 37): a static page per
// value of one field, /<list page>/<segment>/<value>/, and the links to them.
// Route planning (site-template routes.ts) and the renderer (render-blocks.ts)
// read the values the same way, through listChoices, so every link has a page.
// Design: docs/plans/category-pages.md.
import { CATEGORY_PAGES_RENDER_VERSION, resolveRenderVersion } from './render-version.js';
import { filterOptions, listChoices, type FilterChoice, type PageLookup } from './list-view.js';
import { interactionText } from './interaction-text.js';
import { STYLE_ID_PATTERN, styleClassName } from './site-styles.js';
import { applyTrailingSlash, type TrailingSlashPolicy } from './url-policy.js';
import type { Block } from './types.js';
import { TERM_BLOCK_FIELDS, rendersTaxonomies, termArchiveRoute, termArchiveUrl, termDescription, termHeading, termIdsOf, type SiteTaxonomy, type TaxonomyIndex, type TaxonomyTerm } from './taxonomy-terms.js';
import { listedContentTypes } from './page-source.js';

type Values = Record<string, unknown>;
const text = (value: unknown) => typeof value === 'string' ? value.trim() : '';

/** A list's category page settings. */
export interface CategoryListSettings {
  /** Field of the listed content type whose values get pages. */
  field: string;
  /** URL segment between the list page and the value slug. */
  segment: string;
  /** Visible name of the links; '' for none. */
  label: string;
  /** Text of the link to the whole list; '' for the page language's "All". */
  allLabel: string;
  /** Order of the links, as a visitor filter on the field orders its choices. */
  order: 'alphabetical' | 'list';
  /**
   * The taxonomy the field links to (render version 37): every term is a
   * category, in term order, with its archive page at the taxonomy's
   * archive_path.
   */
  taxonomy?: SiteTaxonomy;
  /**
   * With a taxonomy: the field each listed content type links it from. A
   * record's terms are read from its own type's field, so a list over
   * videos, posts and press releases files each under the same terms.
   */
  taxonomy_fields?: Record<string, string>;
}

/**
 * The category settings of a list's data (alias defaults merged), or null.
 * Only a list of the Pages of a content type other than ordinary pages, from
 * render version 37.
 */
export function categoryListSettings(data: Values, renderVersion: number | undefined, taxonomies?: TaxonomyIndex): CategoryListSettings | null {
  if (resolveRenderVersion(renderVersion) < CATEGORY_PAGES_RENDER_VERSION) return null;
  const field = text(data.category_field);
  const contentType = text(data.content_type);
  if (!field || data.source_type !== 'pages' || !contentType || contentType === 'page') return null;
  const segment = categorySlug(text(data.category_path)) || categorySlug(field);
  if (!segment) return null;
  const filter = Array.isArray(data.visitor_filters)
    ? data.visitor_filters.find((row): row is Values => Boolean(row) && typeof row === 'object' && text((row as Values).field) === field)
    : undefined;
  // The field of the list's (first) content type names the taxonomy; every
  // listed type that links it contributes its own linked field.
  const taxonomy = taxonomies && rendersTaxonomies(renderVersion) ? taxonomies.ofField(contentType, field) : undefined;
  const taxonomyFields = taxonomy ? Object.fromEntries(listedContentTypes(data, renderVersion).flatMap(type => {
    const linked = taxonomies!.fieldOf(type, taxonomy.id);
    return linked ? [[type, linked] as const] : [];
  })) : undefined;
  return { field, segment, label: text(data.category_label) || text(filter?.label), allLabel: text(filter?.all_label), order: taxonomy || filter?.order === 'list' ? 'list' : 'alphabetical',
    ...(taxonomy ? { taxonomy, taxonomy_fields: taxonomyFields } : {}) };
}

/**
 * A value as one URL segment: lower case, accents removed, every run of
 * characters that are not letters or digits one hyphen, at most 80
 * characters. Letters of other scripts stay; links percent-encode them.
 */
export function categorySlug(value: string): string {
  return value
    .toLowerCase()
    .replace(/æ/g, 'ae').replace(/œ/g, 'oe').replace(/ø/g, 'o').replace(/ß/g, 'ss').replace(/đ/g, 'd').replace(/ł/g, 'l')
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
    .replace(/-+$/, '');
}

/** One category: a value in use, its link text, its slug and how many records have it. */
export interface CategoryValue {
  /** The value as listChoices gives it: a referenced Page's slug, else the stored text. */
  value: string;
  label: string;
  slug: string;
  count: number;
  /** The term, when the field holds a taxonomy. */
  term?: TaxonomyTerm;
}

/**
 * Each record's categories for the field (`perItem[i]` are the values of
 * record i) and the categories in use, in link order. Slugs are given in
 * code-point order of the values, so a collision is resolved the same way
 * whatever the link order: the first keeps the slug, later ones get -2, -3…
 */
export function categoryValues(items: Values[], settings: Pick<CategoryListSettings, 'field' | 'order' | 'taxonomy' | 'taxonomy_fields'>, pages: PageLookup | undefined, language?: unknown): { perItem: string[][]; values: CategoryValue[] } {
  if (settings.taxonomy) return taxonomyCategoryValues(items, settings.field, settings.taxonomy, settings.taxonomy_fields);
  const choices = listChoices(items, [{ field: settings.field, label: settings.field, control: 'select', allLabel: '' }], pages);
  const counts = new Map<string, number>();
  const perItem = choices.map(row => {
    const values = (row[0] ?? []).map(choice => choice.value).filter(value => categorySlug(value) !== '');
    for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
    return values;
  });
  const slugs = new Map<string, string>();
  const claimed = new Set<string>();
  for (const value of [...counts.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) {
    const base = categorySlug(value);
    let slug = base;
    for (let n = 2; claimed.has(slug); n++) slug = `${base}-${n}`;
    claimed.add(slug);
    slugs.set(value, slug);
  }
  const usable: FilterChoice[][][] = choices.map(row => [(row[0] ?? []).filter(choice => counts.has(choice.value))]);
  const values = filterOptions(usable, 0, language, settings.order)
    .map(choice => ({ value: choice.value, label: choice.label, slug: slugs.get(choice.value)!, count: counts.get(choice.value)! }));
  return { perItem, values };
}

/**
 * A taxonomy's categories: every term in term order, also those no record
 * has yet (their archive page lists nothing), keyed by term id. A record's
 * terms come from the field its content type links the taxonomy from
 * (`fields`, by content type), else from `field`. A value that is no term
 * makes no category.
 */
function taxonomyCategoryValues(items: Values[], field: string, taxonomy: SiteTaxonomy, fields?: Record<string, string>): { perItem: string[][]; values: CategoryValue[] } {
  const known = new Set(taxonomy.terms.map(term => term.id));
  const counts = new Map<string, number>();
  const perItem = items.map(item => {
    const own = fields && typeof item.content_type === 'string' ? fields[item.content_type] : undefined;
    if (fields && !own) return [];
    const ids = [...new Set(termIdsOf(item[own ?? field]))].filter(id => known.has(id));
    for (const id of ids) counts.set(id, (counts.get(id) ?? 0) + 1);
    return ids;
  });
  return { perItem, values: taxonomy.terms.map(term => ({ value: term.id, label: term.label, slug: term.slug, count: counts.get(term.id) ?? 0, term })) };
}

/** The list page's address as a base ending in a slash. */
function listingBase(listingUrl: string): string {
  return listingUrl.endsWith('/') ? listingUrl : `${listingUrl}/`;
}

/** A category page's address: `<list>/<segment>/<slug>/`, or `…/page/N/` from page 2. Segments are percent-encoded. */
export function categoryPageUrl(listingUrl: string, segment: string, slug: string, page = 1, trailingSlash: TrailingSlashPolicy = 'always'): string {
  const path = `${listingBase(listingUrl)}${encodeURIComponent(segment)}/${encodeURIComponent(slug)}${page > 1 ? `/page/${page}` : ''}`;
  return applyTrailingSlash(path, trailingSlash);
}

/**
 * A category page's address for a list's settings: the taxonomy's archive
 * address when the field holds one, else `<list>/<segment>/<slug>/`.
 */
export function categoryUrl(settings: Pick<CategoryListSettings, 'segment' | 'taxonomy'>, listingUrl: string, slug: string, page = 1, trailingSlash: TrailingSlashPolicy = 'always'): string {
  return settings.taxonomy ? termArchiveUrl(settings.taxonomy, slug, page, trailingSlash) : categoryPageUrl(listingUrl, settings.segment, slug, page, trailingSlash);
}

/** One generated route of a category: its value and the page number within the category. */
export interface CategoryRoutePlan {
  value: string;
  label: string;
  slug: string;
  /** 1-based page within the category. */
  page: number;
  /** Records in the category. */
  count: number;
  /** Site-relative path without leading or trailing slash, not percent-encoded (an Astro rest parameter). */
  route: string;
  /** The term, when the field holds a taxonomy. */
  term?: TaxonomyTerm;
}

/**
 * Every route a list's categories generate. `listingPath` is the list page's
 * path without slashes ('' for the home page); `perPage` is the list's
 * `paginate`, 0 for one page per category.
 */
export function planCategoryRoutes(listingPath: string, settings: CategoryListSettings, values: CategoryValue[], perPage: number): CategoryRoutePlan[] {
  const base = listingPath ? `${listingPath}/` : '';
  const routes: CategoryRoutePlan[] = [];
  for (const value of values) {
    const pages = perPage > 0 ? Math.max(1, Math.ceil(value.count / perPage)) : 1;
    for (let page = 1; page <= pages; page++) {
      routes.push({ value: value.value, label: value.label, slug: value.slug, page, count: value.count,
        route: settings.taxonomy ? termArchiveRoute(settings.taxonomy, value.slug, page) : `${base}${settings.segment}/${value.slug}${page > 1 ? `/page/${page}` : ''}`,
        ...(value.term ? { term: value.term } : {}) });
    }
  }
  return routes;
}

/** What the build tells the list it renders on a list page or a category page (RenderContext.category). */
export interface CategoryScope {
  /** The list (block id) that generated the category pages. */
  block_id: string;
  /** The list page's own address. */
  listing_url: string;
  /** The category this route shows; absent on the list page and its archive pages. `count` is its number of records. */
  current?: CategoryCurrent;
}

/**
 * The category a category page shows. A term of a taxonomy (render version
 * 37) adds its archive texts: `heading` (the label when the term has none),
 * `intro`, `seo_title` and `seo_description` (the intro's first paragraph
 * when the term has none), so they are part of the route.
 */
export interface CategoryCurrent {
  value: string; label: string; slug: string; page: number; count?: number;
  term?: {
    heading: string; intro?: string; seo_title?: string; seo_description?: string;
    /** The term's blocks above and below the list, on the archive's first page only. */
    blocks_before?: Block[]; blocks_after?: Block[];
  };
}

/** The `current` of a planned category route. */
export function categoryCurrent(route: CategoryRoutePlan): CategoryCurrent {
  const current: CategoryCurrent = { value: route.value, label: route.label, slug: route.slug, page: route.page, count: route.count };
  if (route.term) {
    const description = termDescription(route.term);
    current.term = { heading: termHeading(route.term),
      ...(route.term.seo_title ? { seo_title: route.term.seo_title } : {}), ...(description ? { seo_description: description } : {}) };
    // The term's intro and own content blocks belong to the archive's first
    // page, so a numbered page does not repeat them (and does not change when
    // they do).
    if (route.page === 1) {
      if (route.term.intro) current.term.intro = route.term.intro;
      for (const key of TERM_BLOCK_FIELDS) if (route.term[key]?.length) current.term[key] = route.term[key];
    }
  }
  return current;
}

/**
 * The values of `{{category.*}}` on a route with category pages: label, slug,
 * value, count and page of the category shown, and none on the list page
 * itself (its tokens are empty there).
 */
export function categoryBindingValues(scope: CategoryScope): Record<string, unknown> {
  const current = scope.current;
  if (!current) return {};
  const values: Record<string, unknown> = { label: current.label, slug: current.slug, value: current.value, count: current.count ?? 0, page: current.page };
  // A term's archive texts (render version 37); other categories have none.
  if (current.term) Object.assign(values, { heading: current.term.heading, intro: current.term.intro ?? '', description: current.term.seo_description ?? '' });
  return values;
}

/** `{{category.…}}` among other text, as in a heading or an SEO title. */
export const CATEGORY_TOKEN = /(?<!\{)\{\{\s*category\.([\w-]+)\s*\}\}(?!\})/g;

/** Whether a text uses `{{category.…}}`. */
export function hasCategoryTokens(value: unknown): value is string {
  return typeof value === 'string' && new RegExp(CATEGORY_TOKEN.source).test(value);
}

/** A text with its `{{category.…}}` tokens filled in (empty on the list page), trimmed. */
export function resolveCategoryTokens(value: string, scope: CategoryScope): string {
  const values = categoryBindingValues(scope);
  return value.replace(CATEGORY_TOKEN, (_match, name: string) => values[name] == null ? '' : String(values[name])).replace(/\s+/g, ' ').trim();
}

/**
 * The SEO title and description of a route of a Page whose list has category
 * pages. A title or description that uses `{{category.…}}` is filled in (empty
 * on the list page itself). On a category page, one without tokens becomes
 * "<list title>: <category label>", so no two category pages share them; the
 * later pages of a category keep its title, as archive pages keep the list's.
 */
export function categoryPageMetadata(page: { title?: string; seo_title?: string; seo_description?: string }, scope: CategoryScope): { title?: string; seo_title?: string; seo_description?: string } {
  const out: { title?: string; seo_title?: string; seo_description?: string } = {};
  const listTitle = page.seo_title && !hasCategoryTokens(page.seo_title) ? page.seo_title : String(page.title ?? '');
  const fallback = scope.current ? `${listTitle}: ${scope.current.label}` : undefined;
  if (hasCategoryTokens(page.seo_title)) out.seo_title = resolveCategoryTokens(page.seo_title, scope) || undefined;
  else if (fallback) out.seo_title = fallback;
  if (hasCategoryTokens(page.seo_description)) out.seo_description = resolveCategoryTokens(page.seo_description, scope) || undefined;
  else if (fallback) out.seo_description = fallback;
  // A term's archive page: titled by its heading, with its own SEO texts.
  const term = scope.current?.term;
  if (term) {
    out.title = term.heading;
    if (term.seo_title) out.seo_title = term.seo_title;
    if (term.seo_description) out.seo_description = term.seo_description;
  }
  return out;
}

const escape = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

/**
 * The category links: the list page ("All") and each category. The current
 * one is marked aria-current. Plain links, no script.
 */
export function renderCategoryNav(input: {
  id: string; settings: CategoryListSettings; values: CategoryValue[]; scope: CategoryScope;
  trailingSlash?: TrailingSlashPolicy; language?: unknown; buttonStyleId?: unknown;
}): string {
  const { settings, scope } = input;
  const style = typeof input.buttonStyleId === 'string' && STYLE_ID_PATTERN.test(input.buttonStyleId) ? ` ${styleClassName(input.buttonStyleId)}` : '';
  const current = scope.current;
  const link = (href: string, label: string, isCurrent: boolean) => `<li><a class="tr-list-category${style}" href="${escape(href)}"${isCurrent ? ` aria-current="${current && current.page > 1 ? 'true' : 'page'}"` : ''}>${escape(label)}</a></li>`;
  const links = [
    link(applyTrailingSlash(listingBase(scope.listing_url), input.trailingSlash ?? 'always'), settings.allLabel || interactionText(input.language, 'all'), !current),
    ...input.values.map(value => link(categoryUrl(settings, scope.listing_url, value.slug, 1, input.trailingSlash), value.label, current?.slug === value.slug)),
  ].join('');
  const labelId = `${input.id}-categories`;
  const label = settings.label ? `<span class="tr-list-categories-label" id="${escape(labelId)}">${escape(settings.label)}</span>` : '';
  return `<nav class="tr-list-categories"${label ? ` aria-labelledby="${escape(labelId)}"` : ''}>${label}<ul class="tr-list-categories-links">${links}</ul></nav>`;
}

/** Whether a list's data asks for category pages at this render version (its CSS ships). */
export function usesCategoryPages(data: Values, renderVersion: number | undefined): boolean {
  return categoryListSettings(data, renderVersion) !== null;
}

export const CATEGORY_PAGES_CSS = `
.tr-list-categories { display:flex; flex-wrap:wrap; align-items:center; gap:.5rem 1rem; margin-block-end:1.5rem; }
.tr-list-categories-label { font-size:.875rem; font-weight:600; }
.tr-list-categories-links { display:flex; flex-wrap:wrap; gap:.5rem; margin:0; padding:0; list-style:none; }
.tr-list-category { display:inline-flex; align-items:center; min-block-size:2.5rem; }
.tr-list-category:not([class*=" "]) { color:inherit; text-decoration:none; border:1px solid currentColor; border-radius:999px; padding:.375rem .875rem; }
.tr-list-category:not([class*=" "])[aria-current] { background:var(--color-primary, #1f2937); border-color:var(--color-primary, #1f2937); color:var(--color-on-primary, #fff); }
.tr-list-category:focus-visible { outline:2px solid currentColor; outline-offset:2px; }
`.trim();

/**
 * A term's intro on the first page of its archive (render version 37), as a
 * Text block: escaped, one paragraph per blank-line block. It renders just
 * above the term's `blocks_before` (render-blocks.ts), so the page reads
 * heading, intro, the term's own content, the category links, the list.
 */
export function categoryIntroBlock(scope: CategoryScope | undefined): Block | null {
  const intro = scope?.current?.term?.intro;
  const paragraphs = intro ? intro.split(/\n\s*\n/).map(paragraph => paragraph.replace(/\s+/g, ' ').trim()).filter(Boolean) : [];
  return paragraphs.length && scope ? { id: `${scope.block_id}__term-intro`, type: 'core/prose', data: { html: paragraphs.map(paragraph => `<p>${escape(paragraph)}</p>`).join('') } } : null;
}

/**
 * The blocks a term's archive page adds around its list (render version 37),
 * for what the page's own block tree feeds: CSS, scripts and client
 * capabilities of the block types they use, the intro's Text block included.
 */
export function categoryTermBlocks(scope: CategoryScope | undefined): Block[] {
  const term = scope?.current?.term;
  const intro = categoryIntroBlock(scope);
  return term ? [...(intro ? [intro] : []), ...(term.blocks_before ?? []), ...(term.blocks_after ?? [])] : [];
}
