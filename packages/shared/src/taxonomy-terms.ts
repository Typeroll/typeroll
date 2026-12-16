// Taxonomies (render version 37): the categories or tags of a content type,
// kept once on a choice field (`select` or `multiselect`) as terms with stable
// ids. A Page stores term ids, so renaming a term or changing its address
// never touches the Pages. The field's `options` and `option_labels` mirror
// the terms (the server rewrites them on every save), so validation, editors
// and visitor filters keep working as for any choice field.
//
// Each term gets an archive page at the taxonomy's `archive_path`, generated
// by the list of the content type's Pages whose `category_field` names the
// field (category-pages.ts): paginated, titled by the term's heading, with
// its intro and SEO text. Field lists link a term to its archive page, and a
// menu item of type `terms` lists every term.
// Design: docs/plans/taxonomies.md.
import { categorySlug } from './category-pages.js';
import { TAXONOMY_RENDER_VERSION, resolveRenderVersion } from './render-version.js';
import { applyTrailingSlash, type TrailingSlashPolicy } from './url-policy.js';
import { blockTreeError } from './block-tree-validation.js';
import type { Block, ContentType, FieldDefinition } from './types.js';

/** One category or tag. Its id never changes; everything else can. */
export interface TaxonomyTerm {
  /** Stable id, stored on Pages. A converted choice keeps its old value as id. */
  id: string;
  /** Name in links, menus and field lists. */
  label: string;
  /** URL segment of its archive page. */
  slug: string;
  /** Main heading of its archive page; the label when empty. */
  heading?: string;
  /** Text above the list on its archive page; blank lines separate paragraphs. */
  intro?: string;
  /** SEO title of its archive page; "<list title>: <label>" when empty. */
  seo_title?: string;
  /** Meta description of its archive page; the intro's first paragraph when empty. */
  seo_description?: string;
  /**
   * Blocks shown on the first page of its archive just above the list that
   * makes the archive (render version 37), as a Page's blocks render.
   */
  blocks_before?: Block[];
  /** Blocks shown on the first page of its archive just below that list. */
  blocks_after?: Block[];
}

/** The taxonomy of a choice field. */
export interface FieldTaxonomy {
  /** Address of a term's archive page, with `{term}` for its slug, e.g. `/news/{term}/`. */
  archive_path: string;
  /** Terms in their order: field lists, menus and category links follow it. */
  terms: TaxonomyTerm[];
}

/** Looks up the taxonomy of a content type's field. */
export type TaxonomyLookup = (contentType: string, field: string) => FieldTaxonomy | undefined;

export const TAXONOMY_LIMITS = { terms: 500, id: 200, label: 120, slug: 80, heading: 200, intro: 4000, seo_title: 200, seo_description: 500,
  /** JSON size of one term's blocks_before and blocks_after together. */
  term_blocks_bytes: 100_000,
  /** JSON size of the blocks of all terms of a taxonomy (the content type is one document). */
  taxonomy_blocks_bytes: 500_000 } as const;
/** Slugs that would make a term's archive look like a numbered page. */
const RESERVED_SLUGS = new Set(['page']);
export const TERM_TEXT_FIELDS = ['heading', 'intro', 'seo_title', 'seo_description'] as const;
/** A term's own content blocks on its archive page: above and below the list. */
export const TERM_BLOCK_FIELDS = ['blocks_before', 'blocks_after'] as const;

/** JSON size of a term's blocks (both lists), as the limits count it. */
export function termBlocksBytes(term: Partial<Pick<TaxonomyTerm, 'blocks_before' | 'blocks_after'>>): number {
  let bytes = 0;
  for (const key of TERM_BLOCK_FIELDS) if (Array.isArray(term[key]) && term[key]!.length) bytes += new TextEncoder().encode(JSON.stringify(term[key])).length;
  return bytes;
}

const text = (value: unknown) => typeof value === 'string' ? value.trim() : '';

/** Whether a field definition carries a taxonomy (a choice field with terms). */
export function isTaxonomyField(field: Pick<FieldDefinition, 'type' | 'taxonomy'> | undefined): field is FieldDefinition & { taxonomy: FieldTaxonomy } {
  return !!field && (field.type === 'select' || field.type === 'multiselect') && !!field.taxonomy && Array.isArray(field.taxonomy.terms);
}

/** The taxonomy fields of a content type. */
export function taxonomyFields(type: Pick<ContentType, 'fields'> | undefined): Array<FieldDefinition & { taxonomy: FieldTaxonomy }> {
  return (type?.fields ?? []).filter(isTaxonomyField);
}

/** A lookup over content types, for page sources, routes and previews. */
export function taxonomyLookup(types: ReadonlyArray<Pick<ContentType, 'id' | 'fields'>>): TaxonomyLookup {
  return (contentType, field) => {
    const definition = types.find(type => type.id === contentType)?.fields?.find(candidate => candidate.name === field);
    return isTaxonomyField(definition) ? definition.taxonomy : undefined;
  };
}

/** Whether a site at this render version renders taxonomy output (archive links, term menus, term metadata). */
export function rendersTaxonomies(renderVersion: unknown): boolean {
  return resolveRenderVersion(renderVersion) >= TAXONOMY_RENDER_VERSION;
}

/** The choice mirror of the terms: what the field's `options` and `option_labels` are. */
export function taxonomyOptions(taxonomy: FieldTaxonomy): { options: string[]; option_labels: string[] } {
  return { options: taxonomy.terms.map(term => term.id), option_labels: taxonomy.terms.map(term => term.label) };
}

/** The archive address of a term (page 1, or `…/page/N/`), percent-encoded, with the site's trailing-slash policy. */
export function termArchiveUrl(taxonomy: Pick<FieldTaxonomy, 'archive_path'>, slug: string, page = 1, trailingSlash: TrailingSlashPolicy = 'always'): string {
  return applyTrailingSlash(`/${termArchiveRoute(taxonomy, encodeURIComponent(slug), page)}`, trailingSlash);
}

/** The archive route of a term without leading or trailing slash, not percent-encoded (an Astro rest parameter). */
export function termArchiveRoute(taxonomy: Pick<FieldTaxonomy, 'archive_path'>, slug: string, page = 1): string {
  const path = taxonomy.archive_path.replace('{term}', slug).replace(/^\/+|\/+$/g, '');
  return page > 1 ? `${path}/page/${page}` : path;
}

/** A term's archive address as a redirect source or target: leading slash, no trailing slash. */
export function termArchiveRedirectPath(taxonomy: Pick<FieldTaxonomy, 'archive_path'>, slug: string): string {
  return `/${termArchiveRoute(taxonomy, slug)}`;
}

/** The intro split into paragraphs. */
export function termIntroParagraphs(intro: unknown): string[] {
  return text(intro).split(/\n\s*\n/).map(paragraph => paragraph.replace(/\s+/g, ' ').trim()).filter(Boolean);
}

/** The heading of a term's archive page. */
export function termHeading(term: Pick<TaxonomyTerm, 'label' | 'heading'>): string {
  return text(term.heading) || term.label;
}

/** The meta description of a term's archive page, or '' for the list's default. */
export function termDescription(term: Pick<TaxonomyTerm, 'seo_description' | 'intro'>): string {
  const own = text(term.seo_description);
  if (own) return own;
  const first = termIntroParagraphs(term.intro)[0] ?? '';
  return first.length > 300 ? `${first.slice(0, 297).replace(/\s+\S*$/, '')}…` : first;
}

/** A slug no other term has: `base`, `base-2`, `base-3`… */
export function uniqueTermSlug(base: string, terms: ReadonlyArray<Pick<TaxonomyTerm, 'slug' | 'id'>>, ownId?: string): string {
  const root = categorySlug(base) || 'term';
  const taken = new Set(terms.filter(term => term.id !== ownId).map(term => term.slug));
  const numbered = (n: number) => `${root.slice(0, TAXONOMY_LIMITS.slug - String(n).length - 1).replace(/-+$/, '')}-${n}`;
  let slug = root.slice(0, TAXONOMY_LIMITS.slug);
  for (let n = 2; taken.has(slug) || RESERVED_SLUGS.has(slug); n++) slug = numbered(n);
  return slug;
}

/** An id for a new term, from its slug: no term has it now. */
export function newTermId(slug: string, terms: ReadonlyArray<Pick<TaxonomyTerm, 'id'>>): string {
  const ids = new Set(terms.map(term => term.id));
  const root = slug || 'term';
  let id = root;
  for (let n = 2; ids.has(id); n++) id = `${root}-${n}`;
  return id;
}

/** Problems of an archive path, or null. */
export function archivePathError(value: unknown): string | null {
  const path = text(value);
  if (!path) return 'archive_path is required, for example /news/{term}/';
  if (!path.startsWith('/')) return 'archive_path must start with /';
  if (path.length > 200) return 'archive_path is at most 200 characters';
  if (/[?#\\\s]|\.\.|\/\//.test(path)) return 'archive_path must be a plain path without spaces, ?, #, .. or //';
  const segments = path.replace(/^\/+|\/+$/g, '').split('/');
  if (segments.filter(segment => segment === '{term}').length !== 1 || segments.at(-1) !== '{term}' || /[{}]/.test(segments.slice(0, -1).join('/')))
    return 'archive_path must end with {term} as its own segment, for example /news/{term}/';
  if (segments.slice(0, -1).some(segment => !/^[\p{L}\p{N}._~-]+$/u.test(segment))) return 'archive_path segments use letters, digits, - . _ and ~';
  return null;
}

/** Problems of one term's text fields; `path` prefixes each message. */
function termErrors(term: Record<string, unknown>, path: string): string[] {
  const errors: string[] = [];
  const id = typeof term.id === 'string' ? term.id : '';
  if (!id.trim() || id.length > TAXONOMY_LIMITS.id || id !== id.trim()) errors.push(`${path}.id: a nonempty id without surrounding spaces (at most ${TAXONOMY_LIMITS.id} characters)`);
  const label = text(term.label);
  if (!label || label.length > TAXONOMY_LIMITS.label) errors.push(`${path}.label: a name of 1 to ${TAXONOMY_LIMITS.label} characters`);
  const slug = typeof term.slug === 'string' ? term.slug : '';
  if (!slug || slug !== categorySlug(slug) || slug.length > TAXONOMY_LIMITS.slug) errors.push(`${path}.slug: lowercase letters, digits and hyphens, such as "${categorySlug(label) || 'sport'}"`);
  else if (RESERVED_SLUGS.has(slug)) errors.push(`${path}.slug: "${slug}" is reserved for numbered pages`);
  for (const key of TERM_TEXT_FIELDS) {
    if (term[key] !== undefined && typeof term[key] !== 'string') errors.push(`${path}.${key}: must be text`);
    else if (text(term[key]).length > TAXONOMY_LIMITS[key]) errors.push(`${path}.${key}: at most ${TAXONOMY_LIMITS[key]} characters`);
  }
  for (const key of TERM_BLOCK_FIELDS) {
    if (term[key] === undefined) continue;
    const error = blockTreeError(term[key], `${path}.${key}`);
    if (error) errors.push(error);
  }
  if (!errors.length && termBlocksBytes(term as Partial<TaxonomyTerm>) > TAXONOMY_LIMITS.term_blocks_bytes)
    errors.push(`${path}: blocks_before and blocks_after together are at most ${TAXONOMY_LIMITS.term_blocks_bytes / 1000} kB`);
  for (const key of Object.keys(term)) if (!['id', 'label', 'slug', ...TERM_TEXT_FIELDS, ...TERM_BLOCK_FIELDS].includes(key)) errors.push(`${path}.${key}: unknown term property`);
  return errors;
}

/** A term as stored: trimmed texts, empty optional texts and empty block lists left out. */
export function normalizeTerm(term: TaxonomyTerm): TaxonomyTerm {
  const out: TaxonomyTerm = { id: term.id, label: text(term.label), slug: term.slug };
  for (const key of TERM_TEXT_FIELDS) {
    const value = key === 'intro' ? text(term[key]).replace(/\r\n/g, '\n') : text(term[key]).replace(/\s+/g, ' ');
    if (value) out[key] = value;
  }
  for (const key of TERM_BLOCK_FIELDS) if (Array.isArray(term[key]) && term[key]!.length) out[key] = term[key];
  return out;
}

/**
 * Checks a taxonomy and returns it normalized, or every problem. Ids and
 * slugs are unique; at most TAXONOMY_LIMITS.terms terms.
 */
export function validateTaxonomy(input: unknown, path = 'taxonomy'): { taxonomy: FieldTaxonomy | null; errors: string[] } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { taxonomy: null, errors: [`${path}: an object with archive_path and terms`] };
  const raw = input as Record<string, unknown>;
  const errors: string[] = [];
  const archiveError = archivePathError(raw.archive_path);
  if (archiveError) errors.push(`${path}.${archiveError}`);
  for (const key of Object.keys(raw)) if (!['archive_path', 'terms'].includes(key)) errors.push(`${path}.${key}: unknown taxonomy property`);
  if (!Array.isArray(raw.terms)) return { taxonomy: null, errors: [...errors, `${path}.terms: a list`] };
  if (raw.terms.length > TAXONOMY_LIMITS.terms) errors.push(`${path}.terms: at most ${TAXONOMY_LIMITS.terms} terms`);
  const ids = new Set<string>(), slugs = new Set<string>();
  const terms: TaxonomyTerm[] = [];
  raw.terms.forEach((value, index) => {
    const at = `${path}.terms[${index}]`;
    if (!value || typeof value !== 'object' || Array.isArray(value)) { errors.push(`${at}: a term is an object`); return; }
    const termProblems = termErrors(value as Record<string, unknown>, at);
    errors.push(...termProblems);
    const term = value as TaxonomyTerm;
    if (ids.has(term.id)) errors.push(`${at}.id: "${term.id}" is used twice`);
    if (slugs.has(term.slug)) errors.push(`${at}.slug: "${term.slug}" is used twice`);
    ids.add(term.id); slugs.add(term.slug);
    if (!termProblems.length) terms.push(normalizeTerm(term));
  });
  if (!errors.length && terms.reduce((sum, term) => sum + termBlocksBytes(term), 0) > TAXONOMY_LIMITS.taxonomy_blocks_bytes)
    errors.push(`${path}.terms: the blocks of all terms together are at most ${TAXONOMY_LIMITS.taxonomy_blocks_bytes / 1000} kB`);
  if (errors.length) return { taxonomy: null, errors };
  return { taxonomy: { archive_path: text(raw.archive_path), terms }, errors: [] };
}

/** The archive path a new taxonomy suggests: `/<type's route base>/<field>/{term}/`, e.g. `/news/category/{term}/`. */
export function suggestedArchivePath(type: Pick<ContentType, 'route_template' | 'label_plural' | 'id'>, field: string): string {
  const base = (type.route_template ?? '').split('/').filter(segment => segment && !/[{}]/.test(segment));
  const root = base.length ? base : [categorySlug(type.label_plural ?? '') || categorySlug(type.id) || 'archive'];
  return `/${[...root, categorySlug(field) || 'category'].join('/')}/{term}/`;
}

/**
 * The opt-in conversion of a choice field to a taxonomy: every choice becomes
 * a term whose id is the stored value, so no Page changes. Labels come from
 * `option_labels`; slugs from the labels, made unique.
 */
export function taxonomyFromChoices(field: Pick<FieldDefinition, 'options' | 'option_labels'>, archivePath: string): FieldTaxonomy {
  const terms: TaxonomyTerm[] = [];
  (field.options ?? []).forEach((value, index) => {
    if (typeof value !== 'string' || !value.trim() || terms.some(term => term.id === value)) return;
    const label = text(field.option_labels?.[index]) || value.trim();
    terms.push({ id: value, label: label.slice(0, TAXONOMY_LIMITS.label), slug: uniqueTermSlug(label || value, terms) });
  });
  return { archive_path: archivePath, terms };
}

/** The term ids a Page's stored value holds (a select's string or a multiselect's list). */
export function termIdsOf(value: unknown): string[] {
  if (typeof value === 'string') return value ? [value] : [];
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string' && entry !== '') : [];
}
