import { fallBack, logSkipped } from './runtime/error-log';
import { previewEmbedHelpScript } from './preview-embed-help';
import { withPreviewReadCache } from './datastore';
import { measureRequestStep } from './runtime/request-timing';
// Server-side preview renderer.
//
// Reads a page, settings, and partials from the datastore and produces an HTML
// document that visually matches what the static site will render. The same
// CSS theming approach as the site-template (inline CSS custom properties
// from settings) so the preview looks right.
//
// This is deliberately not the Astro renderer — running Astro for a single
// page on every keystroke would be slow. Instead this lightweight renderer
// produces the same output for HTML-mode pages. When block rendering ships,
// we'll either extend this or call into the site-template build.

import { isContentDeployed, pagePathSegment } from './site-urls';
import type {
  Block,
  BlockType,
  Page,
  RenderContext,
  SiteSettings,
  Site,
  SiteVersion,
  Snippet,
  Media,
} from '@typeroll/shared';
import { isDemoSite, markPlannedLinks, withPlannedLinksScript } from '@typeroll/shared';
import { plannedLinkTarget, siteRouteIndex } from './internal-link-check';
import { archiveHostsFrom } from './taxonomy-archives';
import { vstore } from './version-store';
import { siteSnippets } from './publishing/publication-snippets';
import {
  footerSpacingCss, contentWellCss, HEADING_SYNTHESIS_RENDER_VERSION, siteThemeCss, headingWrapCss, platformLayer, usesCascadeLayers, PLATFORM_LAYER_ORDER_CSS, webfontFallbackCss, withGlobalBlockContent,
  pageRobots,
  breadcrumbJsonLd,
  applyTrailingSlash,
  buildContentPageSchema,
  socialMetadata,
  buildPageSchema,
  buildConsentEarlyPaintRuntime,
  buildCoreBlockRegistry,
  collectBlockAssets,
  snippetFile,
  snippetSourceFrom,
  siteTimeZone,
  composePageWithTemplate,
  findCategoryListing,
  findPaginatedListing,
  categoryCurrent,
  categoryPageMetadata,
  categoryTermBlocks,
  categoryUrl,
  categoryValues,
  planCategoryRoutes,
  termArchiveRoute,
  siteTaxonomies,
  archivePageTitle,
  rendersArchivePageSeo,
  defaultSiteSettings,
  resolveRenderVersion,
  languageDirection,
  directionCss,
  siteStylesCss,
  styleElementText,
  resolveBreakpointWidths,
  expandExtensionIncludes,
  EXTENSION_PLACEHOLDER_HIDDEN_CSS,
  expandFormIncludes,
  expandIncludes,
  globalBlockSourceFromPartials,
  MAIN_VERSION_ID,
  renderBlocks,
  renderCookieConsent,
  withCookieFooterLink,
  settingsForLanguage,
  createPageSource,
  inlineGlobalBlocks,
  DEFAULT_CONTENT_TYPE,
  contentPagePath,
  resolveContentPage,
  pageNavigation,
  buildBacklinkIndex,
  normalizePageH1s,
  countBlockH1s,
  demoteBodyH1s,
  prepareHeadingOutline,
  pageBodyContext,
  pageContentValues,
  publicContentPage,
  pageBreadcrumbs,
  siteContext,
  resolveAuthoredVariables,
  STICKY_HEADER_RUNTIME_JS,
  EARLY_IMAGE_LOADING_RUNTIME_JS,
  inputModalityRuntime,
  activeHeaderBehavior,
  withHeaderBehaviorAttribute,
  HEADER_BEHAVIOR_CSS,
  HEADER_BEHAVIOR_RUNTIME_JS,
  pageIdentityAttributes,
  routeKind,
  type FormBlockOptions,
  queryDerivedSource,
  CLICKABLE_CARD_EDITOR_CSS,
} from '@typeroll/shared';
import { getStore } from './datastore';
import { LIBRARY_ALT_MARKER, LOGO_ANIMATION_ATTRIBUTE, paths } from '@typeroll/shared';
import { sanitizeBody } from './sanitize';
import { previewFonts, type PreviewFonts } from './fonts/preview-fonts';
// The published page's base stylesheets, inlined by Astro at the end of <head>.
import siteResetCss from '../../../site-template/src/styles/reset.css?raw';
import siteGlobalCss from '../../../site-template/src/styles/global.css?raw';

const SITE_BASE_CSS = `${siteResetCss}\n${siteGlobalCss}`;
import { listWorkingCopies, overlayWorkingCopy } from './working-copy';
import { editorCanvasBridgeScript } from './editor-canvas-bridge';
import { withScriptEnhancedLayout } from './script-free-preview';
import { buildPreviewNavigationBridgeScript, rewriteInternalHrefs } from './preview-navigation-bridge';

// NOTE ON APPS: this renderer deliberately does NOT read the site's apps doc,
// so no third-party tag from the integrations app — and no analytics beacon —
// is emitted here. Previewing your own site must not fire an ad pixel or
// pollute your analytics. This is intentional divergence from BaseLayout, not
// drift to be "fixed".

export interface PreviewOptions {
  /** Shared previews use revocable media routes instead of embedding short-lived read URLs. */
  sharedMediaToken?: string;
  /**
   * When set, rewrite internal links (`href="/foo"`) to `{browseRoot}/foo`
   * so the preview iframe / new tab stays inside the preview surface as the
   * user navigates between pages.
   */
  browseRoot?: string;
  /** Appended to every rewritten internal link (e.g. "?embed=1" to keep the
   *  embed mode while navigating inside the editor iframe). */
  embedSuffix?: string;
  /** Show a sticky banner at the top of the preview body. */
  showBanner?: boolean;
  /** Live site URL (for the banner's "Open live" link). */
  liveBase?: string;
  deployedVersion?: SiteVersion | null;
  /** Override the page document being rendered. Used by the revision-preview
   *  route so we can render a past snapshot without writing it back. */
  pageOverride?: Page;
  /** Tag every block's root element with `data-block-id` + `data-block-type`
   *  so an agent can map the rendered HTML back to the block to edit. Off by
   *  default; the public preview / deploy never sets it. */
  annotate?: boolean;
  /** Stamp inline-edit spans on text fields in the page body (see
   *  RenderBlocksOptions.editable). Editor iframe only. */
  editable?: boolean;
  /** Overlay editor working copies (unsaved autosaved edits) onto pages,
   *  partials and collection items. ONLY the cookie-auth editor preview
   *  sets this — shared preview links and deploys must never see unsaved
   *  edits. */
  includeWorkingCopies?: boolean;
  /** Lists show draft pages and records too. Signed into a preview link; never used by a build. */
  draftsInLists?: boolean;
  /**
   * Emit site script snippets and block JavaScript (per-type `script` + per-instance `script_fields`)
   * into the preview. **Defaults to OFF**, which is the opposite of the
   * published site.
   *
   * Read-only previews use an opaque-origin response sandbox. The editor's
   * isolated canvas uses its postMessage bridge and nested Extension host.
   * Callers must preserve that isolation when enabling scripts. Site scripts
   * may still contact external services, so preview is not a network sandbox.
   */
  allowScripts?: boolean;
  /** Review previews only: answer the cookie banner in advance so it stays hidden; 'all' also runs consented scripts. */
  consentChoice?: 'all' | 'necessary';
  /** Enables the authority-free postMessage bridge used by the isolated
   * editor canvas. The id is an unguessable per-frame correlation value. */
  editorCanvasId?: string;
  editorCanvasParentOrigin?: string;
  /** Connects an opaque, navigable preview document to its inert parent shell
   * for site navigation and tab-scoped Extension storage. */
  extensionPreviewBridge?: { id: string; parentOrigin: string };
  /** Leave out the note on external embeds: a bare frame for screenshots and rendering checks shows the page only. */
  omitEmbedHelp?: boolean;
  /** Render with this platform render version instead of the site's own,
   *  to preview an upgrade before saving it. */
  renderVersion?: number;
  /** Render page N (2 and on) of the page's paginated list, as its /page/N/
   *  route is published. The page renders nothing (null) when its build
   *  would not generate that numbered page. */
  pageNum?: number;
  /**
   * Render version 37: render the page as the archive page of this taxonomy
   * term (page N of it), as the build generates it from the page's list over
   * a field linked to the taxonomy: the term's heading, intro and own blocks.
   * The page renders nothing (null) when its list does not make that
   * archive page.
   */
  categoryTerm?: { taxonomy: string; term_id: string; page: number };
  /** App-derived data for this version, computed as its next publication
   *  would (lib/publishing/preview-derivation). `dataUrl` serves the dataset
   *  as {{site.derived_data_url}}. Absent: derived listings render empty. */
  derived?: { sources: Record<string, Array<Record<string, unknown>>>; dataUrl: string };
  /** Told the default image `sizes` the rendered page publishes with. */
  onImageSizes?: (sizes: string | undefined) => void;
  /** Told the render version the page rendered with. */
  onRenderVersion?: (version: number) => void;
  /** Whether the page is saved HTML, whose images already carry their file's width. */
  onSavedHtml?: (savedHtml: boolean) => void;
  /** Told why app contract components stay empty (their default markup could not be loaded). */
  onExtensionMarkupWarnings?: (warnings: string[]) => void;
}

/** Request-local inputs already read while resolving a preview route. */
interface PreviewContent {
  pages: Awaited<ReturnType<typeof vstore.pages>>;
  types: Awaited<ReturnType<typeof vstore.contentTypes>>;
}

export function renderPreview(orgId: string, siteId: string, pageId: string, versionId: string, opts: PreviewOptions = {}, content?: PreviewContent): Promise<string | null> {
  return withPreviewReadCache(() => measureRequestStep('preview_render', () => renderPreviewDocument(orgId, siteId, pageId, versionId, opts, content)));
}

async function renderPreviewDocument(
  orgId: string,
  siteId: string,
  pageId: string,
  versionId: string,
  opts: PreviewOptions = {},
  content?: PreviewContent,
): Promise<string | null> {
  const store = getStore();
  let page = opts.pageOverride ?? (content ? content.pages.find(candidate => candidate.id === pageId) : await vstore.page(orgId, siteId, versionId, pageId));
  if (!page) return null;

  // Independent inputs share one request. No rendered HTML or access decisions
  // are cached between requests, users, versions or preview tickets.
  const [rawSettings, loadedPartials, customBlockTypes, contentTypes, previewPages, menus, siteFields, live, siteForSeo] = await measureRequestStep('preview_inputs', () => Promise.all([
    vstore.settings(orgId, siteId, versionId),
    vstore.partials(orgId, siteId, versionId),
    vstore.blockTypes(orgId, siteId, versionId),
    content ? Promise.resolve(content.types) : vstore.contentTypes(orgId, siteId, versionId),
    content ? Promise.resolve(content.pages) : vstore.pages(orgId, siteId, versionId),
    vstore.menus(orgId, siteId, versionId),
    vstore.siteFields(orgId, siteId, versionId),
    previewLiveContent(orgId, siteId),
    store.getDoc<Site>(paths.site(orgId, siteId)),
  ]));
  const storedSettings = rawSettings ?? defaultSiteSettings;
  const renderVersion = resolveRenderVersion(opts.renderVersion ?? storedSettings.render_version);
  // A page in a language section previews with that section's wording, as published.
  const settings: SiteSettings = settingsForLanguage({ ...storedSettings, render_version: renderVersion }, page.language);
  let partials = loadedPartials;
  if (opts.includeWorkingCopies) {
    const wcs = await listWorkingCopies({ orgId, siteId, versionId });
    if (!opts.pageOverride) {
      page = overlayWorkingCopy(
        page,
        wcs.find((w) => w.kind === 'page' && w.target_id === pageId),
      );
    }
    partials = partials.map((p) =>
      overlayWorkingCopy(p, wcs.find((w) => w.kind === 'partial' && w.target_id === p.id)),
    );
  }
  const header = partials.find((p) => p.kind === 'header' && p.status === 'published');
  const footer = partials.find((p) => p.kind === 'footer' && p.status === 'published');
  const freeBlocks = partials.filter((p) => p.kind === 'free');
  const globalBlockSource = globalBlockSourceFromPartials(freeBlocks);

  // The preview iframe mirrors the static build's robots stance so users see
  // their branch's noindex banner before deploy.
  let robotsBlocked = false;
  if (versionId !== MAIN_VERSION_ID) {
    const v = await store.getDoc<SiteVersion>(paths.version(orgId, siteId, versionId));
    robotsBlocked = v?.robots_blocked !== false;
  }

  // A demo site's links to pages its publication would not have yet are
  // planned links, as published (planned-links.ts): marked before the preview
  // rewrites hrefs, in previews that run scripts. The editor canvas keeps its own clicks.
  const plannedRoutes = opts.allowScripts === true && !opts.editorCanvasId && siteForSeo && isDemoSite(siteForSeo)
    ? await measureRequestStep('preview_planned_links', async () => {
      const [redirects, media] = await Promise.all([vstore.redirects(orgId, siteId, versionId), store.listDocs<Media>(paths.media(orgId, siteId))]);
      return siteRouteIndex({ pages: previewPages, contentTypes, redirects, media, site: siteForSeo });
    })
    : null;
  let plannedLinks = 0;
  const markPlanned = (html: string) => {
    if (!plannedRoutes) return html;
    const basePath = applyTrailingSlash('/' + pagePathSegment(page!), settings.trailing_slash ?? 'always');
    const marked = markPlannedLinks(html, href => plannedLinkTarget(plannedRoutes, href, basePath) !== null);
    plannedLinks += marked.count;
    return marked.html;
  };
  const rewriteIf = (html: string) =>
    opts.browseRoot ? rewriteInternalHrefs(markPlanned(html), opts.browseRoot, opts.embedSuffix ?? '') : markPlanned(html);
  const withPlannedRuntime = (html: string) => plannedLinks ? withPlannedLinksScript(html, page!.language || settings.language) : html;

  // Block-mode pages render via the shared block renderer. Merge in any
  // custom block_types so user/* and third_party/* blocks resolve. The
  // preview lives inside the editor and must produce visually identical
  // output to the static build — same context, same collection source.
  const blockRegistry = buildCoreBlockRegistry();
  for (const bt of customBlockTypes) blockRegistry.set(bt.id, bt);
  const onMissingType = (typeId: string) =>
    `<div data-tr-missing-block="${escapeHtml(typeId)}" role="alert" style="padding:1rem;border:2px dashed #c53030;color:#742a2a;background:#fff5f5">Missing block type: ${escapeHtml(typeId)}</div>`;
  const extensionSource = (blockTypeId: string) => {
    const blockType = blockRegistry.get(blockTypeId);
    return blockType?.extension ? {
      extension_id: blockType.extension.extension_id,
      installation_id: blockType.extension.installation_id,
      component_id: blockType.extension.component_id,
      label: blockType.label,
      render_mode: blockType.extension.render_mode,
    } : undefined;
  };

  // Pre-load collection items so collection-backed repeaters work in
  // preview the same way they do at build time.
  const pageSource = createPageSource(contentTypes, previewPages, settings.trailing_slash ?? 'always', { includeDrafts: opts.draftsInLists === true, taxonomies: siteTaxonomies(settings) });
  // Site menus for Navigation links blocks that show one (render version 15).
  const menuSource = { menus };
  // The version's site fields: values as {{site.fields.*}}, definitions for core/site_field formats.
  // Live snippets as saved now. The preview never names their live files: see previewLiveContent.
  const snippetSource = snippetSourceFrom(live.snippets.map(snippet => snippetFile(snippet, siteTimeZone(settings))));
  const siteFieldOptions = { siteFieldDefinitions: siteFields.groups, snippetSource };
  const contentType = contentTypes.find(type => type.id === (page!.content_type ?? 'page'))
    ?? ((page.content_type ?? 'page') === 'page' ? DEFAULT_CONTENT_TYPE : null);
  if (!contentType) throw new Error(`Unknown content type: ${page.content_type}`);
  page = resolveContentPage(page, contentType) ?? { ...page, template: page.template || contentType.template };


  const seoBase = siteForSeo?.domain ? `https://${siteForSeo.domain}` : opts.liveBase;
  const breadcrumbPages = previewPages.map(candidate => {
    const type = contentTypes.find(type => type.id === (candidate.content_type ?? 'page')) ?? DEFAULT_CONTENT_TYPE;
    return resolveContentPage(candidate, type) ?? candidate;
  });
  // The address being previewed when it is not the page's own (a term archive
  // or a numbered page): the static build's canonical is the route's pathname.
  let routePathname: string | undefined;
  let breadcrumbs = pageBreadcrumbs(page, breadcrumbPages, settings.trailing_slash ?? 'always', contentType);
  // The page's identity, as [...slug].astro builds it: <body data-route> and
  // the route its blocks' route_overrides apply on come from the same input.
  // A numbered page exists only for a block-mode page with a paginated list (checked below).
  const pageNum = opts.pageNum && opts.pageNum > 1 ? Math.floor(opts.pageNum) : undefined;
  if (pageNum && page.content_mode !== 'blocks') return null;
  const identityInput = { page, defaultContentType: 'page', ...(pageNum ? { pageNum } : {}) };
  const renderCtx: RenderContext = {
    route: routeKind(identityInput),
    content_type: { ...contentType, ...pageNavigation(page, contentType, previewPages, settings.trailing_slash) },
    // Drafts in lists (draftsInLists) count as backlinks too, as they appear in lists of Pages.
    backlinks: buildBacklinkIndex(contentTypes, previewPages.filter(candidate => candidate.status === 'published' || (opts.draftsInLists === true && candidate.status === 'draft'))),
    page: {
      ...pageContentValues(publicContentPage(page, contentType)),
      breadcrumbs,
    },
    site: { ...siteContext(settings as unknown as Record<string, unknown>, undefined, siteFields), url: seoBase, live_base_url: live.liveBaseUrl,
      ...(opts.derived ? { derived_data_url: opts.derived.dataUrl } : {}) },
    // Derived data, as the build's [...slug].astro provides it.
    ...(opts.derived ? {
      derived: opts.derived.sources,
      derivedSource: (query: Parameters<typeof queryDerivedSource>[1]) => queryDerivedSource(opts.derived!.sources, query),
    } : {}),
    // Paginating listings render their first slice, or with pageNum the
    // numbered page the build generates (/page/N/, checked below).
    pagination: (() => {
      const slug = String((page as { slug?: string }).slug ?? '');
      const path = String((page as { path?: string }).path ?? '') || (slug ? `/${slug}` : '/');
      return {
        current: pageNum ?? 1,
        base_url: path.endsWith('/') ? path : `${path}/`,
        trailing_slash: settings.trailing_slash ?? 'always',
      };
    })(),
  };

  // Forms 2.0 — mirror of [...slug].astro's formSource, with the embed
  // minted live (the portal has the signing secret).
  const assetBlocks: Block[] = [
    ...(header?.content_mode === 'blocks' ? header.blocks ?? [] : []),
    ...(footer?.content_mode === 'blocks' ? footer.blocks ?? [] : []),
  ];
  const previewForms = await previewFormSource(orgId, siteId, blockRegistry, settings, assetBlocks);
  // The submit URLs of the forms rendered here. The forms runtime runs only
  // these, and ships only when there is one: a form in authored HTML is not
  // one of them.
  const { renderedFormAction } = await import('@typeroll/shared');
  const formActions = new Set<string>();
  const formSource: typeof previewForms = (formId, block) => {
    const shell = previewForms(formId, block);
    const action = shell === undefined ? null : renderedFormAction(shell);
    if (action !== null) formActions.add(action);
    return shell;
  };

  // Authored HTML: {{site.current_year}}, and from render version 15 {{site.name}} and {{site.fields.*}}, as the build does.
  const authored = (html: string) => resolveAuthoredVariables(html, { year: renderCtx.site?.current_year, renderVersion, siteName: renderCtx.site?.name, fields: renderCtx.site?.fields as Record<string, unknown> | undefined });
  const renderPartial = (p: typeof header): string => {
    if (!p) return '';
    if (p.content_mode === 'blocks' && p.blocks?.length) {
      return sanitizeBody(
        renderBlocks(p.blocks, { registry: blockRegistry, context: renderCtx, pageSource, menuSource, ...siteFieldOptions, onMissingType, renderVersion, globalBlockSource }),
        settings.iframe_allowed_hosts,
      );
    }
    const expanded = expandExtensionIncludes(
      expandIncludes(p.html_content ?? '', freeBlocks),
      extensionSource,
    );
    return sanitizeBody(authored(expanded), settings.iframe_allowed_hosts);
  };
  let bodyHtml = '';
  let blockCss = '';
  let blockJs = '';
  // Mirrors [...slug].astro: blocks-mode bodies get the unconstrained
  // shell (page-content--blocks) so core/section can run full-bleed.
  let blocksBody = false;
  if (page.content_mode === 'html') {
    const expanded = expandExtensionIncludes(
      expandFormIncludes(
        expandIncludes(page.html_content ?? '', freeBlocks),
        formSource,
      ),
      extensionSource,
    );
    bodyHtml = rewriteIf(sanitizeBody(authored(expanded), settings.iframe_allowed_hosts));
  } else if (page.content_mode === 'blocks') {
    const tpl = page.template ? await vstore.pageTemplate(orgId, siteId, versionId, page.template) : null;
    const templateBlocks = tpl?.blocks ?? [];
    const pageBlocks = countBlockH1s(templateBlocks) ? demoteBodyH1s(page.blocks ?? []) : page.blocks ?? [];
    renderCtx.page = { ...renderCtx.page, blocks: pageBlocks };
    // Render version 37: the list with category pages links to them, as on the
    // published list page (the build generates those pages), also from a global block the page shows.
    const composedBlocks = templateBlocks.length ? composePageWithTemplate(templateBlocks, pageBlocks) : pageBlocks;
    const shownBlocks = inlineGlobalBlocks(composedBlocks, globalBlockSource);
    const categoryListing = findCategoryListing(shownBlocks, blockRegistry, renderVersion, page.id, pageSource.taxonomy);
    if (categoryListing && renderCtx.pagination) renderCtx.category = { block_id: categoryListing.block_id, listing_url: renderCtx.pagination.base_url };
    // A term's archive page: the list Page showing the term, titled by it (site-template routes.ts).
    if (opts.categoryTerm) {
      const term = opts.categoryTerm;
      const settingsOfList = categoryListing?.settings;
      if (!categoryListing || !renderCtx.category || settingsOfList?.taxonomy?.id !== term.taxonomy) return null;
      const { values } = categoryValues(pageSource(categoryListing.query), settingsOfList, pageSource);
      const route = planCategoryRoutes('', settingsOfList, values.filter(value => value.value === term.term_id), categoryListing.per_page).find(candidate => candidate.page === term.page);
      if (!route) return null;
      renderCtx.category = { ...renderCtx.category, current: categoryCurrent(route) };
      const metadata = categoryPageMetadata(page, renderCtx.category);
      // As published: the term's own address is canonical, and an empty term is noindex (site-template routes.ts).
      page = { ...page, ...metadata, ...(rendersArchivePageSeo(renderVersion) ? { canonical_url: undefined, ...(route.count === 0 ? { noindex: true } : {}) } : {}) };
      // As published: the list Page's trail, then the term as the current item.
      breadcrumbs = [...breadcrumbs.map(crumb => ({ ...crumb, current: false })),
        { label: route.label, href: categoryUrl(settingsOfList, renderCtx.category.listing_url, route.slug, 1, settings.trailing_slash ?? 'always'), current: true }];
      renderCtx.page = { ...renderCtx.page, ...metadata, breadcrumbs };
      routePathname = categoryUrl(settingsOfList, renderCtx.category.listing_url, route.slug, term.page, settings.trailing_slash ?? 'always');
    }
    // A numbered page exists when the build plans it (site-template routes.ts):
    // the page's paginated list, also one inside a custom block type from
    // render version 37, and as many pages as its records fill.
    if (pageNum) {
      const plan = { context: renderCtx, pageSource };
      const listing = findPaginatedListing(composedBlocks, blockRegistry, renderVersion, plan)
        ?? (categoryListing && categoryListing.per_page > 0 && shownBlocks !== composedBlocks ? findPaginatedListing(shownBlocks, blockRegistry, renderVersion, plan) : null);
      const total = listing ? pageSource({
        content_type: listing.content_type, ...(listing.content_types ? { content_types: listing.content_types } : {}), sort_by: listing.sort_by, sort_order: listing.sort_order,
        filter_field: listing.filter_field, filter_value: listing.filter_value, filter_values: listing.filter_values,
      }).length : 0;
      if (!listing || pageNum > Math.ceil(total / listing.per_page)) return null;
      routePathname = applyTrailingSlash(`/${[pagePathSegment(page), 'page', String(pageNum)].filter(Boolean).join('/')}`, settings.trailing_slash ?? 'always');
    }
    // Normalize before deriving the outline so demoted headings retain TOC links.
    renderCtx.page = { ...renderCtx.page, ...pageBodyContext(normalizePageH1s(sanitizeBody(renderBlocks(pageBlocks, {
      registry: blockRegistry, context: renderCtx, pageSource, menuSource, ...siteFieldOptions, formSource, onMissingType, renderVersion, globalBlockSource,
    }), settings.iframe_allowed_hosts), !countBlockH1s(templateBlocks))) };
    const effectiveBlocks = templateBlocks.length
      ? composePageWithTemplate(templateBlocks, pageBlocks) : pageBlocks;
    bodyHtml = rewriteIf(sanitizeBody(renderBlocks(effectiveBlocks, {
      registry: blockRegistry,
      context: renderCtx,
      pageSource,
      menuSource,
      ...siteFieldOptions,
      formSource,
      onMissingType,
      annotate: opts.annotate,
      // Inline-edit spans ride with annotation, page body only — partial
      // blocks aren't reachable through the page's blocks route, so
      // stamping them would produce dead editing affordances.
      editable: opts.editable,
      renderVersion,
      globalBlockSource,
    }), settings.iframe_allowed_hosts));
    // Render version 37: a term's own blocks on its archive page.
    assetBlocks.push(...effectiveBlocks, ...categoryTermBlocks(renderCtx.category));
    blocksBody = true;
  }

  bodyHtml = prepareHeadingOutline(normalizePageH1s(bodyHtml)).html;
  if (bodyHtml.includes('data-tr-form')) {
    const { formsRuntimeScript, formShellCss } = await import('@typeroll/shared');
    const formsVersion = resolveRenderVersion(settings.render_version);
    bodyHtml += `<style>${platformLayer('blocks', formShellCss(formsVersion), formsVersion)}</style>`;
    if (formActions.size) bodyHtml += `<script>${formsRuntimeScript(formsVersion, formActions)}</script>`;
  }
  const headerHtml = rewriteIf(renderPartial(header));
  // The cookie banner's "Cookie settings" link ends the footer as on the published site (Footer.astro).
  const renderedFooter = rewriteIf(renderPartial(footer));
  const footerHtml = renderedFooter
    ? withCookieFooterLink(renderedFooter, settings.cookie_consent, { language: page.language || settings.language, renderVersion })
    : '';
  const assets = collectBlockAssets(assetBlocks, blockRegistry, {
    includeScripts: opts.allowScripts === true,
    renderVersion,
    globalBlockSource,
    route: renderCtx.route,
    siteFieldValues: renderCtx.site?.fields,
    liveBaseUrl: live.liveBaseUrl, siteFieldDefinitions: siteFields.groups,
    // Block part styles, as the published build emits them.
    siteStyles: { styles: settings.styles, breakpoints: resolveBreakpointWidths(settings.responsive_breakpoints), colors: settings.colors },
  });
  blockCss = assets.css;
  blockJs = assets.js;
  const mountedHtml = `${headerHtml}${bodyHtml}${footerHtml}`;
  const editorExtensionRuntime = opts.editorCanvasId && mountedHtml.includes('data-tr-extension-installation')
    ? await (await import('./extensions/editor-runtime')).buildExtensionEditorRuntimeScript(orgId, siteId, versionId, opts.editorCanvasId)
    : '';
  const extensionRuntime = !opts.editorCanvasId && opts.allowScripts === true
    && mountedHtml.includes('data-tr-extension-installation')
    ? await (await import('./extensions/preview-runtime')).buildExtensionPreviewRuntimeScript(orgId, siteId, {
        ...(opts.browseRoot
          ? { site_navigation: { base_path: opts.browseRoot, suffix: opts.embedSuffix } }
          : {}),
        ...(opts.extensionPreviewBridge
          ? {
              preview_bridge: {
                id: opts.extensionPreviewBridge.id,
                parent_origin: opts.extensionPreviewBridge.parentOrigin,
              },
            }
          : {}),
      }, versionId)
    : '';
  // The site preview runs the Extension runtime as the published page does,
  // so it hides the mounts' editor placeholder as the published page does.
  // The script-free editor canvas keeps it: there it marks the component.
  const hideExtensionPlaceholders = !opts.editorCanvasId && opts.allowScripts === true
    && mountedHtml.includes('tr-extension-placeholder');
  const previewNavigationBridge = buildPreviewNavigationBridgeScript(opts);
  const cookieConsentHtml = opts.allowScripts === true
    ? rewriteIf(renderPreviewCookieConsent(settings, page.language || settings.language, opts.consentChoice, Boolean(footerHtml)))
    : '';
  // The fonts this page loads once published: its blocks, template, header,
  // footer and the global blocks they place, and the text of an HTML page.
  const fontBlocks: Block[] = [...withGlobalBlockContent(assetBlocks, globalBlockSource)];
  for (const html of [page.content_mode === 'html' ? page.html_content : '', header?.content_mode === 'html' ? header.html_content : '', footer?.content_mode === 'html' ? footer.html_content : '']) {
    if (html) fontBlocks.push({ id: 'text', type: 'core/prose', data: { html } } as Block);
  }
  if (page.fields) fontBlocks.push({ id: 'fields', type: 'core/prose', data: page.fields as Record<string, unknown> } as Block);
  const fonts = await measureRequestStep('preview_fonts', () => previewFonts(orgId, siteId, settings, fontBlocks, blockRegistry, page!.custom_css));

  opts.onImageSizes?.(page.image_sizes_default || settings.image_sizes_default || undefined);
  opts.onRenderVersion?.(renderVersion);
  opts.onSavedHtml?.(page.content_mode === 'html');
  // Without block scripts, blocks they would mark get the published layout (menu button, slider).
  const scriptLayout = (html: string) => opts.allowScripts === true ? html : withScriptEnhancedLayout(html);
  const documentHtml = buildHtml({
    page,
    archivePage: pageNum ?? (opts.categoryTerm && opts.categoryTerm.page > 1 ? opts.categoryTerm.page : undefined),
    versionId,
    settings,
    fonts,
    headerHtml: scriptLayout(headerHtml),
    footerHtml: scriptLayout(footerHtml),
    bodyHtml: scriptLayout(bodyHtml),
    blocksBody,
    blockCss,
    blockJs,
    allowScripts: opts.allowScripts === true,
    editorCanvasId: opts.editorCanvasId,
    editorCanvasParentOrigin: opts.editorCanvasParentOrigin,
    editorCanvasInteractive: opts.annotate === true,
    extensionRuntime,
    editorExtensionRuntime,
    hideExtensionPlaceholders,
    previewNavigationBridge,
    embedHelp: opts.omitEmbedHelp !== true,
    cookieConsentHtml,
    consentPreset: Boolean(opts.consentChoice),
    robotsBlocked,
    // Same call as the site's [...slug].astro, so page-scoped CSS such as
    // body[data-route="home"] matches in preview exactly as it does when published.
    bodyAttributes: pageIdentityAttributes(identityInput),
    seoHead: (() => {
      if (!seoBase) return '';
      const pathname = routePathname ?? applyTrailingSlash('/' + pagePathSegment(page), settings.trailing_slash ?? 'always');
      const canonical = page.canonical_url || new URL(pathname, seoBase).href;
      const social = socialMetadata(page, settings, contentType, new URL(pathname, seoBase).href);
      const tags = Object.entries({ 'og:type': social.type, 'og:title': social.title, 'og:description': social.description, 'og:locale': social.locale,
        'og:url': canonical, ...(social.image ? { 'og:image': social.image, 'og:image:alt': social.imageAlt } : {}) })
        .map(([property, value]) => `<meta property="${property}" content="${escapeAttr(value)}" />`).join('');
      const twitter = Object.entries({ 'twitter:title': social.title, 'twitter:description': social.description,
        ...(social.image ? { 'twitter:image': social.image, 'twitter:image:alt': social.imageAlt } : {}) })
        .map(([name, value]) => `<meta name="${name}" content="${escapeAttr(value)}" />`).join('');
      const schema = [breadcrumbJsonLd({ pathname, canonical, baseUrl: seoBase, title: page.title, siteName: settings.site_name, breadcrumbs }),
        page.schema_type ? buildPageSchema(page, settings, canonical) : buildContentPageSchema(publicContentPage(page, contentType), contentType, settings, canonical)];
      return tags + twitter + `<link rel="canonical" href="${escapeAttr(canonical)}" />` + schema.filter(Boolean).map(value => `<script type="application/ld+json">${value!.replace(/</g, '\\u003c')}</script>`).join('');
    })(),
    banner: opts.showBanner ? {
      versionId,
      pageStatus: page.status,
      // The address being previewed: a term archive or numbered page shows its own, not the list Page's.
      path: routePathname ?? applyTrailingSlash('/' + pagePathSegment(page), settings.trailing_slash ?? 'always'),
      liveUrl: opts.liveBase && (page.status === 'published' || page.status === 'unlisted') && isContentDeployed(opts.deployedVersion ?? null, page) ? joinUrl(opts.liveBase, pagePathSegment(page)) : null,
      editorUrl: `/app/sites/${siteId}/pages/${page.id}`,
    } : null,
  });
  // App contract components get the default markup and files the published
  // page gets, where the preview runs scripts as the published page does.
  // The script-free editor canvas keeps their placeholders.
  if (!opts.editorCanvasId && opts.allowScripts === true && documentHtml.includes('data-tr-extension-variant=')) {
    const { previewExtensionMarkup } = await import('./extensions/preview-markup');
    const appMarkup = await measureRequestStep('preview_extension_markup', () => previewExtensionMarkup({ orgId, siteId, versionId, html: documentHtml, rewriteMarkup: rewriteIf }));
    if (appMarkup.warnings.length) opts.onExtensionMarkupWarnings?.(appMarkup.warnings);
    return resolvePreviewMedia(withPlannedRuntime(appMarkup.html), orgId, siteId, opts, renderVersion);
  }
  return resolvePreviewMedia(withPlannedRuntime(documentHtml), orgId, siteId, opts, renderVersion);
}

export interface BlockTypePreviewInput {
  /** The definition to render; need not be saved. Its id (or name) wins over a stored type. */
  blockType: BlockType;
  /** The block's props. */
  data: Record<string, unknown>;
  /** Render with this platform render version instead of the site's own. */
  renderVersion?: number;
}

export interface BlockTypePreview {
  /** The block's sanitized markup, exactly as a page body would carry it. */
  html: string;
  /** The block CSS that ships with it (scoped when the type is block-scoped). */
  css: string;
  /** A standalone document with the site's theme, styles and custom CSS, for an iframe. */
  document: string;
  render_version: number;
}

/**
 * Preview one block of a (possibly unsaved) block type the way a page renders
 * it: the site's render version, theme CSS, named styles and custom CSS, the
 * other site block types (for compositions and repeaters), global blocks,
 * page links and the sanitizer. The builder, the page editor and the API all
 * use this, so a preview matches the published site.
 */
/**
 * Live content for a preview: the snippets as saved now, without a live base
 * URL. A preview renders live snippets and live site fields as they are saved
 * at the moment it is requested, which is what their live files hold, so the
 * browser has nothing newer to fetch. It also could not: preview responses
 * are sandboxed into an opaque origin (lib/preview-headers), so a fetch from
 * them is sent with `Origin: null`, and the live files' CORS rule allows only
 * the site's own addresses (live-files: liveSiteOrigins). Without the base
 * URL the blocks carry no live file address and the page ships no live script.
 */
export async function previewLiveContent(orgId: string, siteId: string): Promise<{ snippets: Snippet[]; liveBaseUrl: null }> {
  return { snippets: await siteSnippets(orgId, siteId), liveBaseUrl: null };
}

export async function renderBlockTypePreview(
  orgId: string,
  siteId: string,
  versionId: string,
  input: BlockTypePreviewInput,
): Promise<BlockTypePreview> {
  const storedSettings = (await vstore.settings(orgId, siteId, versionId)) ?? defaultSiteSettings;
  const renderVersion = resolveRenderVersion(input.renderVersion ?? storedSettings.render_version);
  const settings: SiteSettings = { ...storedSettings, render_version: renderVersion };
  const registry = buildCoreBlockRegistry();
  for (const bt of await vstore.blockTypes(orgId, siteId, versionId)) registry.set(bt.id, bt);
  const type: BlockType = { ...input.blockType, id: input.blockType.id || input.blockType.name };
  registry.set(type.id, type);
  const partials = await vstore.partials(orgId, siteId, versionId);
  const globalBlockSource = globalBlockSourceFromPartials(partials.filter(p => p.kind === 'free'));
  const contentTypes = await vstore.contentTypes(orgId, siteId, versionId);
  const pages = await vstore.pages(orgId, siteId, versionId);
  const pageSource = createPageSource(contentTypes, pages, settings.trailing_slash ?? 'always', { taxonomies: siteTaxonomies(settings) });
  const menuSource = { menus: await vstore.menus(orgId, siteId, versionId) };
  const siteFields = await vstore.siteFields(orgId, siteId, versionId);
  const live = await previewLiveContent(orgId, siteId);
  const block: Block = { id: 'block-preview', type: type.id, data: input.data };
  const onMissingType = (typeId: string) =>
    `<div data-tr-missing-block="${escapeHtml(typeId)}" role="alert">Missing block type: ${escapeHtml(typeId)}</div>`;
  const context: RenderContext = {
    site: { ...siteContext(settings as unknown as Record<string, unknown>, undefined, siteFields), live_base_url: live.liveBaseUrl },
    page: { title: type.label, slug: 'block-preview' },
  };
  const html = sanitizeBody(
    renderBlocks([block], { registry, context, pageSource, menuSource, siteFieldDefinitions: siteFields.groups, onMissingType, renderVersion, globalBlockSource,
      snippetSource: snippetSourceFrom(live.snippets.map(snippet => snippetFile(snippet, siteTimeZone(settings)))) }),
    settings.iframe_allowed_hosts,
  );
  const css = collectBlockAssets([block], registry, {
    includeScripts: false, renderVersion, globalBlockSource,
    siteStyles: { styles: settings.styles, breakpoints: resolveBreakpointWidths(settings.responsive_breakpoints), colors: settings.colors },
  }).css;
  const page = {
    id: 'block-preview', title: `${type.label} preview`, slug: 'block-preview', status: 'draft',
    content_mode: 'blocks', blocks: [block], noindex: true,
  } as unknown as Page;
  const fonts = await previewFonts(orgId, siteId, settings, withGlobalBlockContent([block], globalBlockSource), registry);
  const document = buildHtml({
    page, versionId, settings, fonts, headerHtml: '', footerHtml: '', bodyHtml: html, blocksBody: true,
    blockCss: css, blockJs: '', allowScripts: false, robotsBlocked: true, banner: null,
  });
  return {
    html: await resolvePreviewMedia(html, orgId, siteId, {}, renderVersion),
    css,
    document: await resolvePreviewMedia(document, orgId, siteId, {}, renderVersion),
    render_version: renderVersion,
  };
}

/**
 * Resolve a slug path (e.g. "about" or "blog/post-1") against the active
 * version and render. Used by the navigable preview surface — the user
 * clicks links inside the preview and lands on the matching draft/page in
 * the same surface.
 */
export function renderPreviewBySlug(...args: Parameters<typeof renderPreviewBySlugUncached>): ReturnType<typeof renderPreviewBySlugUncached> {
  return withPreviewReadCache(() => renderPreviewBySlugUncached(...args));
}

async function renderPreviewBySlugUncached(
  orgId: string,
  siteId: string,
  slugParts: string[],
  versionId: string,
  opts: PreviewOptions = {},
): Promise<string | null> {
  const [loadedTypes, loadedPages] = await measureRequestStep('preview_route', () => Promise.all([vstore.contentTypes(orgId, siteId, versionId), vstore.pages(orgId, siteId, versionId)]));
  const types = new Map(loadedTypes.map(type => [type.id, type]));
  if (!types.has('page')) types.set('page', DEFAULT_CONTENT_TYPE);
  const pages = loadedPages.flatMap(page => {
    const type = types.get(page.content_type ?? 'page');
    const resolved = type ? resolveContentPage(page, type) : null;
    return resolved ? [resolved] : [];
  });
  const slugPath = slugParts.join('/').replace(/^\/+|\/+$/g, '');
  const norm = (s: string | undefined) => (s ?? '').replace(/^\/+|\/+$/g, '');
  const isHome = slugPath === '' || slugPath === 'home' || slugPath === 'index';
  const pageMatch = isHome
    ? pages.find((p) => {
        const s = norm(p.path !== undefined ? p.path : p.slug);
        return s === '' || s === 'home' || s === 'index';
      })
    : pages.find((p) => norm(p.path !== undefined ? p.path : p.slug) === slugPath);
  if (pageMatch) return renderPreview(orgId, siteId, pageMatch.id, versionId, opts, { pages: loadedPages, types: loadedTypes });

  // A numbered page of a paginated list (/<page>/page/N/, N from 2), as the
  // build generates it. renderPreview answers null when the build would not.
  const numbered = /^(?:(.*)\/)?page\/([1-9]\d{0,5})$/.exec(slugPath);
  if (numbered && Number(numbered[2]) >= 2) {
    const base = numbered[1] ?? '';
    const listPage = base === ''
      ? pages.find((p) => ['', 'home', 'index'].includes(norm(p.path !== undefined ? p.path : p.slug)))
      : pages.find((p) => norm(p.path !== undefined ? p.path : p.slug) === base);
    if (listPage) return renderPreview(orgId, siteId, listPage.id, versionId, { ...opts, pageNum: Number(numbered[2]) }, { pages: loadedPages, types: loadedTypes });
  }

  // Render version 37: a taxonomy term's archive page (/topics/{term}/ and
  // its /page/N/) is the first published list Page over a field linked to the
  // taxonomy, showing the term, as the build plans it (site-template routes.ts).
  const settings = await vstore.settings(orgId, siteId, versionId);
  const archive = termArchiveFor(siteTaxonomies(settings), slugPath);
  if (archive) {
    const [templates, partials, blockTypes] = await Promise.all([
      vstore.pageTemplates(orgId, siteId, versionId), vstore.partials(orgId, siteId, versionId), vstore.blockTypes(orgId, siteId, versionId),
    ]);
    const host = archiveHostsFrom({ pages: loadedPages, types: loadedTypes, templates, partials, blockTypes, settings, renderVersion: opts.renderVersion }).get(archive.taxonomy);
    if (host) return renderPreview(orgId, siteId, host.page.id, versionId, { ...opts, categoryTerm: archive }, { pages: loadedPages, types: loadedTypes });
  }
  return null;
}

/** The taxonomy term whose archive address (or one of its numbered pages) a path is. */
function termArchiveFor(taxonomies: ReadonlyArray<import('@typeroll/shared').SiteTaxonomy>, slugPath: string): NonNullable<PreviewOptions['categoryTerm']> | null {
  const numbered = /^(.*)\/page\/([1-9]\d{0,5})$/.exec(slugPath);
  for (const taxonomy of taxonomies) for (const term of taxonomy.terms) {
    const route = termArchiveRoute(taxonomy, term.slug);
    const page = route === slugPath ? 1 : numbered && numbered[1] === route && Number(numbered[2]) >= 2 ? Number(numbered[2]) : 0;
    if (page) return { taxonomy: taxonomy.id, term_id: term.id, page };
  }
  return null;
}

function joinUrl(base: string, slug: string): string {
  const b = base.replace(/\/$/, '');
  const s = (slug ?? '').replace(/^\/+/, '');
  if (!s || s === 'home' || s === 'index') return b + '/';
  return `${b}/${s}`;
}

interface BannerArgs {
  versionId: string;
  pageStatus: Page['status'];
  /** The previewed address, such as /topics/sport/page/2/. */
  path: string;
  liveUrl: string | null;
  editorUrl: string | null;
}

/**
 * Mirror of SEOHead.astro's <title> composition — keep in lockstep or the
 * preview drifts from the live site (an agent setting default_seo_suffix and
 * checking the preview would conclude the setting is broken).
 */
function composePageTitle(page: Page, settings: SiteSettings, archivePage?: number): string {
  const base = archivePageTitle(page.seo_title || page.title, archivePage, page.language || settings.language, settings.render_version);
  if (!settings.default_seo_suffix || page.append_seo_suffix === false) return base;
  return base.endsWith(settings.default_seo_suffix) ? base : `${base}${settings.default_seo_suffix}`;
}

function buildHtml(args: {
  page: Page;
  versionId: string;
  settings: SiteSettings;
  /** The site's fonts as this page loads them once published (previewFonts). */
  fonts: PreviewFonts;
  headerHtml: string;
  footerHtml: string;
  bodyHtml: string;
  /** True when bodyHtml came from renderBlocks — switches the shell to
   *  page-content--blocks (no max-width/padding; sections own geometry). */
  blocksBody?: boolean;
  blockCss?: string;
  blockJs?: string;
  /** False for the editor canvas, which serves `script-src 'none'`. Controls
   *  whether the shell may use markup that depends on JS to work. */
  allowScripts: boolean;
  editorCanvasId?: string;
  editorCanvasParentOrigin?: string;
  editorCanvasInteractive?: boolean;
  extensionRuntime?: string;
  editorExtensionRuntime?: string;
  /** Hide Extension mount placeholders, as the published page does. */
  hideExtensionPlaceholders?: boolean;
  previewNavigationBridge?: string;
  /** The preview-only note on external embeds (lib/preview-embed-help.ts). */
  embedHelp?: boolean;
  cookieConsentHtml?: string;
  consentPreset?: boolean;
  robotsBlocked: boolean;
  seoHead?: string;
  banner: BannerArgs | null;
  /** The page's identity contract on `<body>`, the same attributes the published build writes. */
  bodyAttributes?: Record<string, string>;
  /** A numbered archive page (/page/N/): from render version 37 titled with its number and without a meta description, as published. */
  archivePage?: number;
}): string {
  const { page, settings, headerHtml, footerHtml, bodyHtml, blocksBody, blockCss, blockJs, allowScripts, editorCanvasId, editorCanvasParentOrigin, editorCanvasInteractive, extensionRuntime, editorExtensionRuntime, hideExtensionPlaceholders, previewNavigationBridge, embedHelp, cookieConsentHtml, consentPreset, robotsBlocked, banner } = args;
  const direction = languageDirection(page.language || settings.language || 'en');
  const siteStyles = siteStylesCss(settings.styles, { breakpoints: resolveBreakpointWidths(settings.responsive_breakpoints), colors: settings.colors ?? {}, renderVersion: resolveRenderVersion(settings.render_version) });
  const { fonts } = args;
  const renderVersion = resolveRenderVersion(settings.render_version);
  const layered = usesCascadeLayers(renderVersion);
  const robots = pageRobots(page, settings, robotsBlocked);
  const numberedPage = args.archivePage && args.archivePage > 1 && rendersArchivePageSeo(settings.render_version) ? args.archivePage : undefined;

  // Head CSS mirrors the published page (site-template BaseLayout): theme
  // tokens, content well, webfont fallback, block CSS, site and page CSS, then
  // the template's reset.css + global.css, which Astro inlines at the end of
  // <head>. Same sources in the same order, so preview matches the built site.

  return `<!doctype html>
<html lang="${escapeAttr(page.language || settings.language || 'en')}"${direction === 'rtl' ? ' dir="rtl"' : ''} data-tr-render="${resolveRenderVersion(settings.render_version)}">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(composePageTitle(page, settings, numberedPage))}</title>
${numberedPage ? '' : `<meta name="description" content="${escapeAttr(page.seo_description || settings.default_meta_description || settings.tagline || '')}" />`}
<meta name="robots" content="${robots}" />
${args.seoHead ?? ''}
${settings.favicon ? `<link rel="icon" href="${escapeAttr(settings.favicon)}" />` : ''}
${settings.apple_touch_icon ? `<link rel="apple-touch-icon" sizes="180x180" href="${escapeAttr(settings.apple_touch_icon)}" />` : ''}
${settings.icon_192 ? `<link rel="icon" type="image/png" sizes="192x192" href="${escapeAttr(settings.icon_192)}" />` : ''}
${layered ? `<style data-site-base-css="1">${PLATFORM_LAYER_ORDER_CSS}\n${platformLayer('reset', siteResetCss, renderVersion)}\n${platformLayer('base', siteGlobalCss, renderVersion)}</style>` : ''}
<style>${platformLayer('tokens', siteThemeCss(renderVersion >= HEADING_SYNTHESIS_RENDER_VERSION && !settings.font_plan ? { ...settings, font_plan: fonts.plan } : settings), renderVersion)}</style>
${headingWrapCss(settings.fonts, renderVersion) ? `<style>${platformLayer('styles', headingWrapCss(settings.fonts, renderVersion), renderVersion)}</style>\n` : ''}<style>${platformLayer('content', contentWellCss(renderVersion), renderVersion)}</style>
${fonts.googleCdn ? '<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>' : ''}${
      // The async-CSS pattern flips rel from preload to stylesheet in an
      // inline onload handler. The editor canvas serves `script-src 'none'`,
      // which blocks that handler — and <noscript> doesn't rescue it, since
      // scripting is enabled and merely restricted, so the flip never happens
      // and the site's fonts silently never load. Non-blocking CSS is a
      // public-site optimisation with nothing to buy in an internal editor
      // frame, so there it links the stylesheet directly.
      fonts.stylesheets.map(url => allowScripts
        ? `<link rel="preload" as="style" href="${escapeAttr(url)}" onload="this.onload=null;this.rel='stylesheet'"><noscript><link rel="stylesheet" href="${escapeAttr(url)}"></noscript>`
        : `<link rel="stylesheet" href="${escapeAttr(url)}">`).join('')
    }${
      // The published page at render version 29 inlines its self-hosted
      // faces and preloads the body and heading files; the preview does the
      // same at every version (it changes how fonts load, not how text looks).
      fonts.facesCss ? `<style data-tr-fonts>${styleElementText(fonts.facesCss)}</style>` : ''
    }${fonts.preloads.map(url => `<link rel="preload" as="font" type="font/woff2" crossorigin href="${escapeAttr(url)}">`).join('')}${fonts.services.map(url => `<link rel="stylesheet" href="${escapeAttr(url)}">`).join('')}${fonts.plan.families.length ? `<style>${webfontFallbackCss(renderVersion, fonts.plan)}</style>` : ''}
${blockCss ? `<style data-blocks="1">${blockCss}</style>` : ''}
${editorCanvasId && blockCss?.includes('[data-clickable-card]') ? `<style data-editor-canvas-cards="1">${CLICKABLE_CARD_EDITOR_CSS}</style>` : ''}
${hideExtensionPlaceholders ? `<style data-tr-extension-mounts="1">${EXTENSION_PLACEHOLDER_HIDDEN_CSS}</style>` : ''}
${direction === 'rtl' ? `<style data-direction>${directionCss(direction, renderVersion)}</style>` : ''}
${siteStyles ? `<style data-site-styles="1">${platformLayer('styles', siteStyles, renderVersion)}</style>` : ''}
${footerSpacingCss(settings, page) ? `<style data-footer-spacing>${footerSpacingCss(settings, page)}</style>` : ''}
${settings.custom_css ? `<style data-site-css="1">${styleElementText(settings.custom_css)}</style>` : ''}
${page.custom_css ? `<style data-page-css="1">${styleElementText(page.custom_css)}</style>` : ''}
${layered ? '' : `<style data-site-base-css="1">${SITE_BASE_CSS}</style>`}
<style data-preview-ui="1">
.tr-banner{
  position:sticky;top:0;z-index:1000;
  display:flex;align-items:center;gap:1rem;
  padding:.5rem 1rem;
  font:500 13px/1.3 -apple-system,BlinkMacSystemFont,'Geist',sans-serif;
  background:#1f1f23;color:#fafafa;
  border-bottom:1px solid #2a2a30;
}
.tr-banner__pip{width:8px;height:8px;border-radius:999px;background:#f6c177;flex-shrink:0}
.tr-banner__meta{color:#a1a1aa;font-weight:400}
.tr-banner__spacer{flex:1}
.tr-banner a{color:#fafafa;text-decoration:underline;text-underline-offset:2px}
.tr-banner a.tr-banner__btn{
  background:#fafafa;color:#1f1f23;
  padding:.25rem .625rem;border-radius:6px;
  text-decoration:none;font-weight:500;
}
.tr-banner a.tr-banner__btn:hover{background:#fff;color:#1f1f23}
</style>
${activeHeaderBehavior(settings.header_behavior) ? `<style data-header-behavior="1">${platformLayer('content', HEADER_BEHAVIOR_CSS, renderVersion)}</style>` : ''}
${allowScripts ? settings.scripts_head ?? '' : ''}
${cookieConsentHtml && !consentPreset ? `<script data-cookie-consent-early="1">${buildConsentEarlyPaintRuntime()}</script>` : ''}
</head>
<body${Object.entries(args.bodyAttributes ?? {}).map(([name, value]) => ` ${name}="${escapeAttr(value)}"`).join('')}>
${banner ? renderBanner(banner) : ''}
${headerHtml ? withHeaderBehaviorAttribute(looksLikeSemanticTag(headerHtml, 'header') ? headerHtml : `<header class="site-header">${headerHtml}</header>`, settings.header_behavior) : ''}
<main class="${blocksBody ? 'page-content page-content--blocks' : 'page-content'}">${bodyHtml}</main>
${footerHtml ? (looksLikeSemanticTag(footerHtml, 'footer') ? footerHtml : `<footer class="site-footer">${footerHtml}</footer>`) : ''}
${embedHelp === false ? '' : `<script data-preview-embed-help-runtime="1">${previewEmbedHelpScript(page.language || settings.language)}</script>`}
${previewNavigationBridge ? `<script data-preview-navigation-bridge="1">${previewNavigationBridge}</script>` : ''}
${allowScripts ? `<script data-sticky-header="1">${STICKY_HEADER_RUNTIME_JS}</script>` : ''}
${allowScripts ? `<script data-early-image-loading="1">${EARLY_IMAGE_LOADING_RUNTIME_JS}</script>` : ''}
${allowScripts && inputModalityRuntime(renderVersion) ? `<script data-input-modality="1">${inputModalityRuntime(renderVersion)}</script>` : ''}
${allowScripts && activeHeaderBehavior(settings.header_behavior) === 'reveal_on_scroll_up' ? `<script data-header-behavior="1">${HEADER_BEHAVIOR_RUNTIME_JS}</script>` : ''}
${blockJs ? `<script data-blocks="1">(function(){var registry={};window.TyperollBlocks={register:function(id,init){registry[id]=init;},init:function(){Object.keys(registry).forEach(function(id){document.querySelectorAll('[data-block-type="'+id+'"]').forEach(function(el){try{registry[id](el,JSON.parse(el.getAttribute('data-block-data')||'{}'));}catch(e){console.error('[block init]',id,e);}});});}};${blockJs};window.TyperollBlocks.init();})();</script>` : ''}
${extensionRuntime ? `<script data-extension-runtime="1">${extensionRuntime}</script>` : ''}
${editorExtensionRuntime ? `<script data-editor-extension-runtime="1">${editorExtensionRuntime}</script>` : ''}
${editorCanvasId ? `<script data-editor-canvas-bridge="1">${editorCanvasBridgeScript(editorCanvasId, editorCanvasInteractive === true, editorCanvasParentOrigin)}</script>` : ''}
${allowScripts ? settings.scripts_body_end ?? '' : ''}
${cookieConsentHtml ?? ''}
</body>
</html>`;
}

function renderPreviewCookieConsent(settings: SiteSettings, language?: string, initialChoice?: 'all' | 'necessary', hasFooter = true): string {
  const text = settings.cookie_consent?.text;
  const bodyHtml = text ? sanitizeBody(text, settings.iframe_allowed_hosts) : undefined;
  // A preview without a footer partial has no footer for the "Cookie settings" link, so it keeps the floating button.
  return renderCookieConsent(settings.cookie_consent, bodyHtml, language, { initialChoice, renderVersion: resolveRenderVersion(settings.render_version), hasFooter });
}

function renderBanner(b: BannerArgs): string {
  const versionLabel = b.versionId === 'main' ? 'main' : `branch · ${b.versionId}`;
  const live = b.liveUrl ? ` · <a href="${escapeAttr(b.liveUrl)}" target="_blank" rel="noopener">Open live ↗</a>` : '';
  const editor = b.editorUrl
    ? `<a class="tr-banner__btn" href="${escapeAttr(b.editorUrl)}" target="_blank" rel="noopener">Edit ↗</a>`
    : '';
  return `<div class="tr-banner" role="status">
    <span class="tr-banner__pip" aria-hidden></span>
    <span>Preview</span>
    <span class="tr-banner__meta">${escapeHtml(b.path)} · ${escapeHtml(b.pageStatus)} · ${escapeHtml(versionLabel)}</span>
    <span class="tr-banner__spacer"></span>
    <span class="tr-banner__meta">Drafts and unpublished edits visible${live}</span>
    ${editor}
  </div>`;
}

/**
 * True when the partial's own HTML already starts with a semantic tag
 * matching `tag` — meaning the outer `<header>` / `<footer>` wrapper
 * the preview renderer adds by default would nest. The check is
 * intentionally permissive (whitespace + comments tolerated, attributes
 * allowed) so a partial body like `<header class="hero">…</header>` is
 * recognized.
 */
function looksLikeSemanticTag(html: string, tag: string): boolean {
  const re = new RegExp(`^\\s*(?:<!--[\\s\\S]*?-->\\s*)*<${tag}(?:\\s|>)`, 'i');
  return re.test(html);
}

function escapeHtml(s: string): string {
  return s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}
function escapeAttr(s: string): string {
  return escapeHtml(s).replaceAll('"', '&quot;');
}

function resolvePreviewMedia(html: string, orgId: string, siteId: string, opts: PreviewOptions, renderVersion: number) {
  return measureRequestStep('preview_media', () => resolvePreviewMediaDocument(html, orgId, siteId, opts, renderVersion));
}

async function resolvePreviewMediaDocument(html: string, orgId: string, siteId: string, opts: PreviewOptions, renderVersion: number) {
  const { applySiteMediaReplacements } = await import('./media/replacement');
  html = await applySiteMediaReplacements(html, orgId, siteId);
  // Images without alt text of their own take the media library's (render version 31), and crops keep each
  // picture's focal point, as published. A shared preview gets the focal points with its responsive images.
  const needsAlt = html.includes(LIBRARY_ALT_MARKER), needsFocal = !opts.sharedMediaToken && /<img\b|--bg-image:url\(/i.test(html);
  if (needsAlt || needsFocal) {
    const { applyMediaFocalPoints, buildMediaLookup, resolveLibraryAltMarkers } = await import('@typeroll/shared');
    const media = await getStore().listDocs<import('@typeroll/shared').Media>(paths.media(orgId, siteId), needsAlt ? undefined : { filters: [{ field: 'focal_point', op: '!=', value: null }] })
      .catch(fallBack('render-preview/resolvePreviewMediaDocument/listDocs', []));
    const lookup = buildMediaLookup(media);
    if (needsFocal) html = applyMediaFocalPoints(html, lookup, { renderVersion });
    if (needsAlt) html = resolveLibraryAltMarkers(html, lookup);
  }
  // A Site logo's hover animation is written into the page, as published. A shared preview does it with its responsive images.
  if (!opts.sharedMediaToken && html.includes(LOGO_ANIMATION_ATTRIBUTE)) {
    const { buildMediaLookup, logoAnimationUrls, resolveLogoAnimations } = await import('@typeroll/shared');
    const { previewLogoAnimations } = await import('./media/logo-animation');
    html = resolveLogoAnimations(html, buildMediaLookup(await previewLogoAnimations(orgId, siteId, logoAnimationUrls(html))));
  }
  if (/<a\b[^>]*href\s*=\s*["'][^"']*(?:\.(?:pdf|docx?|xlsx|pptx)(?:[?#"'])|\/api\/sites\/[^/]+\/media\/)/i.test(html)) {
    const { rewritePreviewFileLinks } = await import('./preview-media');
    const { OFFICE_DOCUMENT_TYPES } = await import('@typeroll/shared');
    const media = await getStore().listDocs<import('@typeroll/shared').Media>(paths.media(orgId, siteId), { filters: [{ field: 'mime_type', op: 'in', value: ['application/pdf', ...Object.keys(OFFICE_DOCUMENT_TYPES)] }] });
    const { getSiteDomains } = await import('./publishing/domain-config');
    const domains = await getSiteDomains(orgId, siteId);
    const host = domains.active?.website_host;
    html = rewritePreviewFileLinks(html, media, opts.browseRoot, host ? `https://${host}` : undefined);
  }
  if (opts.sharedMediaToken) return html;
  const { authorizePreviewMedia } = await import('./publishing/media-storage');
  return authorizePreviewMedia(html, orgId, siteId);
}

async function previewFormSource(orgId: string, siteId: string, blockRegistry: ReturnType<typeof buildCoreBlockRegistry>, settings: SiteSettings, assetBlocks: Block[]) {
    const { readOrganizationAccess } = await import('./organization-access');
    const access = await readOrganizationAccess(orgId);
    const { renderFormHtml, formPresentationOptions } = await import('@typeroll/shared');
    const { formSubmitUrl } = await import('./forms-signing');
    const { resolveAppFormEndpoint } = await import('./apps/form-endpoint');
    type F = import('@typeroll/shared').Form;
    let forms: F[] = [];
    try { forms = await getStore().listDocs<F>(paths.forms(orgId, siteId)); } catch (error) { logSkipped('render-preview/previewFormSource/listDocs', error); forms = []; }
    const byId = new Map(forms.map((f) => [f.id, f]));
    const endpoints = new Map<string, Awaited<ReturnType<typeof resolveAppFormEndpoint>> | Error>(await Promise.all(forms.map(async form => {
      try { return [form.id, await resolveAppFormEndpoint(form, { orgId, siteId, portalUrl: (process.env.PORTAL_PUBLIC_URL ?? '').replace(/\/$/, '') })] as const; }
      catch (error) { return [form.id, error instanceof Error ? error : new Error('Form app unavailable')] as const; }
    })));
    return (formId: string, block?: FormBlockOptions) => {
      const form = byId.get(formId);
      if (!form || (form.steps?.length ?? 0) === 0) return undefined;
      assetBlocks.push(...form.steps!.flatMap((step) => step.blocks ?? []));
      // Same resolver the deploy runner uses, so an app-backed form whose
      // app is unavailable fails here as it would on publish.
      const appEndpoint = endpoints.get(form.id);
      if (appEndpoint instanceof Error) throw appEndpoint;
      // Every preview surface (editor canvas, preview links, page and
      // revision previews, get_page_preview) renders forms in preview mode:
      // the runtime simulates submission and sends nothing. No token is
      // minted, and even a no-JS post goes to the core endpoint, which
      // refuses the preview marker — never to an app's endpoint.
      return renderFormHtml(form, { submit_url: formSubmitUrl(), submit_token: null, preview: true, preview_requires_upgrade: access.state === 'free' }, {
        // The core/form block's width, alignment and submit button settings (render version 16).
        ...formPresentationOptions(block),
        registry: blockRegistry,
        lang: (settings as { language?: string }).language,
        renderVersion: resolveRenderVersion(settings.render_version),
        submit_label: block?.submit_label,
      });
    };

}
