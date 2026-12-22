import { contentPagePath, DEFAULT_CONTENT_TYPE, comparePageValues, pageSort, pageContentValues, type ContentType, type Page, type Site, type SiteVersion } from '@typeroll/shared';
import { pageLiveUrl } from './site-urls';
import { vstore } from './version-store';
import { pageVisibilities } from './page-visibility';
import type { Visibility } from './visibility';
import { pageAddressInfo, type PageAddressSource } from './page-address';

export interface ContentPageRow {
  id: string; title: string; path: string; content_type: string; content_type_label: string;
  sort_order?: number | null; live_url: string | null;
  content_mode: string; status: Page['status']; updated_at?: string; editor_path: string; preview_path: string;
  /** What the person can change about the address (lib/page-address.ts). */
  slug: string; explicit_path: string | null; address_source: PageAddressSource; address_pattern?: string;
  route_template: string; date_published: string | null;
  /** What visitors see of it now (lib/page-visibility.ts), when the list asks for it. */
  visibility: Visibility | null;
}
export async function listContentPages(orgId: string, siteId: string, versionId: string, publication?: { site: Site; version: SiteVersion | null }): Promise<ContentPageRow[]> {
  const [pages, types] = await Promise.all([vstore.pageSummaries(orgId, siteId, versionId), vstore.contentTypes(orgId, siteId, versionId)]);
  const byId = new Map<string, ContentType>([[DEFAULT_CONTENT_TYPE.id, DEFAULT_CONTENT_TYPE], ...types.map(type => [type.id, type] as [string, ContentType])]);
  pages.sort((a, b) => {
    const aType = a.content_type ?? 'page', bType = b.content_type ?? 'page';
    return aType.localeCompare(bType) || comparePageValues(pageContentValues(a), pageContentValues(b), pageSort(byId.get(aType)));
  });
  const visibilities = publication ? await pageVisibilities({ orgId, siteId, versionId }, pages, types) : null;
  return pages.map(page => {
    const type = byId.get(page.content_type ?? 'page');
    const path = type ? contentPagePath(page, type) : null;
    const address = type ? pageAddressInfo(page, type) : { address: null, source: 'none' as const };
    return { id: page.id, title: page.title, path: path ?? '', content_type: page.content_type ?? 'page',
      slug: page.slug ?? '', explicit_path: page.path || null, address_source: address.source, address_pattern: address.pattern,
      route_template: type?.route_template ?? '', date_published: page.date_published ?? null,
      content_type_label: type?.label_singular ?? 'Unknown type', content_mode: page.content_mode,
      live_url: publication && path ? pageLiveUrl(publication.site, publication.version, { ...page, path }) : null,
      visibility: visibilities?.get(page.id) ?? null, status: page.status, sort_order: page.sort_order, updated_at: page.date_updated,
      editor_path: `/app/sites/${siteId}/pages/${encodeURIComponent(page.id)}`,
      preview_path: path ? `/api/sites/${siteId}/preview/browse${path}` : '',
    };
  });
}
