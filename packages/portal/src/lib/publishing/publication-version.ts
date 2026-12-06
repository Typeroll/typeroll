import { assertContentExportable } from './content-preflight';
import { MAIN_VERSION_ID, paths, withConventionalRootHome } from '@typeroll/shared';
import type { SiteVersion } from '@typeroll/shared';
import { getStore } from '../datastore';
import { vstore } from '../version-store';
import { publicationLiveContent } from './publication-snippets';

/** Resolve branch inheritance before freezing content; this internal result is not a public export. */
export async function resolvePublicationVersion(orgId: string, siteId: string, versionId: string) {
  const resolved = await readPublicationVersion(orgId, siteId, versionId, async resolved => resolved);
  // Live snippets live outside the versions: read after the snapshot, with where their live files are.
  return { ...resolved, ...await publicationLiveContent(orgId, siteId) };
}

/** A pure projection of consistent version content. Only previews opt into
 * validated reuse; publications always capture a fresh snapshot. */
export async function readPublicationVersion<T>(orgId: string, siteId: string, versionId: string,
  project: (resolved: Awaited<ReturnType<typeof resolveVersion>>) => Promise<T>, cacheKey?: string): Promise<T> {
  const store = getStore();
  if (!store.readSnapshot) throw new Error('Publication requires a consistent datastore snapshot');
  const root = `${paths.site(orgId, siteId)}/versions`;
  const work = async () => project(await resolveVersion(orgId, siteId, versionId));
  return cacheKey && store.readSnapshotCached
    ? store.readSnapshotCached(root, JSON.stringify([versionId, cacheKey]), work)
    : store.readSnapshot(root, work);
}

async function resolveVersion(orgId: string, siteId: string, versionId: string) {
  const store = getStore();
  const seen = new Set<string>();
  let current = versionId;
  // Do not silently publish main after a selected branch or its base disappeared.
  while (current !== MAIN_VERSION_ID) {
    if (!/^[a-z0-9][a-z0-9-]{0,127}$/.test(current) || seen.has(current) || seen.size >= 50) {
      throw new Error('Invalid publication version chain');
    }
    seen.add(current);
    const version = await store.getDoc<SiteVersion>(paths.version(orgId, siteId, current));
    if (!version || version.kind !== 'branch') throw new Error('Publication version no longer exists');
    current = version.base_version_id ?? MAIN_VERSION_ID;
  }
  const [settings, pages, partials, menus, siteFields, blockTypes, pageTemplates, redirects, contentTypes] = await Promise.all([
    vstore.settings(orgId, siteId, versionId),
    vstore.pages(orgId, siteId, versionId),
    vstore.partials(orgId, siteId, versionId),
    vstore.menus(orgId, siteId, versionId),
    vstore.siteFields(orgId, siteId, versionId),
    vstore.blockTypes(orgId, siteId, versionId),
    vstore.pageTemplates(orgId, siteId, versionId),
    vstore.redirects(orgId, siteId, versionId),
    vstore.contentTypes(orgId, siteId, versionId),
  ]);
  // A site seeded before Core 0.3.95 keeps its Home at slug "home" without a
  // path, so it routed to /home while its header, footer, 404 page and every
  // breadcrumb point at "/". When no page owns "/", the frozen publication
  // serves that Home there (shared page-content-model.ts conventionalRootHome);
  // such a publication failed validation before, so no working site changes.
  const rooted = withConventionalRootHome(pages, contentTypes).pages;
  const resolved = { versionId, settings, pages: rooted, partials, menus, siteFields, blockTypes, pageTemplates, redirects, contentTypes };
  assertContentExportable(resolved);
  return resolved;
}
