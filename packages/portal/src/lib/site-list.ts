// The dashboard's two site lists: the ordinary sites, and the demo sites
// (Site.kind) an organization may have hundreds of. Demos get a list of their
// own, newest first, with a name search and pages, so they never crowd out
// the sites people work on every day. Archived sites follow the dashboard's
// existing rule in both lists: hidden unless asked for (?archived=1).

import { isArchivedSite, isDemoSite } from '@typeroll/shared';
import type { Site, SiteShare } from '@typeroll/shared';

/** Demo sites per page of Dashboard › Demo sites. */
export const DEMO_SITES_PAGE_SIZE = 24;

export type DashboardView = 'sites' | 'demos';

/** The list a dashboard URL asks for: `?view=demos`, else the ordinary sites. */
export function dashboardView(value: string | null | undefined): DashboardView {
  return value === 'demos' ? 'demos' : 'sites';
}

/** The ordinary sites and the demo sites of a list, each in its original order. */
export function splitSitesByKind<T extends Pick<Site, 'kind'>>(sites: readonly T[]): { sites: T[]; demos: T[] } {
  return { sites: sites.filter(site => !isDemoSite(site)), demos: sites.filter(site => isDemoSite(site)) };
}

/** A demo site in the dashboard's demo list: its owner organization, and its share when it was shared in. */
export type DemoSiteEntry = Site & { id: string; owner: string; share?: SiteShare };

/**
 * Every demo site the dashboard lists: the organization's own demos and the
 * demos shared in from other organizations (marked with their share). Shared-in
 * sites arrive without archived ones, as on the main list; ordinary shared-in
 * sites stay on the main list.
 */
export function dashboardDemoEntries(
  ownOrgId: string,
  owned: ReadonlyArray<Site & { id: string }>,
  sharedIn: ReadonlyArray<{ site: Site & { id: string }; share: SiteShare }>,
): DemoSiteEntry[] {
  return [
    ...owned.filter(site => isDemoSite(site)).map(site => ({ ...site, owner: ownOrgId })),
    ...sharedIn.filter(({ site }) => isDemoSite(site)).map(({ site, share }) => ({ ...site, owner: share.owner_org_id, share })),
  ];
}

export interface DemoSitesPage<T> {
  /** The demo sites on this page. */
  items: T[];
  /** Demo sites the list shows without a search: archived ones only with `showArchived`. */
  total: number;
  /** Demo sites matching the search, across all pages. */
  matching: number;
  /** Archived demo sites, hidden unless `showArchived`. */
  archived: number;
  /** 1-based page number, within 1..pages. */
  page: number;
  pages: number;
  /** The search as applied (trimmed). */
  query: string;
}

const newestFirst = (a: Pick<Site, 'created_at' | 'name'> & { id: string }, b: Pick<Site, 'created_at' | 'name'> & { id: string }) =>
  (b.created_at ?? '').localeCompare(a.created_at ?? '') || (a.name ?? '').localeCompare(b.name ?? '') || a.id.localeCompare(b.id);

/**
 * One page of the demo sites in `sites` (other sites are ignored): newest
 * first, filtered by a case-insensitive search in the name and id. A page
 * number out of range shows the nearest page, so a stale link after a
 * promotion or an archive still lands on a list.
 */
export function demoSitesPage<T extends Pick<Site, 'kind' | 'lifecycle' | 'created_at' | 'name'> & { id: string }>(
  sites: readonly T[],
  options: { query?: string | null; page?: string | number | null; showArchived?: boolean; pageSize?: number } = {},
): DemoSitesPage<T> {
  const demos = sites.filter(site => isDemoSite(site));
  const archived = demos.filter(site => isArchivedSite(site)).length;
  const listed = options.showArchived ? demos : demos.filter(site => !isArchivedSite(site));
  const query = (options.query ?? '').trim().slice(0, 200);
  const needle = query.toLowerCase();
  const matches = needle ? listed.filter(site => (site.name ?? '').toLowerCase().includes(needle) || site.id.toLowerCase().includes(needle)) : listed;
  const size = Math.max(1, Math.floor(options.pageSize ?? DEMO_SITES_PAGE_SIZE));
  const pages = Math.max(1, Math.ceil(matches.length / size));
  const requested = Number.parseInt(String(options.page ?? '1'), 10);
  const page = Math.min(pages, Math.max(1, Number.isFinite(requested) ? requested : 1));
  const items = [...matches].sort(newestFirst).slice((page - 1) * size, page * size);
  return { items, total: listed.length, matching: matches.length, archived, page, pages, query };
}

/** The dashboard URL of a demo sites page, keeping the search and the archived switch. */
export function demoSitesUrl(options: { query?: string; page?: number; showArchived?: boolean }): string {
  const params = new URLSearchParams({ view: 'demos' });
  if (options.query) params.set('q', options.query);
  if (options.showArchived) params.set('archived', '1');
  if (options.page && options.page > 1) params.set('page', String(options.page));
  return `/app?${params.toString()}`;
}
