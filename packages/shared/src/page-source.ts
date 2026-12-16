import { applyTrailingSlash, type TrailingSlashPolicy } from './url-policy.js';
import { contentPagePath, DEFAULT_CONTENT_TYPE, pageContentValues, publicContentPage } from './page-content-model.js';
import type { ContentType, Page } from './types.js';
import { pageSort, comparePageValues } from './page-options.js';
import { expandPageRefs } from './page-refs.js';
import { taxonomyLookup, type TaxonomyLookup } from './taxonomy-terms.js';
export interface PageSourceConfig {
  content_type?: string;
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
}
/** `includeDrafts` is for previews only: a site made of drafts (a migration, a new section) shows its lists before anything is published. */
/**
 * A query over saved Pages. `choiceOrder` gives the choices of a content
 * type's choice field in their defined order, so a list can group by them in
 * that order; a wrapper around a page source should keep it.
 */
export type PageSource = ((config: PageSourceConfig) => Record<string, unknown>[]) & {
  choiceOrder?: (contentType: string, field: string) => string[] | undefined;
  /** The taxonomy of a content type's choice field (render version 37). Comes from content types, like choiceOrder. */
  taxonomy?: TaxonomyLookup;
};
export function createPageSource(types: ContentType[], pages: Page[], trailingSlash: TrailingSlashPolicy = 'ignore', options: { includeDrafts?: boolean } = {}): PageSource {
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
  return Object.assign((config: PageSourceConfig) => {
    let result = config.ids ? config.ids.flatMap(id => byId.has(id) ? [byId.get(id)!] : []) : values.slice();
    result = result.filter(page => (!config.content_type || page.content_type === config.content_type) && page.id !== config.exclude_id);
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
    if (!config.ids) {
      const sort = pageSort(config.content_type ? byType.get(config.content_type) : undefined, config);
      result.sort((a, b) => comparePageValues(a, b, sort));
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
  }, { choiceOrder, taxonomy: taxonomyLookup(types) });
}
