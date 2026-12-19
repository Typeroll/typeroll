import { pageSort, comparePageValues } from './page-options.js';
import type { ContentType, Page } from './types.js';
import { contentPagePath, pageContentValues } from './page-content-model.js';
import { applyTrailingSlash, type TrailingSlashPolicy } from './url-policy.js';

export interface PageLink { id: string; title: string; url: string }
export interface PageNavigation { previous?: PageLink; next?: PageLink }

/** Siblings in order, once per list of pages: a build asks for every page of the same list. */
const orders = new WeakMap<Page[], Map<ContentType, { siblings: Page[]; index: Map<string, number> }>>();
function orderedSiblings(pages: Page[], type: ContentType) {
  let types = orders.get(pages);
  if (!types) orders.set(pages, types = new Map());
  let order = types.get(type);
  if (!order) {
    const sort = pageSort(type);
    const siblings = pages.filter(candidate => (candidate.content_type ?? 'page') === type.id
      && (candidate.status === 'published' || candidate.status === 'unlisted') && contentPagePath(candidate, type) !== null)
      .map(page => ({ page, values: pageContentValues(page) })).sort((a, b) => comparePageValues(a.values, b.values, sort)).map(entry => entry.page);
    types.set(type, order = { siblings, index: new Map(siblings.map((page, i) => [page.id, i])) });
  }
  return order;
}

/** `pages` must not change between calls with the same array. */
export function pageNavigation(page: Page, type: ContentType, pages: Page[], trailingSlash: TrailingSlashPolicy = 'ignore'): PageNavigation {
  const { siblings, index } = orderedSiblings(pages, type);
  const i = index.get(page.id) ?? -1;
  if (i < 0) return {};
  const link = (candidate: Page | undefined): PageLink | undefined => candidate ? {
    id: candidate.id, title: candidate.title, url: applyTrailingSlash(contentPagePath(candidate, type)!, trailingSlash),
  } : undefined;
  return { previous: link(siblings[i - 1]), next: link(siblings[i + 1]) };
}
