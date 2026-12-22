// What an app that writes live files is sent: the saved records visitors may
// see now, never a working copy, a draft, a record in review, an unlisted one
// or a field the site does not show.

import { applyTrailingSlash, contentPagePath, MAIN_VERSION_ID, paths, publicContentPage, refFields, refIds, siteTimeZone, type ContentType, type Page } from '@typeroll/shared';
import { getStore } from '../datastore';
import { appContentType, EPOCH, recordsOfTypes } from '../app-records/load';
import { versionPublication } from '../publishing/site-preview';
import { fingerprint } from '../publishing/impact';
import { readSnapshotFields, type SnapshotReference } from '../publishing/publication-snapshot';
import { publishedPageIds } from '../published-pages';
import { savedAt } from '../record-version';
import { fallBack } from '../runtime/error-log';
import { vstore } from '../version-store';
import type { AppSiteContext, LiveFilesContent } from './contract';

type Publication = SnapshotReference & { snapshot_job_id?: string; website_host?: string };

/** The site as an app needs it. `live_base_url` is where Core puts the returned files. */
export async function appSiteContext(orgId: string, siteId: string, liveBaseUrl: string | null): Promise<AppSiteContext> {
  const [settings, publication] = await Promise.all([vstore.settings(orgId, siteId, MAIN_VERSION_ID), versionPublication<Publication>(orgId, siteId, MAIN_VERSION_ID)]);
  return { url: publication?.website_host ? `https://${publication.website_host}` : null, live_base_url: liveBaseUrl,
    time_zone: siteTimeZone(settings ?? undefined), language: typeof settings?.language === 'string' && settings.language ? settings.language : 'en' };
}

/**
 * The address of a record's page as visitors reach it now. A page that was
 * saved after the publication has the address it was published with only
 * while nothing its address is made of changed since.
 */
async function liveAddresses(orgId: string, siteId: string, siteUrl: string | null): Promise<(page: Page, type: ContentType) => Promise<string | null>> {
  if (!siteUrl) return async () => null;
  const [published, version, settings, publication] = await Promise.all([
    publishedPageIds(orgId, siteId, MAIN_VERSION_ID).catch(fallBack('app-files/publishedPageIds', null)),
    getStore().getDoc<{ last_deployed_at?: string; last_deployed_content_at?: string }>(paths.version(orgId, siteId, MAIN_VERSION_ID)),
    vstore.settings(orgId, siteId, MAIN_VERSION_ID), versionPublication<Publication>(orgId, siteId, MAIN_VERSION_ID),
  ]);
  const cutoff = version?.last_deployed_content_at ?? version?.last_deployed_at ?? '';
  let entries: Promise<Map<string, Record<string, string>>> | null = null;
  const frozen = () => entries ??= (async () => {
    const fields = publication?.snapshot_job_id ? await readSnapshotFields({ orgId, siteId, jobId: publication.snapshot_job_id }, publication, ['source_impact_snapshot']).catch(fallBack('app-files/readSnapshotFields', null)) : null;
    return new Map(((fields?.source_impact_snapshot?.entries ?? []) as Array<{ kind: string; id: string; fields?: Record<string, string> }>).filter(entry => entry.kind === 'page').map(entry => [entry.id, entry.fields ?? {}]));
  })();
  return async (page, type) => {
    const path = published?.has(page.id) ? contentPagePath(page, type) : null;
    if (!path) return null;
    if (!(savedAt(page) <= cutoff)) {
      const before = (await frozen()).get(page.id), same = (name: 'slug' | 'path' | 'own_page' | 'fields') => before?.[name] === (page[name] === undefined ? undefined : fingerprint(page[name]));
      const slugOnly = !/\{(?!slug\})/.test(type.route_template ?? '');
      if (!before || !same('slug') || !same('path') || !same('own_page') || !(page.path || slugOnly || same('fields'))) return null;
    }
    return `${siteUrl}${applyTrailingSlash(path, settings?.trailing_slash ?? 'always')}`;
  };
}

/** The visible records of `named` types and those they refer to. `saved` holds the stored documents, for what the files show of them. */
export async function visibleRecords(orgId: string, siteId: string, named: readonly ContentType[], contentTypes: readonly ContentType[], siteUrl: string | null): Promise<{ content: LiveFilesContent; saved: Map<string, Page>; types: string[] }> {
  const byId = new Map(contentTypes.map(type => [type.id, type]));
  const saved = new Map((await recordsOfTypes(orgId, siteId, named, { published: true })).sort((a, b) => a.id < b.id ? -1 : 1).map(page => [page.id, page]));
  const typeOf = (page: Page) => byId.get(page.content_type ?? 'page');
  const wanted = new Set<string>(), referenced = new Set<string>();
  for (const page of saved.values()) for (const { field, target } of refFields({ fields: typeOf(page)!.fields.filter(field => field.rendered !== false) })) {
    if (target) referenced.add(target);
    for (const id of refIds(page.fields?.[field.name])) if (!saved.has(id)) wanted.add(id);
  }
  for (const page of await vstore.pagesById(orgId, siteId, MAIN_VERSION_ID, [...wanted].sort())) if (page.status === 'published' && typeOf(page)) saved.set(page.id, page);
  const address = await liveAddresses(orgId, siteId, siteUrl);
  const pages: LiveFilesContent['pages'] = [];
  for (const page of saved.values()) {
    const type = typeOf(page)!, shown = publicContentPage(page, type);
    referenced.add(type.id);
    pages.push({ id: page.id, content_type: type.id, status: 'published', title: page.title, fields: shown.fields ?? {}, page_url: await address(page, type), updated_at: savedAt(page) || EPOCH });
  }
  const types = [...new Set([...named.map(type => type.id), ...referenced])].sort();
  return { content: { pages, content_types: contentTypes.filter(type => types.includes(type.id)).map(type => appContentType(type, { publicOnly: true })) }, saved, types };
}
