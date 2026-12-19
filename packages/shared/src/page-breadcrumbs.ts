import type { ContentType, Page } from './types.js';
import { pageContentValues } from './page-content-model.js';
import { facetRoutes } from './taxonomy.js';
import { applyTrailingSlash, type TrailingSlashPolicy } from './url-policy.js';

export interface BreadcrumbItem {
  label: string;
  href: string;
  current?: boolean;
}

function pagePath(page: Pick<Page, 'slug' | 'path'>, trailingSlash: TrailingSlashPolicy): string {
  const raw = page.path || (page.slug === '' || page.slug === 'home' || page.slug === 'index' ? '/' : `/${page.slug}`);
  return applyTrailingSlash(raw, trailingSlash);
}

/** What every page of one list looks up, worked out once per list. */
const indexes = new WeakMap<Page[], { byId: Map<string, Page>; hubs: Map<string, Page | undefined>; facets: Map<ContentType, ReturnType<typeof facetRoutes>> }>();
function pageIndex(pages: Page[]) {
  let index = indexes.get(pages);
  if (!index) indexes.set(pages, index = { byId: new Map(pages.map(candidate => [candidate.id, candidate])), hubs: new Map(), facets: new Map() });
  return index;
}

/** Server-side breadcrumb trail for a standalone page, excluding Home. `pages` must not change between calls with the same array. */
export function pageBreadcrumbs(
  page: Page,
  pages: Page[],
  trailingSlash: TrailingSlashPolicy = 'ignore',
  type?: ContentType,
): BreadcrumbItem[] {
  const index = pageIndex(pages), byId = index.byId;
  const ancestors: Page[] = [];
  const seen = new Set<string>([page.id]);
  let parentId = page.parent ?? undefined;
  while (parentId && !seen.has(parentId)) {
    seen.add(parentId);
    const parent = byId.get(parentId);
    if (!parent) break;
    if (pagePath(parent, trailingSlash) !== '/') ancestors.unshift(parent);
    parentId = parent.parent ?? undefined;
  }
  const inferred: BreadcrumbItem[] = [];
  if (!ancestors.length && !page.parent && type && type.id !== 'page') {
    const token = type.route_template.indexOf('{');
    const prefix = (token < 0 ? '' : type.route_template.slice(0, token)).replace(/\/+$/, '') || '/';
    const prefixPath = applyTrailingSlash(prefix, trailingSlash);
    if (!index.hubs.has(prefixPath)) index.hubs.set(prefixPath, pages.find(candidate => candidate.status === 'published' && pagePath(candidate, trailingSlash) === prefixPath));
    const hub = index.hubs.get(prefixPath);
    if (prefix !== '/' && prefixPath !== pagePath(page, trailingSlash) && hub) {
      inferred.push({ label: hub.breadcrumb_label?.trim() || type.label_plural, href: prefixPath });
    }
    let facets = index.facets.get(type);
    if (!facets) index.facets.set(type, facets = facetRoutes(type, pages.filter(candidate => candidate.content_type === type.id && candidate.status === 'published')
      .map(candidate => ({ ...pageContentValues(candidate), id: candidate.id }))));
    const facet = facets.find(route => route.filters.length === 1 && route.item_ids.includes(page.id));
    if (facet) inferred.push({ label: facet.filters[0].value, href: applyTrailingSlash(facet.path, trailingSlash) });
  }
  return [
    ...inferred,
    ...ancestors.map((ancestor) => ({
      label: ancestor.breadcrumb_label?.trim() || ancestor.title,
      href: pagePath(ancestor, trailingSlash),
    })),
    ...(pagePath(page, trailingSlash) === '/' ? [] : [{
      label: page.breadcrumb_label?.trim() || page.title,
      href: pagePath(page, trailingSlash),
      current: true,
    }]),
  ];
}
