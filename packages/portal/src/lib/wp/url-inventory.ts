import { contentPagePath, DEFAULT_CONTENT_TYPE } from '@typeroll/shared';
// URL inventory + coverage analysis.
//
// The inventory tracks every URL the old WordPress site had. The migration
// builds it from multiple sources (sitemap, REST, helper plugin, internal
// links from imported pages). The customer reviews the inventory before
// switching DNS to make sure every URL is either migrated or redirected.
//
// Status is COMPUTED at read time from:
//   - current target-site published pages (by slug match)
//   - current redirect rules (by from_path match)
//   - the inventory entry's `excluded` flag
// so it never goes stale.

import { paths, MAIN_VERSION_ID, isRedirectPattern, isQueryRedirect, matchRedirect, sortRedirectsForEmit, buildCoreBlockRegistry, composePageWithTemplate, findPaginatedListing, findCategoryListing, categoryValues, planCategoryRoutes, createPageSource, siteTaxonomies, globalBlockSourceFromPartials, inlineGlobalBlocks, resolveRenderVersion, CATEGORY_PAGES_RENDER_VERSION, COMPOSED_LIST_PAGES_RENDER_VERSION, pageContentValues, siteContext } from '@typeroll/shared';
import { vstore } from '../version-store';
import type {
  ContentType,
  MigrationUrl,
  Page,
  Redirect,
} from '@typeroll/shared';
import type { ReadWriteStore } from '../datastore';

export type UrlStatus = 'migrated' | 'redirected' | 'excluded' | 'unhandled' | 'matched_draft';

export interface AnalyzedUrl extends MigrationUrl {
  status: UrlStatus;
  /** When status is migrated or redirected, where the URL resolves on the new site. */
  target?: string;
  matched_page_id?: string;
  /**
   * Set when the build itself produces the URL rather than a Page: archive
   * pagination of a Page with a paginated listing (`/blog/page/2`), a
   * category page of a list with category pages (render version 37,
   * `/news/topic/events`, `/news/topic/events/page/2`), or a file every
   * publication writes (`/favicon.ico`, `/robots.txt`, …). Such a URL counts
   * as migrated; deployed URL parity still verifies it answers.
   */
  generated?: 'archive_pagination' | 'category_page' | 'site_file';
  /** For `generated: "category_page"`: the list Page whose list generates it. */
  category_list_page_id?: string;
}

/** Files every publication writes at the site root (site-template pages and site icons). */
export const GENERATED_SITE_FILES: ReadonlySet<string> = new Set([
  '/favicon.ico', '/robots.txt', '/sitemap.xml', '/sitemap-images.xml', '/llms.txt', '/llms-full.txt',
]);
const ARCHIVE_PAGE = /^(.*?)\/page\/(\d+)$/;

export interface CoverageSummary {
  total: number;
  migrated: number;
  redirected: number;
  excluded: number;
  unhandled: number;
  matched_draft: number;
}

// ─── Mutation: add a URL to the inventory (or merge sources) ─────────────

/**
 * Idempotently add an old-site URL to the inventory. If it already exists,
 * merge the source label into the existing entry.
 */
export async function addInventoryUrl(
  store: ReadWriteStore,
  orgId: string,
  siteId: string,
  args: {
    path: string;
    full_url: string;
    source: string;
    gsc_clicks?: number;
    gsc_impressions?: number;
    notes?: string;
    excluded?: boolean;
  }
): Promise<void> {
  const normalizedPath = normalizePath(args.path);
  const observedPath = observedPathFrom(args.full_url) ?? observedPathFrom(args.path) ?? normalizedPath;
  const id = makeUrlId(normalizedPath);
  const docPath = paths.migrationUrl(orgId, siteId, id);
  const existing = await store.getDoc<MigrationUrl>(docPath);

  if (existing) {
    const sources = mergeSources(existing.sources, args.source);
    const observedPaths = mergeObservedPaths(existing, observedPath);
    const patch: Partial<MigrationUrl> = {};
    if (sources.length !== existing.sources.length) patch.sources = sources;
    if (!sameStrings(observedPaths, existing.observed_paths)) patch.observed_paths = observedPaths;
    if (args.gsc_clicks !== undefined && args.gsc_clicks !== existing.gsc_clicks) {
      patch.gsc_clicks = args.gsc_clicks;
    }
    if (args.gsc_impressions !== undefined && args.gsc_impressions !== existing.gsc_impressions) {
      patch.gsc_impressions = args.gsc_impressions;
    }
    if (args.notes !== undefined && args.notes !== existing.notes) patch.notes = args.notes;
    if (args.excluded !== undefined && args.excluded !== existing.excluded) patch.excluded = args.excluded;
    if (Object.keys(patch).length) await store.updateDoc(docPath, patch);
    return;
  }

  const doc: Omit<MigrationUrl, 'id'> = {
    path: normalizedPath,
    full_url: args.full_url,
    observed_paths: [observedPath],
    sources: [args.source],
    gsc_clicks: args.gsc_clicks,
    gsc_impressions: args.gsc_impressions,
    notes: args.notes,
    excluded: args.excluded,
    found_at: new Date().toISOString(),
  };
  await store.setDoc(docPath, doc);
}

/** Record a bare-slug URL that WordPress may invent as a 404 permalink
 * fallback. It is evidence, not a real source URL, so it is explicitly
 * classified and auto-excluded until another inventory source proves it. */
export async function addWordPressBareSlugGuess(
  store: ReadWriteStore,
  orgId: string,
  siteId: string,
  canonicalUrl: string,
  slug: string,
  sourceOrigin: string,
): Promise<boolean> {
  if (!slug) return false;
  const canonicalPath = pathFromUrl(canonicalUrl, sourceOrigin);
  const barePath = `/${slug.replace(/^\/+|\/+$/g, '')}`;
  if (!canonicalPath || canonicalPath === barePath) return false;
  await addInventoryUrl(store, orgId, siteId, {
    path: barePath,
    full_url: `${new URL(sourceOrigin).origin}${barePath}`,
    source: 'wordpress-redirect-guess',
    excluded: true,
    notes: `Auto-excluded WordPress bare-slug guess; canonical source path is ${canonicalPath}.`,
  });
  return true;
}

export interface BulkUrlInput {
  /** Absolute URL (preferred — carries the source origin) or a bare path. */
  url: string;
  source?: string;
  gsc_clicks?: number;
  gsc_impressions?: number;
  notes?: string;
  excluded?: boolean;
}

export interface BulkAddResult {
  added: number;
  merged: number;
  /** Inputs that produced no entry, with the reason. Never silent: an
   *  agent that posts 400 sitemap URLs needs to know which 6 were dropped
   *  and why, or it will believe the inventory is complete when it isn't. */
  rejected: Array<{ url: string; reason: string }>;
}

export interface MigrationUrlPatch {
  excluded?: boolean;
  notes?: string;
  gsc_clicks?: number;
  gsc_impressions?: number;
}

export type InventoryUrlSelection =
  | { ids: string[]; source?: never }
  | { ids?: never; source: string };

export interface BulkUpdateResult {
  matched: number;
  updated: number;
  unchanged: number;
  not_found: string[];
}

/**
 * Apply one migration decision to a whole selection inside the server. This
 * is deliberately one API write even though the datastore still receives one
 * update per document: API rate limiting protects requests, not internal
 * persistence, and callers should not need hundreds of PATCH round trips for
 * one source-wide decision.
 */
export async function updateInventoryUrls(
  store: ReadWriteStore,
  orgId: string,
  siteId: string,
  selection: InventoryUrlSelection,
  patch: MigrationUrlPatch,
): Promise<BulkUpdateResult> {
  let entries: MigrationUrl[] = [];
  const notFound: string[] = [];

  if ('source' in selection && selection.source) {
    const all = await store.listDocs<MigrationUrl>(paths.migrationUrls(orgId, siteId));
    entries = all.filter((entry) => entry.sources.includes(selection.source));
  } else {
    for (const id of selection.ids ?? []) {
      const entry = await store.getDoc<MigrationUrl>(paths.migrationUrl(orgId, siteId, id));
      if (entry) entries.push(entry);
      else notFound.push(id);
    }
  }

  let updated = 0;
  let unchanged = 0;
  const concurrency = 12;
  let cursor = 0;
  const worker = async (): Promise<void> => {
    for (;;) {
      const index = cursor++;
      const entry = entries[index];
      if (!entry) return;
      const changed = Object.entries(patch).some(
        ([key, value]) => (entry as unknown as Record<string, unknown>)[key] !== value,
      );
      if (!changed) {
        unchanged++;
        continue;
      }
      await store.updateDoc(paths.migrationUrl(orgId, siteId, entry.id), patch);
      updated++;
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, entries.length) }, worker));

  return {
    matched: entries.length,
    updated,
    unchanged,
    not_found: notFound,
  };
}

/**
 * Bulk-add URLs to the inventory. This is what makes the inventory usable
 * outside the WordPress migration workflow — an agent walking a sitemap, a
 * CSV of GSC exports, or a crawl of any legacy CMS posts its findings here
 * and then reads coverage back from `analyzeCoverage`.
 *
 * A bare path is accepted as-is; an absolute URL is reduced to its path and
 * kept whole in `full_url`. `source_origin`, when given, additionally
 * rejects absolute URLs from a different origin — the guard that stops a
 * ten-domain multisite migration from pouring domain B's URLs into domain
 * A's inventory (they'd collide on `/kontakt` and read as covered).
 */
export async function addInventoryUrls(
  store: ReadWriteStore,
  orgId: string,
  siteId: string,
  urls: BulkUrlInput[],
  opts: { defaultSource?: string; sourceOrigin?: string } = {},
): Promise<BulkAddResult> {
  const result: BulkAddResult = { added: 0, merged: 0, rejected: [] };
  const defaultSource = opts.defaultSource || 'import';
  for (const input of urls) {
    const raw = typeof input?.url === 'string' ? input.url.trim() : '';
    if (!raw) {
      result.rejected.push({ url: String(input?.url ?? ''), reason: 'empty url' });
      continue;
    }
    let path: string | null;
    let fullUrl = raw;
    if (raw.startsWith('/')) {
      path = normalizePath(raw);
      if (opts.sourceOrigin) {
        try {
          fullUrl = new URL(path, opts.sourceOrigin).toString();
        } catch {
          /* keep the bare path as full_url */
        }
      }
    } else if (opts.sourceOrigin) {
      path = pathFromUrl(raw, opts.sourceOrigin);
      if (!path) {
        result.rejected.push({ url: raw, reason: 'different origin than source_origin' });
        continue;
      }
    } else {
      try {
        const u = new URL(raw);
        path = normalizePath(u.pathname + (u.search || ''));
      } catch {
        result.rejected.push({ url: raw, reason: 'not a path or absolute URL' });
        continue;
      }
    }

    const id = makeUrlId(path);
    const existed = await store.getDoc<MigrationUrl>(paths.migrationUrl(orgId, siteId, id));
    await addInventoryUrl(store, orgId, siteId, {
      path,
      full_url: fullUrl,
      source: input.source || defaultSource,
      gsc_clicks: input.gsc_clicks,
      gsc_impressions: input.gsc_impressions,
      notes: input.notes,
      excluded: input.excluded,
    });
    if (existed) result.merged++;
    else result.added++;
  }
  return result;
}

/** Coerce an absolute or relative URL onto a relative path against `sourceOrigin`. */
export function pathFromUrl(url: string, sourceOrigin: string): string | null {
  try {
    if (url.startsWith('/')) return normalizePath(url);
    const u = new URL(url);
    const o = new URL(sourceOrigin);
    if (u.origin !== o.origin) return null;
    return normalizePath(u.pathname + (u.search || ''));
  } catch {
    return null;
  }
}

function normalizePath(p: string): string {
  // Trim trailing slash except for root.
  if (p.length > 1 && p.endsWith('/')) p = p.slice(0, -1);
  // Decode common encoded chars so duplicates collapse.
  try {
    return decodeURI(p);
  } catch {
    return p;
  }
}

function observedPathFrom(value: string): string | null {
  try {
    let path: string;
    if (value.startsWith('/')) {
      path = value.split('#', 1)[0];
    } else {
      const url = new URL(value);
      path = `${url.pathname}${url.search}`;
    }
    return decodePath(path);
  } catch {
    return null;
  }
}

function decodePath(path: string): string {
  try {
    return decodeURI(path);
  } catch {
    return path;
  }
}

function mergeObservedPaths(existing: MigrationUrl, add: string): string[] {
  const inferred = existing.observed_paths?.length
    ? existing.observed_paths
    : [observedPathFrom(existing.full_url) ?? existing.path];
  return inferred.includes(add) ? inferred : [...inferred, add];
}

function sameStrings(left: string[], right: string[] | undefined): boolean {
  return Boolean(right) && left.length === right!.length && left.every((value, index) => value === right![index]);
}

export function makeUrlId(path: string): string {
  // Filesystem-safe id. The fixtures store needs this; Firestore tolerates
  // most chars but we keep the convention uniform.
  return (
    path
      .replace(/^\//, '')
      .replace(/[\/\\]/g, '_')
      .replace(/[^a-zA-Z0-9._-]/g, '_')
      .slice(0, 100) || 'root'
  );
}

function mergeSources(existing: string[], add: string): string[] {
  if (existing.includes(add)) return existing;
  return [...existing, add];
}

// ─── Read: analyze coverage on demand ────────────────────────────────────

/**
 * Pull the inventory + the target site's pages + redirects and classify
 * every URL. Pure function over current state — call this on every
 * dashboard load so the data is never stale.
 */
export async function analyzeCoverage(
  store: ReadWriteStore,
  orgId: string,
  siteId: string,
  versionId: string = MAIN_VERSION_ID,
): Promise<{ urls: AnalyzedUrl[]; summary: CoverageSummary }> {
  const [inventory, pages, redirects, collections] = await Promise.all([
    store.listDocs<MigrationUrl>(paths.migrationUrls(orgId, siteId)),
    vstore.pages(orgId, siteId, versionId),
    vstore.redirects(orgId, siteId, versionId),
    vstore.contentTypes(orgId, siteId, versionId),
  ]);

  // Build lookup tables once. Pages are matched on the *resolved* URL
  // (Page.path when set, otherwise "/" + slug) so nested pages opted
  // into via path are classified as migrated, not unhandled. See
  // docs/page-path-plan.md for the field model.
  const types = new Map(collections.map(type => [type.id, type]));
  if (!types.has('page')) types.set('page', DEFAULT_CONTENT_TYPE);
  const pageByUrl = new Map<string, Page>();
  const draftByUrl = new Map<string, Page>();
  for (const p of pages) {
    if (p.status !== 'published' && p.status !== 'unlisted') {
      const type = types.get(p.content_type ?? 'page');
      const path = type ? contentPagePath(p, type) : null;
      if (path) draftByUrl.set(normalizePath(path), p);
      continue;
    }
    const type = types.get(p.content_type ?? 'page');
    const resolvedUrl = type ? contentPagePath(p, type) : null;
    if (!resolvedUrl) continue;
    pageByUrl.set(normalizePath(resolvedUrl), p);
    if (p.old_wp_url) {
      try {
        const u = new URL(p.old_wp_url);
        pageByUrl.set(normalizePath(u.pathname), p);
      } catch {
        /* ignore */
      }
    }
  }


  const redirectByFrom = new Map<string, Redirect>();
  const patternRules: Redirect[] = [];
  for (const r of redirects) {
    if (isRedirectPattern(r.from_path)) patternRules.push(r);
    else redirectByFrom.set(normalizePath(r.from_path), r);
    // `/?p=123` also matches `/?p=123&utm_source=x` and reordered parameters.
    if (isQueryRedirect(r.from_path)) patternRules.push(r);
  }
  // Same order the deploy emits, so the report predicts production rather
  // than a second opinion about it: most specific first, first match wins.
  const orderedPatterns = sortRedirectsForEmit(patternRules);

  // Archive pagination: the build writes `<page>/page/N` for a Page whose
  // blocks (with its template) hold a paginated listing (site-template
  // routes.ts). Read templates and block types only when the inventory holds
  // such a path.
  //
  // Category pages (render version 37): a list with category pages, in the
  // Page, its template or a global block it shows, writes
  // `<page>/<segment>/<value>` and its `/page/N` (site-template routes.ts).
  // Read only when some entry is neither a Page nor redirected.
  //
  // From render version 37 a paginated list inside a custom block type
  // counts too, planned with the instance's props and show-if conditions
  // as routes.ts plans it.
  const paginatedBases = new Set<string>();
  const categoryPages = new Map<string, string>();
  const settings = await vstore.settings(orgId, siteId, versionId);
  const renderVersion = resolveRenderVersion(settings?.render_version);
  const open = inventory.filter(entry => !entry.excluded && !pageByUrl.has(normalizePath(entry.path)) && !redirectByFrom.has(normalizePath(entry.path)));
  const readArchives = open.some(entry => ARCHIVE_PAGE.test(normalizePath(entry.path)));
  const readCategories = renderVersion >= CATEGORY_PAGES_RENDER_VERSION && open.some(entry => !GENERATED_SITE_FILES.has(normalizePath(entry.path)));
  if (readArchives || readCategories) {
    const composedLists = readArchives && renderVersion >= COMPOSED_LIST_PAGES_RENDER_VERSION;
    const [templates, blockTypes, partials, siteFields] = await Promise.all([
      vstore.pageTemplates(orgId, siteId, versionId),
      vstore.blockTypes(orgId, siteId, versionId),
      readCategories ? vstore.partials(orgId, siteId, versionId) : Promise.resolve([]),
      composedLists ? vstore.siteFields(orgId, siteId, versionId) : Promise.resolve(null),
    ]);
    const registry = buildCoreBlockRegistry();
    for (const type of blockTypes) if (type?.id) registry.set(type.id, type);
    const templateBlocks = new Map(templates.filter(template => template.status === 'published').map(template => [template.id, template.blocks ?? []]));
    const globalBlocks = readCategories ? globalBlockSourceFromPartials(partials) : undefined;
    const pageSource = readCategories || composedLists ? createPageSource(collections, pages, settings?.trailing_slash ?? 'always', { taxonomies: siteTaxonomies(settings) }) : undefined;
    const planSite = composedLists ? siteContext(settings as unknown as Record<string, unknown> | null, undefined, siteFields) : undefined;
    for (const [url, page] of pageByUrl) {
      if (page.content_mode !== 'blocks' || !page.blocks?.length) continue;
      const template = page.template ? templateBlocks.get(page.template) : undefined;
      const blocks = template?.length ? composePageWithTemplate(template, page.blocks) : page.blocks;
      if (findPaginatedListing(blocks, registry, renderVersion, composedLists ? { context: { page: pageContentValues(page), site: planSite }, pageSource } : undefined)) paginatedBases.add(url);
      // An old WordPress address (old_wp_url) of the list Page is not where its category pages are written.
      const type = types.get(page.content_type ?? 'page');
      if (!readCategories || !pageSource || !type || normalizePath(contentPagePath(page, type) ?? '') !== url) continue;
      const listing = findCategoryListing(inlineGlobalBlocks(blocks, globalBlocks), registry, renderVersion, page.id, pageSource?.taxonomy);
      if (!listing) continue;
      // Its list page then also has numbered pages (routes.ts plans them for a list in a global block too).
      if (listing.per_page > 0) paginatedBases.add(url);
      const { values } = categoryValues(pageSource(listing.query), listing.settings, pageSource);
      for (const route of planCategoryRoutes(url === '/' ? '' : url.replace(/^\/+/, ''), listing.settings, values, listing.per_page)) {
        const path = normalizePath(`/${route.route}`);
        if (!categoryPages.has(path)) categoryPages.set(path, page.id);
      }
    }
  }
  const generatedKind = (path: string): AnalyzedUrl['generated'] | undefined => {
    if (GENERATED_SITE_FILES.has(path)) return 'site_file';
    const archive = ARCHIVE_PAGE.exec(path);
    if (archive && Number(archive[2]) >= 2 && paginatedBases.has(archive[1] || '/')) return 'archive_pagination';
    if (categoryPages.has(path)) return 'category_page';
    return undefined;
  };

  const urls: AnalyzedUrl[] = inventory.map((entry) => {
    const path = normalizePath(entry.path);
    let status: UrlStatus;
    let target: string | undefined;

    if (entry.excluded) {
      status = 'excluded';
    } else if (pageByUrl.has(path)) {
      status = 'migrated';
      const page = pageByUrl.get(path)!;
      target = contentPagePath(page, types.get(page.content_type ?? 'page')!) ?? undefined;

    } else if (redirectByFrom.has(path)) {
      status = 'redirected';
      target = redirectByFrom.get(path)!.to_path;
    } else {
      // Wildcard rules: one `/category/*` can cover hundreds of inventory
      // entries. Without this they'd all report `unhandled` and the work
      // list would never empty even though the migration is done.
      const hit = matchPatternRule(orderedPatterns, path);
      if (hit) {
        status = 'redirected';
        target = hit;
      } else if (generatedKind(path)) {
        status = 'migrated';
        target = path;
      } else {
        status = draftByUrl.has(path) ? 'matched_draft' : 'unhandled';
        if (status === 'matched_draft') target = path;
      }
    }
    return {
      ...entry,
      observed_paths: entry.observed_paths?.length
        ? entry.observed_paths
        : [observedPathFrom(entry.full_url) ?? entry.path],
      status,
      target,
      ...(status === 'matched_draft' ? { matched_page_id: draftByUrl.get(path)!.id } : {}),
      ...(status === 'migrated' && !pageByUrl.has(path) && generatedKind(path) ? { generated: generatedKind(path) } : {}),
      ...(status === 'migrated' && !pageByUrl.has(path) && generatedKind(path) === 'category_page' ? { category_list_page_id: categoryPages.get(path) } : {}),
    };
  });

  // Sort: unhandled first (most actionable), then by GSC clicks desc.
  urls.sort((a, b) => {
    const sa = statusRank(a.status);
    const sb = statusRank(b.status);
    if (sa !== sb) return sa - sb;
    const ca = a.gsc_clicks ?? 0;
    const cb = b.gsc_clicks ?? 0;
    if (ca !== cb) return cb - ca;
    return a.path.localeCompare(b.path);
  });

  const summary: CoverageSummary = {
    total: urls.length,
    migrated: 0,
    redirected: 0,
    excluded: 0,
    unhandled: 0,
    matched_draft: 0,
  };
  for (const u of urls) {
    summary[u.status]++;
  }

  return { urls, summary };
}

/** First matching pattern rule wins, mirroring Cloudflare's top-down scan. */
function matchPatternRule(rules: Redirect[], path: string): string | null {
  for (const r of rules) {
    const resolved = matchRedirect(r.from_path, r.to_path, path);
    if (resolved !== null) return resolved;
  }
  return null;
}

function statusRank(s: UrlStatus): number {
  switch (s) {
    case 'unhandled':  return 0;
    case 'matched_draft': return 0;
    case 'redirected': return 1;
    case 'migrated':   return 2;
    case 'excluded':   return 3;
  }
}
