import { applyTrailingSlash, type TrailingSlashPolicy } from './url-policy.js';
import { contentPagePath, DEFAULT_CONTENT_TYPE, pageContentValues, publicContentPage } from './page-content-model.js';
import type { ContentType, Page } from './types.js';
import { pageSort, comparePageValues } from './page-options.js';
import { expandPageRefs } from './page-refs.js';
import { taxonomyIndex, type SiteTaxonomy, type TaxonomyIndex } from './taxonomy-terms.js';
import { MULTI_TYPE_LIST_RENDER_VERSION, resolveRenderVersion } from './render-version.js';
export interface PageSourceConfig {
  content_type?: string;
  /**
   * Render version 37: the Pages of all these content types, merged and
   * sorted together (a list's `content_type` and `content_types`). Wins over
   * `content_type`.
   */
  content_types?: string[];
  ids?: string[];
  limit?: number;
  sort_by?: string;
  sort_order?: 'asc' | 'desc';
  filter_field?: string;
  filter_value?: string;
  /** Any of these values of `filter_field` (instead of `filter_value`). */
  filter_values?: string[];
  /** Order the result by the position of its value in `filter_values`, before `pinned_ids`; the sort orders within a value. */
  order_by_filter_values?: boolean;
  pinned_ids?: string[];
  exclude_id?: string;
  /**
   * A list that many pages share and the browser keeps current (live-list.ts):
   * a page that shows it does not depend on which records are in it.
   */
  shared_list?: boolean;
  /** The records of the last publication, where a source also has newer ones (portal live-lists.ts). */
  as_published?: boolean;
}
/** `includeDrafts` is for previews only: a site made of drafts (a migration, a new section) shows its lists before anything is published. */
/**
 * A query over saved Pages. `choiceOrder` gives the choices of a content
 * type's choice field in their defined order, so a list can group by them in
 * that order; a wrapper around a page source should keep it.
 */
export type PageSource = ((config: PageSourceConfig) => Record<string, unknown>[]) & {
  choiceOrder?: (contentType: string, field: string) => string[] | undefined;
  /** The site's taxonomies and the fields that link them (render version 37). Comes from content types and settings, like choiceOrder. */
  taxonomy?: TaxonomyIndex;
  /** A content type's singular label, for lists over several content types (render version 37). */
  contentTypeLabel?: (contentType: string) => string | undefined;
};

/**
 * The content types a list of Pages shows: its `content_type` and, from
 * render version 37, the further types of its `content_types`, each once.
 */
export function listedContentTypes(data: Record<string, unknown>, renderVersion: unknown): string[] {
  const first = typeof data.content_type === 'string' ? data.content_type.trim() : '';
  if (resolveRenderVersion(renderVersion) < MULTI_TYPE_LIST_RENDER_VERSION || !Array.isArray(data.content_types)) return first ? [first] : [];
  const more = data.content_types.filter((entry): entry is string => typeof entry === 'string' && entry.trim() !== '').map(entry => entry.trim());
  return [...new Set([...(first ? [first] : []), ...more])];
}

/**
 * The default order of a list over several content types: their shared
 * default sort when they all have the same, else newest first by publication
 * date.
 */
function mergedSort(types: Array<ContentType | undefined>): ContentType | undefined {
  const [first, ...rest] = types;
  if (first && rest.every(type => type && (type.sort_field ?? '') === (first.sort_field ?? '') && (type.sort_dir ?? '') === (first.sort_dir ?? ''))) return first;
  return { sort_field: 'date_published', sort_dir: 'desc' } as ContentType;
}
export function createPageSource(types: ContentType[], pages: Page[], trailingSlash: TrailingSlashPolicy = 'ignore', options: { includeDrafts?: boolean; taxonomies?: SiteTaxonomy[] } = {}): PageSource {
  const byType = new Map([[DEFAULT_CONTENT_TYPE.id, DEFAULT_CONTENT_TYPE], ...types.map(type => [type.id, type] as const)]);
  const listed = (page: Page) => page.status === 'published' || (options.includeDrafts === true && page.status === 'draft');
  const publicPages = pages.filter(page => listed(page) && byType.has(page.content_type ?? 'page'))
    .map(page => publicContentPage(page, byType.get(page.content_type ?? 'page')!));
  const publicById = new Map(publicPages.map(page => [page.id, page]));
  const rawValues = new Map(publicPages.map(page => [page.id, pageContentValues(page)]));
  const values: Array<Record<string, unknown> & { id: string; content_type: string; url: string }> = publicPages.map(page => ({
    ...expandPageRefs(page, byType.get(page.content_type ?? 'page')!, id => publicById.get(id)),
    id: page.id, content_type: page.content_type ?? 'page',
    url: (path => path ? applyTrailingSlash(path, trailingSlash) : '')(contentPagePath(page, byType.get(page.content_type ?? 'page')!)),
  }));
  const byId = new Map(values.map(page => [page.id, page]));
  const choiceOrder = (contentType: string, field: string): string[] | undefined => {
    const definition = byType.get(contentType)?.fields.find(candidate => candidate.name === field);
    return definition && ['select', 'multiselect'].includes(definition.type) && definition.options?.length ? definition.options.map(String) : undefined;
  };
  // Every page asks, so all records are sorted once per order; a filter keeps that order.
  const orders = new Map<string, typeof values>();
  const ordered = (sort: ReturnType<typeof pageSort>) => {
    const key = `${sort.direction}:${sort.field}`;
    let order = orders.get(key);
    if (!order) orders.set(key, order = values.slice().sort((a, b) => comparePageValues(a, b, sort)));
    return order;
  };
  return Object.assign((config: PageSourceConfig) => {
    const several = config.content_types?.length ? new Set(config.content_types) : undefined;
    let result = config.ids ? config.ids.flatMap(id => byId.has(id) ? [byId.get(id)!] : [])
      : ordered(pageSort(several && several.size > 1 ? mergedSort([...several].map(id => byType.get(id)))
        : several ? byType.get([...several][0]!) : config.content_type ? byType.get(config.content_type) : undefined, config));
    result = result.filter(page => (several ? several.has(page.content_type) : !config.content_type || page.content_type === config.content_type) && page.id !== config.exclude_id);
    const anyOf = config.filter_values?.length ? config.filter_values.map(String) : undefined;
    const valuesOf = (page: { id: string }): string[] => {
      const value = rawValues.get(page.id)?.[config.filter_field!];
      return Array.isArray(value) ? value.map(entry => String(entry)) : [String(value ?? '')];
    };
    if (config.filter_field && anyOf) {
      result = result.filter(page => valuesOf(page).some(value => anyOf.includes(value)));
    } else if (config.filter_field && config.filter_value !== undefined) {
      const field = config.filter_field, expected = config.filter_value;
      result = result.filter(page => {
        const value = rawValues.get(page.id)?.[field];
        return Array.isArray(value) ? value.some(entry => String(entry) === expected) : String(value ?? '') === expected;
      });
    }
    if (config.filter_field && anyOf && config.order_by_filter_values) {
      const rank = (page: { id: string }) => Math.min(...valuesOf(page).map(value => anyOf.indexOf(value)).filter(index => index >= 0));
      result.sort((a, b) => rank(a) - rank(b));
    }
    if (config.pinned_ids?.length) {
      const rank = new Map(config.pinned_ids.map((id, i) => [id, i]));
      result.sort((a, b) => (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity));
    }
    return config.limit && config.limit > 0 ? result.slice(0, config.limit) : result;
  }, { choiceOrder, taxonomy: taxonomyIndex(types, options.taxonomies), contentTypeLabel: (contentType: string) => byType.get(contentType)?.label_singular });
}
