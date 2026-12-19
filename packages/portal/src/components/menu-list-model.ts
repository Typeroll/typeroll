// What the Menus pages say about a menu: the pages it can link, how many
// entries visitors get (stored items plus automatic pages, minus pages that
// are not published), where it shows in words, and its last change in the
// site's own date format.

import {
  applyTrailingSlash, contentPagePath, DEFAULT_CONTENT_TYPE, formatDisplayDate, localDate, resolveMenu, siteTimeZone, siteTaxonomies, taxonomyIndex,
  type ContentType, type Menu, type MenuPage, type PageRecord, type ResolvedMenuItem, type SiteSettings, type SiteTaxonomy, type TaxonomyIndex, type TrailingSlashPolicy,
} from '@typeroll/shared';
import { countItems } from './menu-tree';

/** A taxonomy a `terms` menu item can list (render version 37). */
export interface MenuTaxonomy { id: string; label: string; taxonomy: SiteTaxonomy }

/** The site's taxonomies for the menu editor. */
export function menuTaxonomies(settings: Pick<SiteSettings, 'taxonomies'> | null | undefined): MenuTaxonomy[] {
  return siteTaxonomies(settings).map(taxonomy => ({ id: taxonomy.id, label: taxonomy.label, taxonomy }));
}

/** A taxonomy index over menuTaxonomies, for resolveMenu. */
export function menuTaxonomyLookup(taxonomies: MenuTaxonomy[], types: ReadonlyArray<Pick<ContentType, 'id' | 'fields'>> = []): TaxonomyIndex {
  return taxonomyIndex(types, taxonomies.map(entry => entry.taxonomy));
}

/** Names for the built-in locations; a custom location shows its own name. */
export const MENU_LOCATION_LABELS: Record<string, string> = { primary: 'Primary', footer: 'Footer', mobile: 'Mobile' };

export function menuLocationLabel(location: string): string {
  return MENU_LOCATION_LABELS[location] ?? location;
}

/** Routed pages as a menu sees them: page items link by id and take the page's current title and address. */
export function menuPages(pages: PageRecord[], definitions: ContentType[], trailingSlash: TrailingSlashPolicy | undefined): MenuPage[] {
  const types = new Map([[DEFAULT_CONTENT_TYPE.id, DEFAULT_CONTENT_TYPE], ...definitions.map((type) => [type.id, type] as const)]);
  return pages.flatMap((page) => {
    const type = types.get(page.content_type ?? 'page');
    const path = type ? contentPagePath(page, type) : null;
    if (!path) return [];
    return [{
      id: page.id,
      title: page.title || '(untitled)',
      path: applyTrailingSlash(path, trailingSlash ?? 'always'),
      parent: page.parent ?? null,
      sort_order: page.sort_order ?? null,
      breadcrumb_label: page.breadcrumb_label ?? null,
      status: page.status,
      ...(page.content_type && page.content_type !== 'page' ? { content_type: page.content_type } : {}),
    }];
  }).sort((a, b) => a.title.localeCompare(b.title));
}

const countResolved = (items: ResolvedMenuItem[]): number => items.reduce((total, item) => total + 1 + countResolved(item.children), 0);

export interface MenuCounts {
  /** Items stored in the menu. */
  items: number;
  /** Entries visitors get once published. */
  shown: number;
  /** Top-level pages "Add new top-level pages automatically" adds. */
  automatic: number;
  /** Stored items that show nothing: their page is missing or not published. */
  hidden: number;
}

export function menuCounts(menu: Menu, pages: MenuPage[], renderVersion?: unknown, taxonomies?: TaxonomyIndex): MenuCounts {
  const resolved = resolveMenu(menu, pages, '', { renderVersion, taxonomies });
  const withoutAutomatic = menu.auto_add_pages ? resolveMenu({ ...menu, auto_add_pages: false }, pages, '', { renderVersion, taxonomies }) : resolved;
  const shown = countResolved(resolved.items);
  return {
    items: countItems(menu.items),
    shown,
    automatic: shown - countResolved(withoutAutomatic.items),
    hidden: resolved.warnings.length,
  };
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * The Items column of the Menus list: the number visitors see first, then
 * what makes it differ from the stored items.
 */
export function menuCountText(counts: MenuCounts): { main: string; detail: string | null } {
  if (!counts.automatic && !counts.hidden && counts.shown === counts.items) return { main: plural(counts.items, 'item', 'items'), detail: null };
  const parts = [
    plural(counts.items, 'item', 'items') + ' in the menu',
    counts.automatic ? `${plural(counts.automatic, 'page', 'pages')} added automatically` : null,
    counts.hidden ? `${counts.hidden} not shown until ${counts.hidden === 1 ? 'its page is' : 'their pages are'} published` : null,
  ].filter(Boolean);
  return { main: `${plural(counts.shown, 'entry', 'entries')} on the site`, detail: parts.join(' · ') };
}

/** A menu's last change as a date in the site's date format, language and time zone. */
export function menuUpdatedDate(updatedAt: string | undefined, settings: { date_format?: unknown; language?: unknown; time_zone?: unknown } | null | undefined): string {
  if (!updatedAt) return '—';
  const at = new Date(updatedAt);
  if (Number.isNaN(at.getTime())) return '—';
  return formatDisplayDate(localDate(at, siteTimeZone(settings ?? undefined)).date, settings?.language ?? 'en', settings?.date_format);
}
