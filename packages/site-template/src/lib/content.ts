import { trackedPageSource, trackedBacklinks, trackedMenuPages, trackedSiteFields, trackedSnippets, trackedMediaLookup } from './publication-dependencies.mjs';
import { shareRecordLists, SHARED_LIST_MIN_PAGES, buildMediaLookup, createPageSource, DEFAULT_CONTENT_TYPE, siteTaxonomies, menuPagesFromSource, pagesForMenus, resolveContentPage, publicContentPage, siteFieldValues, liveBaseUrlOf, siteTimeZone, snippetFile, snippetReceipt, snippetSourceFrom, type MenuPage, type Snippet, type SnippetFile, type SnippetSource, type MenuSource, type SiteFieldGroup, type SiteFields } from '@typeroll/shared';
// Build-time content fetching. All functions resolve the org+site IDs from
// env vars so call sites don't need to thread them through.

import { applyTrailingSlash, paths, MAIN_VERSION_ID } from '@typeroll/shared';
import type {
  Block,
  BlockType,
  ContentType,
  FacetRoute,
  Media,
  Menu,
  Page,
  PageTemplate,
  Partial as PartialDoc,
  Redirect,
  SiteSettings,
  SiteVersion,
} from '@typeroll/shared';
import { defaultSiteSettings, resolveAuthoredVariables } from '@typeroll/shared';
import { getStore } from './datastore.js';

// Frozen publication builds pass the year captured before media preparation.
const publicationYear = Number(process.env.TYPEROLL_BUILD_YEAR ?? new Date().getUTCFullYear());
/** When the publication was frozen; live files from before it are older than the page (live-list.ts). Not an input of the render cache: a reused page keeps its own. */
export function getPublishedAt(): string | undefined { return process.env.TYPEROLL_PUBLISHED_AT || undefined; }
export function getBuildYear(): number { return import.meta.env.PROD ? publicationYear : new Date().getUTCFullYear(); }
// One moment per build for date-dependent site fields (today's opening hours);
// TYPEROLL_BUILD_TIME pins it. The browser refreshes them after the build.
const buildTime = Date.parse(process.env.TYPEROLL_BUILD_TIME ?? '');
const buildNow = new Date(Number.isFinite(buildTime) ? buildTime : Date.now());
export function getBuildNow(): Date { return import.meta.env.PROD ? buildNow : new Date(); }

function ids() {
  const orgId = process.env.TYPEROLL_ORG_ID || 'default';
  const siteId = process.env.TYPEROLL_SITE_ID || 'default';
  const versionId = process.env.TYPEROLL_VERSION_ID || MAIN_VERSION_ID;
  return { orgId, siteId, versionId };
}

// ---------------------------------------------------------------------------
// Build-time memoization
//
// `astro build` renders every route in ONE process against a fixtures snapshot
// that materializeFixtures wrote before the build started and nobody touches
// while it runs. A loader's result is therefore invariant for the whole build,
// and re-reading is pure waste.
//
// It was a lot of waste. `[...slug].astro`'s per-page frontmatter calls
// `buildBacklinks()` and `buildPageSource()`, and each of those walks
// every collection and loads every item — so every route paid for two full
// dataset loads. That is O(routes × records), i.e. quadratic for a directory
// where the routes ARE the records, and it dominated the per-route cost long
// before sanitisation or block rendering did.
//
// DEV IS DELIBERATELY EXCLUDED. `astro dev` must pick up a fixture edited on
// disk between requests; caching there would serve stale content to someone
// who just saved a file. `import.meta.env.PROD` is true only under
// `astro build`, which is exactly the run where the snapshot is frozen.
const BUILD_CACHE_ENABLED = Boolean(import.meta.env?.PROD);

/** Memoize a no-arg loader for the lifetime of a build. Caches the PROMISE, so
 *  concurrent callers share one read rather than racing to do the same work. */
function buildMemo<T>(load: () => Promise<T>): () => Promise<T> {
  let pending: Promise<T> | null = null;
  return () => {
    if (!BUILD_CACHE_ENABLED) return load();
    // A rejected promise must not stay cached — a transient read failure would
    // otherwise fail every remaining route with the same stale error.
    return (pending ??= load().catch((e) => {
      pending = null;
      throw e;
    }));
  };
}

/** Same, keyed by one string argument. */
function buildMemoKeyed<T>(load: (key: string) => Promise<T>): (key: string) => Promise<T> {
  const cache = new Map<string, Promise<T>>();
  return (key) => {
    if (!BUILD_CACHE_ENABLED) return load(key);
    let pending = cache.get(key);
    if (!pending) {
      pending = load(key).catch((e) => {
        cache.delete(key);
        throw e;
      });
      cache.set(key, pending);
    }
    return pending;
  };
}

/** Drop every build cache. Tests only — a build process never needs this. */
export function _resetBuildCachesForTests(): void {
  getSiteSettings = buildMemo(loadSiteSettings);
  getAppsPublic = buildMemo(loadAppsPublic);
  getDerived = buildMemo(loadDerived);
  getExtensionsPublic = buildMemo(loadExtensionsPublic);
  getAllMedia = buildMemo(loadAllMedia);
  getMediaLookup = buildMemo(loadMediaLookup);
  getPartials = buildMemo(loadPartials);
  getMenus = buildMemo(loadMenus);
  buildMenuPages = buildMemo(loadMenuPages);
  getSiteFields = buildMemo(loadSiteFields);
  buildSiteFields = buildMemo(loadSiteFieldContext);
  getSnippetFiles = buildMemo(loadSnippetFiles);
  getLiveBaseUrl = buildMemo(loadLiveBaseUrl);
  buildSnippetSource = buildMemo(loadSnippetSource);
  getContentTypes = buildMemo(loadContentTypes);
  getPages = buildMemo(loadPages);
  getBlockTypes = buildMemo(loadBlockTypes);
  getBlockRegistry = buildMemo(loadBlockRegistry);
  buildBacklinks = buildMemo(loadBacklinks);
  buildPageSource = buildMemo(loadPageSource);
  getPageTemplate = buildMemoKeyed(loadPageTemplate);
  getPublicPages = buildMemo(() => loadAllPages(false));
  getPublicAndUnlistedPages = buildMemo(() => loadAllPages(true));
}
// ---------------------------------------------------------------------------

let _activeVersion: SiteVersion | null | undefined;
/**
 * Load the SiteVersion doc for the version this build is targeting. Memoised
 * so repeated calls (one per page, basically) don't re-hit the store. Returns
 * null on main when there's no SiteVersion doc materialised yet — callers can
 * treat that as "main, robots_blocked=false".
 */
export async function getActiveVersion(): Promise<SiteVersion | null> {
  if (_activeVersion !== undefined) return _activeVersion;
  const { orgId, siteId, versionId } = ids();
  const doc = await getStore().getDoc<SiteVersion>(paths.version(orgId, siteId, versionId));
  _activeVersion = doc ?? null;
  return _activeVersion;
}

/** True when the active build should be hidden from search engines. */
export async function isVersionRobotsBlocked(): Promise<boolean> {
  const v = await getActiveVersion();
  if (!v) return false; // main with no doc — index normally
  if (v.kind === 'main') return Boolean(v.robots_blocked);
  // Branches default to blocked; an explicit `false` lets a customer opt in.
  return v.robots_blocked !== false;
}

async function loadSiteSettings(): Promise<SiteSettings> {
  const { orgId, siteId, versionId } = ids();
  const settings = await getStore().getDoc<SiteSettings>(paths.settings(orgId, siteId, versionId));
  return settings ?? defaultSiteSettings;
}
export let getSiteSettings = buildMemo(loadSiteSettings);

/**
 * The PUBLIC apps snapshot the deploy materialized (enabled apps + their
 * public config only — never secrets). Read at build time so BaseLayout can
 * inject opt-in beacons (analytics, …). Absent doc → no apps enabled.
 */
async function loadAppsPublic(): Promise<import('@typeroll/shared').SiteApps> {
  const { orgId, siteId } = ids();
  const doc = await getStore().getDoc<import('@typeroll/shared').SiteApps>(paths.apps(orgId, siteId));
  return doc ?? { apps: {} };
}
export let getAppsPublic = buildMemo(loadAppsPublic);

/**
 * Data an installed app derived from this publication's frozen accepted
 * content. Absent means none was derived, which renders as empty listings
 * rather than a failure — a required provider failing already stopped the
 * publication before it could reach here.
 */
async function loadDerived(): Promise<Record<string, Array<Record<string, unknown>>>> {
  const { orgId, siteId } = ids();
  const doc = await getStore().getDoc<{ sources?: Record<string, Array<Record<string, unknown>>> }>(
    paths.derived(orgId, siteId),
  );
  return doc?.sources ?? {};
}
export let getDerived = buildMemo(loadDerived);
export const getDerivedDataUrl = buildMemo(async (): Promise<string> => {
  const { orgId, siteId } = ids();
  const doc = await getStore().getDoc<{ url?: string }>(paths.derived(orgId, siteId));
  return doc?.url ?? '';
});

async function loadExtensionsPublic(): Promise<import('@typeroll/shared').ExtensionRuntimeSnapshot> {
  const { orgId, siteId } = ids();
  const doc = await getStore().getDoc<import('@typeroll/shared').ExtensionRuntimeSnapshot>(
    paths.extensionRuntimeSnapshot(orgId, siteId),
  );
  return doc ?? { runtime_version: '0.35.0', protocol_version: 1, installations: [] };
}
export let getExtensionsPublic = buildMemo(loadExtensionsPublic);

/**
 * Load every Media doc on this site. Used at build time by the SEO/CWV
 * post-pass on rendered HTML — the transform looks up each `<img src>`
 * by CDN URL to pull width/height (CLS prevention) and variants
 * (AVIF/WebP srcset). Share the frozen library read across static routes;
 * development still reloads current media on each request.
 *
 * Media lives per-site (not per-version) so this is version-independent.
 */
async function loadAllMedia(): Promise<Media[]> {
  const { orgId, siteId } = ids();
  return getStore().listDocs<Media>(paths.media(orgId, siteId));
}
export let getAllMedia = buildMemo(loadAllMedia);

/** The pure URL/variant index is immutable within this build, not a route receipt. */
async function loadMediaLookup() {
  return buildMediaLookup(await getAllMedia());
}
export let getMediaLookup = buildMemo(loadMediaLookup);

/**
 * Whether the lists of a template, header or footer are dynamic
 * (shareRecordLists): only on the main version of a site with live files, and
 * only where so many pages share them that building those again is the cost.
 */
async function sharesLists(uses: (page: Page) => boolean): Promise<boolean> {
  return isMainVersion() && await getLiveBaseUrl() !== null
    && (await getPages()).filter(page => page.status === 'published' && uses(page)).length >= SHARED_LIST_MIN_PAGES;
}

async function loadPartials(): Promise<{
  header: PartialDoc | null;
  footer: PartialDoc | null;
  freeBlocks: PartialDoc[];
}> {
  const { orgId, siteId, versionId } = ids();
  const list = await getStore().listDocs<PartialDoc>(paths.partials(orgId, siteId, versionId));
  const shared = await sharesLists(() => true);
  const chrome = async (kind: 'header' | 'footer') => {
    const partial = list.find((p) => p.kind === kind && p.status === 'published') ?? null;
    return partial?.blocks?.length && shared ? { ...partial, blocks: shareRecordLists(partial.blocks, (await getSiteSettings()).render_version) } : partial;
  };
  const header = await chrome('header'), footer = await chrome('footer');
  const freeBlocks = list.filter((p) => p.kind === 'free');
  return { header, footer, freeBlocks };
}
export let getPartials = buildMemo(loadPartials);

/** The version's menus, for Navigation links blocks that show one (render version 15). */
async function loadMenus(): Promise<Menu[]> {
  const { orgId, siteId, versionId } = ids();
  return getStore().listDocs<Menu>(paths.menus(orgId, siteId, versionId));
}
export let getMenus = buildMemo(loadMenus);

/**
 * What menus need from the published pages. Built from an untracked page
 * source and recorded as one `menu_pages` receipt, so a route depends on the
 * fields menus show, of the pages they can show, not on every page record.
 */
async function loadMenuPages(): Promise<() => MenuPage[]> {
  const types = await getContentTypes();
  const pages = await getPages();
  const { trailing_slash: trailingSlash = 'always', render_version: renderVersion } = await getSiteSettings();
  const menus = await getMenus();
  return trackedMenuPages(() => pagesForMenus(menus, menuPagesFromSource(createPageSource(types, pages, trailingSlash)), renderVersion));
}
export let buildMenuPages = buildMemo(loadMenuPages);

/** The menus every render receives; blocks without a menu never read the pages. */
export async function buildMenuSource(): Promise<MenuSource> {
  return { menus: await getMenus(), pages: await buildMenuPages() };
}

/** The version's site fields: definitions and values, one document. */
async function loadSiteFields(): Promise<Pick<SiteFields, 'groups' | 'values'>> {
  const { orgId, siteId, versionId } = ids();
  const doc = await getStore().getDoc<SiteFields>(paths.siteFields(orgId, siteId, versionId));
  return {
    groups: Array.isArray(doc?.groups) ? doc.groups : [],
    values: doc?.values && typeof doc.values === 'object' && !Array.isArray(doc.values) ? doc.values : {},
  };
}
export let getSiteFields = buildMemo(loadSiteFields);

/**
 * What every render receives of the site fields: the values as `site.fields`
 * (recorded as a dependency on the first read) and the definitions, which
 * pick the format of a `core/site_field` block.
 */
async function loadSiteFieldContext(): Promise<{ values: Record<string, unknown>; definitions: SiteFieldGroup[] }> {
  const fields = await getSiteFields();
  return { values: trackedSiteFields(siteFieldValues(fields), () => fields), definitions: fields.groups };
}
export let buildSiteFields = buildMemo(loadSiteFieldContext);

/**
 * The site's live snippets as their public files, with the site's time zone.
 * Snippets are not versioned; a publication freezes the copy it was built
 * from, and the browser fetches the newest from the live base URL.
 */
async function loadSnippetFiles(): Promise<SnippetFile[]> {
  const { orgId, siteId } = ids();
  const zone = siteTimeZone(await getSiteSettings());
  return (await getStore().listDocs<Snippet>(paths.snippets(orgId, siteId))).map(snippet => snippetFile(snippet, zone));
}
export let getSnippetFiles = buildMemo(loadSnippetFiles);

/** Where the site's live files are (`site.live_base_url`), or null: blocks then show the published content only. */
async function loadLiveBaseUrl(): Promise<string | null> {
  const { orgId, siteId } = ids();
  const site = await getStore().getDoc<{ live_base_url?: unknown }>(paths.site(orgId, siteId));
  return liveBaseUrlOf(site?.live_base_url);
}
export let getLiveBaseUrl = buildMemo(loadLiveBaseUrl);

/** Live lists hold the main version's records, so only its pages follow them. */
export function isMainVersion(): boolean {
  return ids().versionId === MAIN_VERSION_ID;
}

/**
 * The snippets every render receives. A route records each snippet it shows
 * (the content as of the build date, its version and, for dated snippets,
 * the date), so only pages that show a changed snippet are built again.
 */
async function loadSnippetSource(): Promise<SnippetSource> {
  const lookup = snippetSourceFrom(await getSnippetFiles());
  return trackedSnippets(lookup, (file: SnippetFile | null | undefined) => snippetReceipt(file, getBuildNow()));
}
export let buildSnippetSource = buildMemo(loadSnippetSource);

async function loadPages(): Promise<Page[]> {
  const { orgId, siteId, versionId } = ids();
  const types = new Map((await getContentTypes()).map(type => [type.id, type]));
  return (await getStore().listDocs<Page>(paths.pages(orgId, siteId, versionId))).map(page => {
    const type = types.get(page.content_type ?? 'page');
    if (!type) throw new Error(`Unknown content type for page ${page.id}`);
    return publicContentPage(page, type);
  });
}
export let getPages = buildMemo(loadPages);

/** Public routes only. Unrouted content remains available to page queries. */
export function getAllPages(opts: { includeUnlisted?: boolean } = {}): Promise<Page[]> {
  return opts.includeUnlisted === false ? getPublicPages() : getPublicAndUnlistedPages();
}
// One array for the whole build: what is worked out per list of pages (order, breadcrumbs) is then worked out once.
let getPublicPages = buildMemo(() => loadAllPages(false));
let getPublicAndUnlistedPages = buildMemo(() => loadAllPages(true));
async function loadAllPages(includeUnlisted: boolean): Promise<Page[]> {
  const types = new Map((await getContentTypes()).map(type => [type.id, type]));
  const claimed = new Map<string, string>();
  return (await getPages()).flatMap(page => {
    if (page.status !== 'published' && !(page.status === 'unlisted' && includeUnlisted)) return [];
    const type = types.get(page.content_type ?? 'page');
    if (!type) throw new Error(`Unknown content type for page ${page.id}: ${page.content_type}`);
    const resolved = resolveContentPage(page, type);
    if (!resolved) return [];
    const key = resolved.path!.replace(/\/+$/, '') || '/';
    if (claimed.has(key)) throw new Error(`Pages ${claimed.get(key)} and ${page.id} both use ${key}`);
    claimed.set(key, page.id);
    return [resolved];
  });
}

export async function getRedirects(): Promise<Redirect[]> {
  const { orgId, siteId, versionId } = ids();
  return getStore().listDocs<Redirect>(paths.redirects(orgId, siteId, versionId));
}

export function isHomePage(page: Pick<Page, 'slug' | 'path'>): boolean {
  if (page.path === '/') return true;
  if (page.path !== undefined && page.path !== '/') return false;
  return page.slug === '' || page.slug === '/' || page.slug === 'home' || page.slug === 'index';
}

/**
 * Live URL for a page. When `path` is set, it's the authoritative URL
 * (the C6 follow-up from autopilot.se — nested paths without abusing
 * slug semantics). Otherwise fall back to "/" + slug (or "/" for the
 * homepage), which preserves every existing page's URL unchanged.
 */
export function urlFor(page: Pick<Page, 'slug' | 'path'>, trailingSlash: SiteSettings['trailing_slash'] = 'always'): string {
  if (isHomePage(page)) return '/';
  const raw =
    typeof page.path === 'string' && page.path.length > 0
      ? page.path
      : page.slug;
  const withLeading = raw.startsWith('/') ? raw : `/${raw}`;
  return applyTrailingSlash(withLeading, trailingSlash ?? 'always');
}

async function loadContentTypes(): Promise<ContentType[]> {
  const { orgId, siteId, versionId } = ids();
  const types = await getStore().listDocs<ContentType>(paths.contentTypes(orgId, siteId, versionId));
  return types.some(type => type.id === 'page') ? types : [DEFAULT_CONTENT_TYPE, ...types];
}
export let getContentTypes = buildMemo(loadContentTypes);

function defaultFacetBlocks(collection: ContentType, title: string, scope: string): Block[] {
  return [
    {
      id: 'facet-section',
      type: 'core/section',
      data: { width: 'wide' },
      children: [
        { id: 'facet-heading', type: 'core/heading', data: { text: title, level: 'h1', size: '2xl' } },
        { id: 'facet-intro', type: 'core/prose', data: { html: `<p>${escapeText(scope)}</p>` } },
        {
          id: 'facet-list',
          type: 'core/page_list',
          // No filter_field/filter_value: the block inherits the page's facet
          // scope from the render context.
          data: { content_type: collection.id, source_type: 'pages' },
        },
      ],
    } as Block,
  ];
}

function escapeText(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * Synthetic Page for a taxonomy route. Titles read as "Rormokare i Goteborg"
 * would need locale-aware joining we don't have, so the label is built from
 * the facet's own `label_singular` plus the value — predictable, and the
 * operator can override the whole shell with a `template`.
 */
export function pageForFacet(collection: ContentType, route: FacetRoute): Page {
  const title = route.filters.map((f) => f.value).join(' · ');
  const scope = route.filters.map((f) => `${f.label_singular}: ${f.value}`).join(', ');
  return {
    id: `facet--${route.path.replace(/[^a-z0-9]+/gi, '-')}`,
    title,
    slug: route.path.replace(/^\/+/, ''),
    content_mode: 'blocks',
    // With a `template` assigned the page's own blocks fill the template's
    // content slot, so an empty tree is right. Without one there'd be
    // nothing on the page at all, so fall back to a heading plus a listing
    // — the listing inherits the facet scope from the render context and
    // needs no per-route configuration.
    blocks: route.template ? [] : defaultFacetBlocks(collection, title, scope),
    status: 'published',
    seo_title: `${title} — ${collection.label_plural}`,
    seo_description: `${collection.label_plural} — ${scope}.`,
    kind: 'page',
    template: route.template,
    html_content: '',
  };
}

/**
 * Load every custom BlockType authored on this site. Merged with the core
 * library at build time so a page that references `user/fancy-card` or
 * `third_party/foo` finds it in the registry. Drafts / unpublished status
 * is irrelevant for block types — every saved type is renderable.
 */
async function loadBlockTypes(): Promise<BlockType[]> {
  const { orgId, siteId, versionId } = ids();
  return getStore().listDocs<BlockType>(paths.blockTypes(orgId, siteId, versionId));
}
export let getBlockTypes = buildMemo(loadBlockTypes);

/**
 * Core block library + every BlockType this site authored or installed,
 * per-site docs winning on collision.
 *
 * Built once per build rather than once per route: `buildCoreBlockRegistry()`
 * constructs ~40 type objects, and the page renderer, the header and the
 * footer each used to build their own copy on every page.
 *
 * The returned Map is SHARED — treat it as read-only. `renderBlocks` only
 * looks types up; a caller that needs to add a type for one route must copy
 * first, or every later route inherits it.
 */
async function loadBlockRegistry(): Promise<Map<string, BlockType>> {
  const { buildCoreBlockRegistry } = await import('@typeroll/shared');
  const registry = buildCoreBlockRegistry();
  for (const bt of await getBlockTypes()) registry.set(bt.id, bt);
  return registry;
}
export let getBlockRegistry = buildMemo(loadBlockRegistry);

/**
 * Rendered + sanitized HTML for a partial, memoized by the partial's own
 * content.
 *
 * Header and Footer are rendered on EVERY route, and both used to re-run the
 * block renderer and sanitize-html each time over byte-identical input. On a
 * 500-route site that is 1000 redundant sanitiser passes.
 *
 * Keyed by content rather than by page, which is what makes per-page variation
 * cheap instead of impossible: two different headers cost two cache entries,
 * not two renders per page. What CANNOT be cached this way is a partial that
 * binds page context — its output genuinely differs per route — so those are
 * detected and rendered normally rather than cached wrong.
 *
 * ⚠️ INVARIANT: the key covers the partial's content and the route kind
 * (`context.route`, for route_overrides), NOT the rest of the caller's context.
 * That is sound only while every caller passes an equivalent non-route-varying
 * context — in practice, a `site` slice built the same way. Both callers go
 * through `siteContext()` for exactly that reason. This is not theoretical: an
 * experiment that made 404.astro and [...slug].astro build `site` differently
 * had the 404's render populate the cache and every other page silently reuse
 * it, which masked the very bug the test was checking for.
 */
const partialHtmlCache = new Map<string, string>();

/**
 * Context namespaces whose values differ from one route to the next. `site.*`
 * is deliberately absent: it is the same for every page in a build, so a
 * header using {{site.name}} stays cacheable.
 */
const ROUTE_VARYING_TOKEN = /\{\{\{?\s*(page|item|content_type|facet|pagination|category)\./;

/**
 * Can this partial's output differ between routes?
 *
 * Conservative on purpose — a false "no" produces one route's header on every
 * page, which is a silent content bug, while a false "yes" only costs a
 * re-render. Two independent reasons a partial can vary:
 *
 *  1. A token binding a route-varying namespace. Easy to see in the source.
 *  2. A BLOCK TYPE that reads context without naming it in a token. This is
 *     the one that would have been missed: a repeater with no filter of its
 *     own inherits the facet scope from the render context, so the same
 *     footer listing renders different items on /ort/goteborg/ and
 *     /ort/uppsala/ while containing no {{facet.*}} anywhere. The template/*
 *     family binds context by definition.
 */
async function isRouteVarying(partial: PartialDoc, freeBlocks: PartialDoc[] = []): Promise<boolean> {
  const source = partial.content_mode === 'blocks' && partial.blocks?.length
    ? JSON.stringify(partial.blocks)
    : partial.html_content ?? '';
  if (ROUTE_VARYING_TOKEN.test(source)) return true;
  if (!(partial.content_mode === 'blocks' && partial.blocks?.length)) return false;

  const { collectUsedBlockTypeIds, globalBlockSourceFromPartials, isMenuNavigation, withGlobalBlockContent } = await import('@typeroll/shared');
  // A menu marks the current page and its parents, so its links differ per
  // route, also inside a global block the partial places.
  const showsMenu = (blocks: Block[]): boolean => blocks.some(block => isMenuNavigation(block)
    || showsMenu(block.children ?? []) || (block.slots ?? []).some(showsMenu));
  if (showsMenu(withGlobalBlockContent(partial.blocks, globalBlockSourceFromPartials(freeBlocks)))) return true;
  const registry = await getBlockRegistry();
  for (const id of collectUsedBlockTypeIds(partial.blocks)) {
    if (id.startsWith('template/')) return true;
    // Follow expand_to: the aliases (collection_list, testimonials, …) are
    // repeaters wearing a different name, and they inherit scope identically.
    let entry = registry.get(id);
    if (!entry) return true; // unknown type — assume the worst
    let hops = 5;
    while (entry?.expand_to && hops-- > 0) {
      const next: BlockType | undefined = registry.get(entry.expand_to.target);
      if (!next) break;
      entry = next;
    }
    if (entry?.container === 'repeater') return true;
  }
  return false;
}

export async function renderPartialHtml(
  partial: PartialDoc,
  context?: import('@typeroll/shared').RenderContext,
  directives?: {
    freeBlocks?: PartialDoc[];
    extensionSource?: (
      blockTypeId: string,
    ) => import('@typeroll/shared').ExtensionIncludeDescriptor | undefined;
    iframeAllowedHosts?: string[];
    /** Which part of the page chrome the partial is: the site logo loads first in the header, lazily in the footer. */
    chrome?: 'header' | 'footer';
  },
): Promise<string | null> {
  const siteFields = await buildSiteFields();
  context = { ...context, site: { fields: siteFields.values, live_base_url: await getLiveBaseUrl(), live_lists: isMainVersion(), live_since: getPublishedAt(), ...context?.site, current_year: getBuildYear() } };
  const { expandExtensionIncludes, expandIncludes, renderBlocks } = await import('@typeroll/shared');
  const { recordClockOutput } = await import('./publication-dependencies.mjs');
  const { sanitizeBody } = await import('./sanitize.js');

  // Expand HTML directives before selecting the cache key. The 404 route is
  // generated before ordinary pages and historically called this helper
  // without directive resolvers, which cached raw <x-extension> markup under
  // the same key later used by fully configured page renders.
  const expandedHtml = partial.html_content
    ? (() => {
        const withIncludes = directives?.freeBlocks
          ? expandIncludes(partial.html_content!, directives.freeBlocks)
          : partial.html_content!;
        return directives?.extensionSource
          ? expandExtensionIncludes(withIncludes, directives.extensionSource)
          : withIncludes;
      })()
    : '';

  // Header and footer images get the same variants, dimensions and sizes as
  // body images, without taking the body's leading image slot.
  const optimise = async (html: string | null) => {
    if (!html) return html;
    const { resolveRenderVersion, transformBodyForSeo } = await import('@typeroll/shared');
    return transformBodyForSeo(html, trackedMediaLookup(await getMediaLookup()), { leadingImage: false, chrome: directives?.chrome,
      sizesRenderVersion: resolveRenderVersion((await getSiteSettings()).render_version) });
  };
  const render = async (): Promise<string | null> => optimise(await renderUnoptimised());
  const renderUnoptimised = async (): Promise<string | null> => {
    if (partial.content_mode === 'blocks' && partial.blocks?.length) {
      // The MERGED registry — core plus this site's own BlockTypes. Partials
      // used to render against the core library alone, so a custom or
      // app-provided block in a header (the directory app's form blocks, for
      // one) silently rendered as nothing on the live site while the portal's
      // preview, which has always used the merged registry, showed it working.
      //
      // Context + pageSource for the same reason: render-preview.ts
      // passes both to partials, so without them a header bound to
      // {{site.name}} or a footer listing recent posts previewed correctly
      // and shipped empty.
      const { resolveRenderVersion, globalBlockSourceFromPartials } = await import('@typeroll/shared');
      return sanitizeBody(renderBlocks(partial.blocks, {
        provenance: true,
        globalBlockSource: directives?.freeBlocks ? globalBlockSourceFromPartials(directives.freeBlocks) : undefined,
        renderVersion: resolveRenderVersion((await getSiteSettings()).render_version),
        registry: await getBlockRegistry(),
        context,
        pageSource: await buildPageSource(),
        menuSource: await buildMenuSource(),
        siteFieldDefinitions: siteFields.definitions,
        snippetSource: await buildSnippetSource(),
        now: getBuildNow(),
        onClockOutput: recordClockOutput,
        onMissingType: (typeId) => {
          throw new Error(`Cannot build partial with missing block type: ${typeId}`);
        },
      }), directives?.iframeAllowedHosts);
    }
    if (expandedHtml) {
      // Authored HTML: {{site.current_year}}, and from render version 15 {{site.name}} and {{site.fields.*}} (frozen values).
      const { resolveRenderVersion } = await import('@typeroll/shared');
      return sanitizeBody(resolveAuthoredVariables(expandedHtml, {
        year: getBuildYear(), renderVersion: resolveRenderVersion((await getSiteSettings()).render_version),
        siteName: context?.site?.name, fields: context?.site?.fields as Record<string, unknown> | undefined,
      }), directives?.iframeAllowedHosts);
    }
    return null;
  };

  // A render-cache receipt must capture this route's actual reads, including
  // custom templates and aliases in shared partials. Reusing HTML here would
  // silently omit the later route's dependencies from its receipt.
  if (process.env.TYPEROLL_RENDER_CACHE_WORK || !BUILD_CACHE_ENABLED || await isRouteVarying(partial, directives?.freeBlocks)) return render();

  // A block's route_overrides render the same partial differently by route
  // kind (home, item, page, facet), so the route kind is part of the key: at
  // most one render per kind, never one route's header on another kind's page.
  // Covers overrides inside the global blocks the partial places as well.
  const key = partial.content_mode === 'blocks' && partial.blocks?.length
    ? `blocks:${partial.id}:chrome:${directives?.chrome ?? ''}:route:${context?.route ?? ''}:${JSON.stringify(partial.blocks)}`
    : `html:${partial.id}:chrome:${directives?.chrome ?? ''}:${expandedHtml}:iframes:${JSON.stringify(directives?.iframeAllowedHosts ?? [])}`;
  const hit = partialHtmlCache.get(key);
  if (hit !== undefined) return hit;
  const html = await render();
  if (html !== null) partialHtmlCache.set(key, html);
  return html;
}

/**
 * Pre-load every collection's items into an in-memory cache so the block
 * renderer's `pageSource` resolver can stay synchronous (the
 * renderer itself isn't async). Returns a sync function the page can pass
 * to `renderBlocks({ pageSource })`.
 *
 * The resolver applies the repeater's filter/sort/limit at call time so
 * each repeater on a page gets exactly the items it asks for. Pinned
 * IDs land at the front of the result.
 */
/**
 * Reverse reference index over every published item. Uses the same item set
 * buildPageSource loads, so this is a pass over data that's in memory
 * either way — never a second read, and never stored.
 */
async function loadBacklinks(): Promise<import('@typeroll/shared').BacklinkIndex> {
  const { buildBacklinkIndex } = await import('@typeroll/shared');
  return trackedBacklinks(buildBacklinkIndex(await getContentTypes(), (await getPages()).filter(page => page.status === 'published')));
}
export let buildBacklinks = buildMemo(loadBacklinks);

async function loadPageSource(): Promise<import('@typeroll/shared').PageSource> {
  const settings = await getSiteSettings();
  // Render version 37: the site's taxonomies (settings) and the fields that link them.
  return trackedPageSource(createPageSource(await getContentTypes(), await getPages(), settings.trailing_slash ?? 'always', { taxonomies: siteTaxonomies(settings) }));
}
export let buildPageSource = buildMemo(loadPageSource);

/**
 * Fetch a page template doc by id. Returns null if the template doesn't
 * exist or isn't published. Build-time: any reference to a missing
 * template silently falls back to no-template rendering (page blocks
 * render directly without a wrapper).
 */
export let getPageTemplate = buildMemoKeyed(loadPageTemplate);
async function loadPageTemplate(templateId: string): Promise<PageTemplate | null> {
  const { orgId, siteId, versionId } = ids();
  const doc = await getStore().getDoc<PageTemplate>(
    paths.pageTemplate(orgId, siteId, templateId, versionId),
  );
  if (!doc) return null;
  if (doc.status !== 'published') return null;
  if (!doc.blocks?.length || !await sharesLists(page => page.template === templateId)) return doc;
  return { ...doc, blocks: shareRecordLists(doc.blocks, (await getSiteSettings()).render_version) };
}

/**
 * Forms 2.0: build the formSource resolver for core/form blocks. Form docs
 * arrive in the fixtures pre-enriched by materializeFixtures with
 * submit_url / submit_token / pow_bits (the build itself has no secrets).
 * Returns markup per form id; pages append the runtime once when any form
 * rendered (detect via data-tr-form in the body html).
 */
export async function buildFormSource(
  registry: Map<string, import('@typeroll/shared').BlockType>,
  lang?: string,
  onRender?: (blocks: Block[]) => void,
  renderVersion?: number,
): Promise<(formId: string, block?: import('@typeroll/shared').FormBlockOptions) => string | undefined> {
  const { renderFormHtml, formPresentationOptions } = await import('@typeroll/shared');
  type EnrichedForm = import('@typeroll/shared').Form & {
    submit_url?: string;
    submit_token?: string | null;
    pow_bits?: number;
    turnstile_site_key?: string | null;
    report_url?: string | null;
  };
  let forms: EnrichedForm[] = [];
  try {
    const { orgId, siteId } = ids();
    forms = await getStore().listDocs<EnrichedForm>(paths.forms(orgId, siteId));
  } catch {
    forms = [];
  }
  const byId = new Map(forms.map((f) => [f.id, f]));
  return (formId: string, block?: import('@typeroll/shared').FormBlockOptions) => {
    const form = byId.get(formId);
    if (!form || (form.steps?.length ?? 0) === 0) return undefined;
    onRender?.(form.steps!.flatMap((step) => step.blocks ?? []));
    return renderFormHtml(
      form,
      { submit_url: form.submit_url ?? '/api/forms/submit', submit_token: form.submit_token ?? null, turnstile_site_key: form.turnstile_site_key ?? null, report_url: form.report_url ?? null },
      // A core/form block's own submit label wins over the form's.
      { registry, pow_bits: form.pow_bits ?? 0, lang, renderVersion, submit_label: block?.submit_label, ...formPresentationOptions(block) },
    );
  };
}
