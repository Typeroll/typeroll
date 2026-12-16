import { selectChangedRoutes } from './publication-route-cache.mjs';
import { getDerivedDataUrl, getDerived, buildBacklinks, buildMenuPages, buildPageSource, getBuildNow, getBuildYear, getSiteFields, getSnippetFiles, getAllPages, getMediaLookup, getSiteSettings, getContentTypes, getBlockTypes, getPageTemplate, getPages, getPartials, pageForFacet, isHomePage, urlFor } from './content';
import { queryDerivedSource, siteFieldClockHtml, snippetReceipt, snippetSourceFrom, pageNavigation, buildCoreBlockRegistry, composePageWithTemplate, findPaginatedListing, findCategoryListing, globalBlockSourceFromPartials, inlineGlobalBlocks, CATEGORY_PAGES_RENDER_VERSION, resolveRenderVersion, categoryValues, categoryPageMetadata, categoryPageUrl, planCategoryRoutes, facetRoutes, pageBreadcrumbs, pageContentValues, siteContext, COMPOSED_LIST_PAGES_RENDER_VERSION, categoryCurrent, categoryUrl, rendersTaxonomies, rendersArchivePageSeo } from '@typeroll/shared';
import type { Block, CategoryListing, CategoryScope, FacetRoute, Page, PaginatedListingPlan } from '@typeroll/shared';

// A taxonomy page IS a page — synthetic Page doc, optional PageTemplate,
// same block pipeline. It only differs in carrying a facet scope that
// listing blocks inherit, so it rides PageProps rather than forking the
// renderer into a third branch.
// A category page (render version 37) is a generated route of its list Page
// too: the list Page, with the category shown in `category.current`.
// A list Page whose category page addresses other routes already have lists
// them in `category_conflicts`, which publication validation reports.
export type CategoryConflict = { path: string; page_id: string; title: string };
// On a site with a taxonomy (render version 37) every route also carries
// `taxonomy_archives`: the ids of the taxonomies whose term archive pages
// this build generates, so field lists and menus link only to pages that exist.
export type PageProps = { page: Page; breadcrumbs: ReturnType<typeof pageBreadcrumbs>; pageNum?: number; facet?: FacetRoute; category?: CategoryScope; category_conflicts?: CategoryConflict[]; taxonomy_archives?: string[] };


export async function getSiteRoutes() {
  const pages = await getAllPages({ includeUnlisted: true });
  const routeSettings = await getSiteSettings();
  const routeTypes = await getContentTypes();
  // urlFor honours the optional `path` field (C6 nested-URL support),
  // falling back to "/" + slug. Strip the leading slash for Astro's
  // `[...slug]` rest-param.
  const pageRoutes = pages.map((page) => ({
    params: { slug: isHomePage(page) ? undefined : urlFor(page, routeSettings.trailing_slash).replace(/^\/+|\/+$/g, '') },
    props: { page, breadcrumbs: pageBreadcrumbs(page, pages, routeSettings.trailing_slash ?? 'always', routeTypes.find(type => type.id === page.content_type)) },
  }));

  // Archive pagination: a page whose block tree holds a collection listing
  // with `paginate` set gets /page/2/, /page/3/… sibling routes. The
  // repeater slices per page and renders the pager; this only decides HOW
  // MANY pages exist (same item query the renderer runs).
  const occupied = new Set(pageRoutes.map(route => route.params.slug ?? ''));
  const archiveRegistry = buildCoreBlockRegistry();
  for (const bt of await getBlockTypes()) archiveRegistry.set(bt.id, bt);
  const archiveSource = await buildPageSource();
  const archiveRoutes: Array<{ params: { slug: string }; props: PageProps }> = [];
  // Render version 37: Pages whose list generates category pages, planned
  // after every other route so a Page or an existing generated route wins.
  const categoryListings: Array<{ page: Page; listing: CategoryListing; scope: CategoryScope; ownRoute?: { props: PageProps } }> = [];
  // From render version 37 the list may also sit in a global block the Page
  // (or its template) shows; earlier versions never read global blocks here.
  const globalBlocks = resolveRenderVersion(routeSettings.render_version) >= CATEGORY_PAGES_RENDER_VERSION
    ? globalBlockSourceFromPartials((await getPartials()).freeBlocks) : undefined;
  // From render version 37 a paginated list inside a custom block type is
  // planned as the Page renders it: the instance's props and its show-if
  // conditions read the Page's values and the site (as [...slug].astro).
  const composedLists = resolveRenderVersion(routeSettings.render_version) >= COMPOSED_LIST_PAGES_RENDER_VERSION;
  const planSite = composedLists ? siteContext(routeSettings as unknown as Record<string, unknown>, getBuildYear(), await getSiteFields()) : undefined;
  // A list over a field linked to a site taxonomy plans its terms' archive pages at the taxonomy's address.
  const taxonomies = archiveSource.taxonomy;
  for (const page of pages) {
    if (page.content_mode !== 'blocks' || !page.blocks?.length) continue;
    let effectiveBlocks: Block[] = page.blocks;
    if (page.template) {
      const tpl = await getPageTemplate(page.template);
      if (tpl?.blocks?.length) effectiveBlocks = composePageWithTemplate(tpl.blocks, page.blocks);
    }
    const shownBlocks = inlineGlobalBlocks(effectiveBlocks, globalBlocks);
    const categoryListing = findCategoryListing(shownBlocks, archiveRegistry, routeSettings.render_version, page.id, taxonomies);
    let categoryScope: CategoryScope | undefined;
    if (categoryListing) {
      const own = urlFor(page, routeSettings.trailing_slash);
      categoryScope = { block_id: categoryListing.block_id, listing_url: own.endsWith('/') ? own : `${own}/` };
      // The list page shows the links to its categories.
      const ownRoute = pageRoutes.find(route => route.props.page === page);
      categoryListings.push({ page, listing: categoryListing, scope: categoryScope, ownRoute });
      // `{{category.…}}` in its SEO title or description is empty on the list page itself.
      const metadata = categoryPageMetadata(page, categoryScope);
      if (ownRoute) Object.assign(ownRoute.props, { category: categoryScope, ...(Object.keys(metadata).length ? { page: { ...page, ...metadata } } : {}) });
    }
    // A paginated list with category pages in a global block gets its list
    // page's archive pages too, which its pager links to.
    const plan: PaginatedListingPlan | undefined = composedLists
      ? { context: { page: pageContentValues(page), site: planSite }, pageSource: archiveSource }
      : undefined;
    const listing = findPaginatedListing(effectiveBlocks, archiveRegistry, routeSettings.render_version, plan)
      ?? (categoryListing && categoryListing.per_page > 0 && shownBlocks !== effectiveBlocks ? findPaginatedListing(shownBlocks, archiveRegistry, routeSettings.render_version, plan) : null);
    if (!listing) continue;
    const total = archiveSource({
      content_type: listing.content_type,
      ...(listing.content_types ? { content_types: listing.content_types } : {}),
      sort_by: listing.sort_by,
      sort_order: listing.sort_order,
      filter_field: listing.filter_field,
      filter_value: listing.filter_value,
      filter_values: listing.filter_values,
    }).length;
    const totalPages = Math.ceil(total / listing.per_page);
    const base = isHomePage(page) ? '' : `${urlFor(page, routeSettings.trailing_slash).replace(/^\/+|\/+$/g, '')}/`;
    for (let n = 2; n <= totalPages; n++) {
      const slug = `${base}page/${n}`;
      if (occupied.has(slug)) continue;
      occupied.add(slug);
      archiveRoutes.push({
        params: { slug },
        props: { page: categoryScope ? { ...page, ...categoryPageMetadata(page, categoryScope) } : page, breadcrumbs: pageBreadcrumbs(page, pages, routeSettings.trailing_slash ?? 'always', routeTypes.find(type => type.id === page.content_type)), pageNum: n, ...(categoryScope ? { category: categoryScope } : {}) },
      });
    }
  }

  const reservedSlugs = new Set([...pageRoutes, ...archiveRoutes].map(route => route.params.slug ?? ''));

  // Taxonomy pages. Generated per collection from its declared facets; the
  // min_items filters by record count; editorial quality remains a separate decision.
  const facetEntries: Array<{ params: { slug: string }; props: PageProps }> = [];
  for (const coll of [...routeTypes].sort((a, b) => a.id.localeCompare(b.id))) {
    if (!coll.facets?.length) continue;
    const published = (await getPages()).filter(page => page.content_type === coll.id && page.status === 'published').map(page => ({ ...pageContentValues(page), id: page.id }));
    for (const route of facetRoutes(coll, published)) {
      const slug = route.path.replace(/^\/+|\/+$/g, '');
      // Real pages and collection items always win a path collision, same
      // rule that already protects item routes.
      if (reservedSlugs.has(slug)) continue;
      reservedSlugs.add(slug);
      facetEntries.push({
        params: { slug },
        props: {
          page: pageForFacet(coll, route),
          breadcrumbs: [{ label: route.filters.map((filter) => filter.value).join(' / '), href: route.path, current: true }],
          facet: route,
        },
      });
    }
  }

  // Category pages (render version 37): /<list>/<segment>/<value>/ and its
  // /page/N/, from the same query and values the list renders. A path that
  // a Page, an archive page or a facet already has is skipped, and with its
  // first page the whole category; the list Page records the conflict.
  const categoryEntries: Array<{ params: { slug: string }; props: PageProps }> = [];
  const occupants = new Map([...pageRoutes, ...archiveRoutes, ...facetEntries].map(route => [route.params.slug ?? '', route.props.page]));
  // A taxonomy's archive pages come from the first list over a field linked
  // to it, whichever content types that list shows; later lists link to them.
  const taxonomyArchives = new Set<string>();
  const archiveSeo = rendersArchivePageSeo(routeSettings.render_version);
  for (const { page, listing, scope, ownRoute } of categoryListings) {
    const taxonomy = listing.settings.taxonomy;
    if (taxonomy) {
      if (taxonomyArchives.has(taxonomy.id)) continue;
      taxonomyArchives.add(taxonomy.id);
    }
    const conflicts: CategoryConflict[] = [];
    const taken = new Set<string>();
    const items = archiveSource(listing.query);
    const { values } = categoryValues(items, listing.settings, archiveSource);
    const listingPath = isHomePage(page) ? '' : urlFor(page, routeSettings.trailing_slash).replace(/^\/+|\/+$/g, '');
    const crumbs = pageBreadcrumbs(page, pages, routeSettings.trailing_slash ?? 'always', routeTypes.find(type => type.id === page.content_type));
    for (const route of planCategoryRoutes(listingPath, listing.settings, values, listing.per_page)) {
      if (taken.has(route.slug)) continue;
      if (reservedSlugs.has(route.route)) {
        const occupant = occupants.get(route.route);
        if (route.page === 1) taken.add(route.slug);
        if (occupant && occupant.id !== page.id) conflicts.push({ path: `/${route.route}${routeSettings.trailing_slash === 'never' ? '' : '/'}`, page_id: occupant.id, title: occupant.title ?? '' });
        continue;
      }
      reservedSlugs.add(route.route);
      const current: CategoryScope = { ...scope, current: categoryCurrent(route) };
      categoryEntries.push({
        params: { slug: route.route },
        props: {
          // The list Page in its own layout, titled by the category. Its
          // hreflang alternates name the list page, not this category. A
          // term's archive page is its own canonical address (it does not
          // inherit the list Page's canonical_url), and while no Page has the
          // term it is noindex, so it stays out of search and the sitemap.
          page: { ...page, ...categoryPageMetadata(page, current), alternates: undefined,
            ...(taxonomy && archiveSeo ? { canonical_url: undefined, ...(route.count === 0 ? { noindex: true } : {}) } : {}) },
          breadcrumbs: [
            ...crumbs.map(crumb => ({ ...crumb, current: false })),
            { label: route.label, href: categoryUrl(listing.settings, scope.listing_url, route.slug, 1, routeSettings.trailing_slash ?? 'always'), current: true },
          ],
          category: current,
        },
      });
    }
    if (conflicts.length && ownRoute) ownRoute.props.category_conflicts = conflicts;
  }

  const routes: Array<{ params: { slug: string | undefined }; props: PageProps }> = [...pageRoutes, ...archiveRoutes, ...facetEntries, ...categoryEntries];
  // Render version 37: a site with a taxonomy tells every route which term archives exist.
  if (rendersTaxonomies(routeSettings.render_version) && (taxonomies?.all.length ?? 0) > 0) {
    const archives = [...taxonomyArchives].sort();
    for (const route of routes) route.props.taxonomy_archives = archives;
  }
  return routes;
}

/** Only the page renderer uses this filter; sitemap keeps the complete inventory. */
export async function getChangedSiteRoutes() {
  const routes = await getSiteRoutes();
  if (!process.env.TYPEROLL_RENDER_CACHE_WORK) return routes;
  const pages = await getAllPages();
  const types = await getContentTypes();
  const settings = await getSiteSettings();
  const derived = await getDerived();
  const dataUrl = await getDerivedDataUrl();
  const siteFieldsDoc = await getSiteFields();
  const snippets = snippetSourceFrom(await getSnippetFiles());
  return selectChangedRoutes(routes, {
    derived: (config: Parameters<typeof queryDerivedSource>[1]) => config.source === '$data_url' ? [{ url: dataUrl }] : queryDerivedSource(derived, config),
    media: await getMediaLookup(),
    query: await buildPageSource(), backlinks: await buildBacklinks(), menuPages: await buildMenuPages(),
    // The receipts of site fields (content.ts buildSiteFields) and of date-dependent output.
    siteFields: () => siteFieldsDoc, clock: (input: Parameters<typeof siteFieldClockHtml>[0]) => siteFieldClockHtml(input, getBuildNow()),
    snippet: (id: string) => snippetReceipt(snippets(id), getBuildNow()),
    navigation: (id: string) => {
      const page = routes.find(route => route.props.page.id === id)?.props.page;
      const type = page && types.find(type => type.id === (page.content_type ?? 'page'));
      return page && type ? pageNavigation(page, type, pages, settings.trailing_slash) : {};
    },
  }, settings.trailing_slash);
}
