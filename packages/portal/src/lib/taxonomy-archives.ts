// Which list Page makes each taxonomy's term archive pages, as the build
// plans them (site-template routes.ts): the first published or unlisted Page
// whose list (in the Page, its template or a global block it shows) has a
// category field linked to the taxonomy. The portal uses it to guard
// unlinking that field, to redirect a deleted term's archive address to the
// list Page and to serve term archives in the site preview.
import {
  buildCoreBlockRegistry, composePageWithTemplate, contentPagePath, createPageSource, findCategoryListing, globalBlockSourceFromPartials, inlineGlobalBlocks,
  resolveRenderVersion, siteTaxonomies, DEFAULT_CONTENT_TYPE, CATEGORY_PAGES_RENDER_VERSION,
  type CategoryListing, type ContentType, type Page, type PageTemplate, type Partial as PartialDoc, type SiteSettings, type BlockType,
} from '@typeroll/shared';
import { vstore } from './version-store';

export interface TaxonomyArchiveHost {
  page: Page;
  /** The list Page's address. */
  path: string;
  /** The list's (first) content type and the category field that names the taxonomy. */
  content_type: string;
  field: string;
  listing: CategoryListing;
}

export interface ArchiveHostInput {
  pages: Page[];
  types: ContentType[];
  templates: PageTemplate[];
  partials: PartialDoc[];
  blockTypes: BlockType[];
  settings: SiteSettings | null | undefined;
  /** Overrides the site's render version (a preview at another version). */
  renderVersion?: unknown;
}

/** The hosts of every taxonomy with archive pages, by taxonomy id. */
export function archiveHostsFrom(input: ArchiveHostInput): Map<string, TaxonomyArchiveHost> {
  const hosts = new Map<string, TaxonomyArchiveHost>();
  const renderVersion = resolveRenderVersion(input.renderVersion ?? input.settings?.render_version);
  if (renderVersion < CATEGORY_PAGES_RENDER_VERSION || !siteTaxonomies(input.settings).length) return hosts;
  const registry = buildCoreBlockRegistry();
  for (const type of input.blockTypes) if (type?.id) registry.set(type.id, type);
  const globalBlocks = globalBlockSourceFromPartials(input.partials.filter(partial => partial.kind === 'free'));
  const taxonomies = createPageSource(input.types, input.pages, input.settings?.trailing_slash ?? 'always', { taxonomies: siteTaxonomies(input.settings) }).taxonomy;
  const types = new Map<string, ContentType>([[DEFAULT_CONTENT_TYPE.id, DEFAULT_CONTENT_TYPE], ...input.types.map(type => [type.id, type] as const)]);
  for (const page of input.pages) {
    if ((page.status !== 'published' && page.status !== 'unlisted') || page.content_mode !== 'blocks' || !page.blocks?.length) continue;
    const type = types.get(page.content_type ?? 'page');
    const templateId = page.template || type?.template;
    const template = templateId ? input.templates.find(candidate => candidate.id === templateId) : undefined;
    const blocks = inlineGlobalBlocks(template?.blocks?.length ? composePageWithTemplate(template.blocks, page.blocks) : page.blocks, globalBlocks);
    const listing = findCategoryListing(blocks, registry, renderVersion, page.id, taxonomies);
    const taxonomy = listing?.settings.taxonomy;
    if (!listing || !taxonomy || hosts.has(taxonomy.id)) continue;
    const path = type ? contentPagePath(page, type) : null;
    if (path === null) continue;
    hosts.set(taxonomy.id, { page, path, content_type: listing.query.content_type ?? '', field: listing.settings.field, listing });
  }
  return hosts;
}

/** The hosts of the version's taxonomies, read from the store. */
export async function taxonomyArchiveHosts(ctx: { orgId: string; siteId: string; versionId: string }): Promise<Map<string, TaxonomyArchiveHost>> {
  const { orgId, siteId, versionId } = ctx;
  const [pages, types, templates, partials, blockTypes, settings] = await Promise.all([
    vstore.pages(orgId, siteId, versionId), vstore.contentTypes(orgId, siteId, versionId), vstore.pageTemplates(orgId, siteId, versionId),
    vstore.partials(orgId, siteId, versionId), vstore.blockTypes(orgId, siteId, versionId), vstore.settings(orgId, siteId, versionId),
  ]);
  return archiveHostsFrom({ pages, types, templates, partials, blockTypes, settings });
}
