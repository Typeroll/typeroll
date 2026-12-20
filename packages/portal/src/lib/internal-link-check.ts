import {
  applyTrailingSlash,
  collectLinks,
  externalRoutesError,
  isDemoSite,
  linkFragmentIssue,
  linkHasBinding,
  linkIssueSeverity,
  linkScheme,
  linkSyntaxIssue,
  linkTargetIssue,
  normalizeLinkPath,
  resolveContentPage,
  withConventionalRootHome,
  DEFAULT_CONTENT_TYPE,
  pageContentValues,
  facetRoutes,
  matchRedirect,
  paths,
  sortRedirectsForEmit,
  rendersTaxonomies,
  siteTaxonomies,
  termArchiveUrl,
  TERM_BLOCK_FIELDS,
} from '@typeroll/shared';
import type {
  ContentType,
  LinkIssueCode,
  LinkIssueSeverity,
  LinkTargetResult,
  Media,
  Menu,
  MenuItem,
  Page,
  PageTemplate,
  Partial as PartialDoc,
  Redirect,
  Site,
  SiteSettings,
} from '@typeroll/shared';
import type { ReadWriteStore } from './datastore';
import { createPageAnchorIndex, fragmentResolves } from './page-anchor-ids';
import { pageUrlFromDoc } from './page-paths';
import { publicUrlsFor } from './site-public-urls';
import { vstore } from './version-store';

export interface BrokenInternalLink {
  from: string;
  href: string;
  resolved_path: string;
  /**
   * `missing_page`: a menu item links to a page id that does not exist.
   * `missing_fragment`: the Page at `resolved_path` exists but has no element
   * whose id is `fragment` (same-page `#x` links resolve to their own Page).
   */
  reason: 'missing_route' | 'broken_redirect' | 'redirect_loop' | 'invalid_url' | 'missing_page' | 'missing_fragment';
  /** The link's `#fragment` without `#`, on `missing_fragment` only. */
  fragment?: string;
}

/**
 * One finding of the shared link rules (`@typeroll/shared` link-validation),
 * with where it is. `severity: 'error'` is exactly what post-build publication
 * validation refuses; warnings never block.
 */
export interface LinkIssue {
  code: LinkIssueCode;
  severity: LinkIssueSeverity;
  message: string;
  /** `page:<id>`, `partial:<id>`, `template:<id>`, `menu:<id>` or `term:<content type>.<field>.<term id>` (a term's own blocks). */
  from: string;
  href: string;
  /** The in-site path the link resolves to, when it is in-site. */
  resolved_path: string | null;
  fragment?: string;
  page_id: string | null;
  page_title: string | null;
  /** The linking Page's address. */
  path: string | null;
  block_id: string | null;
  block_type: string | null;
  field: string | null;
}

export interface InternalLinkReport {
  checked_links: number;
  unique_internal_links: number;
  valid_links: number;
  redirected_links: number;
  broken_links: number;
  broken: BrokenInternalLink[];
  draft_sources: string[];
  unpublished_targets: Array<{ from: string; href: string; resolved_path: string; page_id: string }>;
  routes: number;
  resources_scanned: number;
  /**
   * Every finding of the shared link rules on what a publication of this
   * version contains (draft Pages are left out), malformed URLs included.
   */
  issues: LinkIssue[];
  /** Findings that block a publication (`severity: 'error'`). */
  error_count: number;
  warning_count: number;
  /** Resolved internal links by source, only with `includeLinks` (used for orphan-page checks). */
  links?: Array<{ from: string; path: string }>;
}

interface LinkPart { value: unknown; field: string; mayNotRender?: boolean }
interface LinkSource { label: string; parts: LinkPart[]; basePath: string; page?: Page; live: boolean }

/** Version content the link rules read. */
export interface LinkContent {
  pages: Page[];
  partials: PartialDoc[];
  templates: PageTemplate[];
  redirects: Redirect[];
  menus: Menu[];
  contentTypes: ContentType[];
  /**
   * The site's media; null when not read (the pre-build gate). Links to files
   * are never errors before the build, which checks them after media
   * preparation: with null they are left out, otherwise one not found among
   * the media is a `link_target_unverified` warning.
   */
  media: Media[] | null;
  settings: SiteSettings | null | undefined;
  site: Site;
}

/**
 * A Page's values of fields its content type defines. A value left behind by
 * a removed field is never rendered, so its links are not checked.
 */
function definedFields(page: Page, type: ContentType | undefined): Page['fields'] {
  if (!type || !page.fields) return page.fields;
  const names = new Set(type.fields.map(field => field.name));
  return Object.fromEntries(Object.entries(page.fields).filter(([name]) => names.has(name)));
}

/** Check internal hrefs entirely against the versioned datastore snapshot.
 * No deployed site or network request is needed. */
export async function checkInternalLinks(args: {
  store: ReadWriteStore;
  orgId: string;
  siteId: string;
  versionId: string;
  site: Site & { id: string };
  includeLinks?: boolean;
  /** Check `#fragment`s against the target Page's rendered ids (default true). */
  fragments?: boolean;
}): Promise<InternalLinkReport> {
  const { store, orgId, siteId, versionId } = args;
  const checkFragments = args.fragments !== false;
  const [pages, partials, contentTypes, templates, redirects, media, settings, menus, blockTypes, siteFields] = await Promise.all([
    vstore.pages(orgId, siteId, versionId),
    vstore.partials(orgId, siteId, versionId),
    vstore.contentTypes(orgId, siteId, versionId),
    vstore.pageTemplates(orgId, siteId, versionId),
    vstore.redirects(orgId, siteId, versionId),
    store.listDocs<Media>(paths.media(orgId, siteId)),
    vstore.settings(orgId, siteId, versionId),
    vstore.menus(orgId, siteId, versionId),
    checkFragments ? vstore.blockTypes(orgId, siteId, versionId) : [],
    checkFragments ? vstore.siteFields(orgId, siteId, versionId) : null,
  ]);
  const anchorsOf = checkFragments ? createPageAnchorIndex({
    pages, contentTypes, templates, partials, blockTypes, menus, settings, siteFields: siteFields ?? { groups: [], values: {} },
  }) : null;
  return linkReport({ pages, partials, templates, redirects, menus, contentTypes, media, settings, site: args.site }, { includeLinks: args.includeLinks, anchorsOf });
}

/**
 * The link rules on version content already in memory: what
 * `check_internal_links` reports, and what the pre-build publication gate
 * blocks on (`issues` with `severity: 'error'`).
 */
export function linkReport(content: LinkContent, options: { includeLinks?: boolean; anchorsOf?: ((page: Page) => Set<string> | null) | null } = {}): InternalLinkReport {
  const { partials, contentTypes, templates, redirects, media, settings, menus } = content;
  // A Home seeded without a path is served at "/" (as the publication does).
  const pages = withConventionalRootHome(content.pages, contentTypes).pages;
  const anchorsOf = options.anchorsOf ?? null;
  const trailingSlash = settings?.trailing_slash ?? 'always';
  const { routes, origins: internalOrigins, allPages, livePages } = siteRoutes({ pages, contentTypes, media: media ?? [], site: content.site });
  const drafts = new Map(allPages.filter(page => page.status !== 'published' && page.status !== 'unlisted').map(page => [normalizeRoute(page.path!), page.id]));
  const demo = isDemoSite(content.site);
  const owners = externalRoutesError(settings?.external_routes) ? new Map<string, string>()
    : new Map((settings?.external_routes ?? []).map(entry => [normalizeRoute(entry.path), entry.owner]));

  const sources: LinkSource[] = [];
  const typesById = new Map([[DEFAULT_CONTENT_TYPE.id, DEFAULT_CONTENT_TYPE], ...contentTypes.map(type => [type.id, type] as const)]);
  const liveIds = new Set(livePages.map(page => page.id));
  for (const page of allPages) {
    sources.push({
      label: `page:${page.id}`,
      parts: [bodyPart(page), { value: definedFields(page, typesById.get(page.content_type ?? 'page')), field: 'fields', mayNotRender: true }],
      basePath: applyTrailingSlash(pageUrlFromDoc(page), trailingSlash),
      page,
      live: liveIds.has(page.id),
    });
  }
  for (const partial of partials.filter((entry) => entry.status === 'published')) {
    sources.push({ label: `partial:${partial.id}`, parts: [bodyPart(partial)], basePath: '/', live: true });
  }
  // A publication carries only the templates its Pages and facet routes use (static-publication.mjs).
  const usedTemplates = new Set([...livePages.map(page => page.template), ...contentTypes.flatMap(type => (type.facets ?? []).map(facet => facet.template))].filter(Boolean));
  for (const template of templates.filter((entry) => entry.status === 'published')) {
    sources.push({ label: `template:${template.id}`, parts: [{ value: template.blocks, field: 'blocks' }], basePath: '/', live: usedTemplates.has(template.id) });
  }
  // A taxonomy term's own blocks show on its archive page from render version 37; their links resolve from there.
  for (const taxonomy of siteTaxonomies(settings)) for (const term of taxonomy.terms) {
    const parts = TERM_BLOCK_FIELDS.filter(key => term[key]?.length).map(key => ({ value: term[key], field: key }));
    if (parts.length) sources.push({ label: `term:${taxonomy.id}.${term.id}`, parts, basePath: termArchiveUrl(taxonomy, term.slug, 1, trailingSlash), live: rendersTaxonomies(settings?.render_version) });
  }
  // Menu addresses are checked like any other href; page items below.
  for (const menu of menus) sources.push({ label: `menu:${menu.id}`, parts: [{ value: urlItems(menu.items), field: 'items' }], basePath: '/', live: true });
  const sortedRedirects = sortRedirectsForEmit(redirects);
  const broken: BrokenInternalLink[] = [];
  const unpublished: InternalLinkReport['unpublished_targets'] = [];
  const issues: LinkIssue[] = [];
  let checkedLinks = 0;
  let validLinks = 0;
  let redirectedLinks = 0;
  const unique = new Set<string>();
  const links: Array<{ from: string; path: string }> = [];
  // Fragment targets: live Pages by route, each rendered once on first use.
  const pagesByRoute = new Map(livePages.map(page => [normalizeRoute(page.path!), page]));
  const resolvesOn = (target: Page | undefined, fragment: string): boolean | null => {
    if (!anchorsOf || !target) return null;
    const ids = anchorsOf(target);
    return ids === null ? null : fragmentResolves(fragment, ids);
  };
  for (const source of sources) {
    // What one href resolves to, once per source; each occurrence adds its own location.
    const verdicts = new Map<string, { path: string | null; target: { code: LinkIssueCode; message: string; mayNotRender?: boolean } | null; fragment?: string }>();
    const evaluate = (href: string) => {
      const fragment = fragmentOf(href);
      // A bare `#x` points into the Page that contains it. Partials, templates
      // and menus appear on many Pages, so only Page bodies are checked here.
      if (href.trim().startsWith('#')) {
        // `#` alone is a placeholder that scrolls to the top; `#{{…}}` is a binding.
        if (!source.page || !anchorsOf || !fragment || fragment.includes('{')) return null;
        const path = normalizeRoute(source.page.path!);
        checkedLinks++;
        unique.add(path);
        if (resolvesOn(source.page, fragment) === false) {
          broken.push({ from: source.label, href, resolved_path: path, reason: 'missing_fragment', fragment });
          return { path, fragment, target: linkFragmentIssue({ href, fragment, resolves: false, targetPath: path })! };
        }
        validLinks++;
        return { path, target: null };
      }
      const parsed = internalPath(href, internalOrigins, source.basePath);
      if (parsed === null) return null;
      checkedLinks++;
      unique.add(parsed);
      if (parsed === '__invalid__') {
        broken.push({ from: source.label, href, resolved_path: href, reason: 'invalid_url' });
        return { path: null, target: targetIssue({ invalid: true }, href, href) };
      }
      const resolved = resolveRoute(parsed, routes, sortedRedirects);
      if (resolved.ok) {
        if (!resolved.redirected && options.includeLinks) links.push({ from: source.label, path: parsed });
        // A redirect keeps the fragment, so it must exist on the final Page.
        if (resolved.path !== null && fragment && resolvesOn(pagesByRoute.get(resolved.path), fragment) === false) {
          broken.push({ from: source.label, href, resolved_path: resolved.path, reason: 'missing_fragment', fragment });
          const sourcePath = source.page ? normalizeRoute(source.page.path!) : null;
          const sourceHas = sourcePath !== null && sourcePath !== resolved.path && resolvesOn(source.page, fragment) === true;
          return { path: resolved.path, fragment, target: linkFragmentIssue({ href, fragment, resolves: false, targetPath: resolved.path, sourcePath, sourceHasFragment: sourceHas })! };
        }
        validLinks++;
        if (resolved.redirected) { redirectedLinks++; return { path: parsed, target: targetIssue({ file: true, redirected: true }, href, parsed) }; }
        return { path: parsed, target: null };
      }
      if (drafts.has(resolved.path) && ['missing_route', 'broken_redirect'].includes(resolved.reason)) {
        unpublished.push({ from: source.label, href, resolved_path: resolved.path, page_id: drafts.get(resolved.path)! });
        const issue = targetIssue({ redirected: resolved.reason === 'broken_redirect' }, href, resolved.path, { demo });
        return { path: resolved.path, target: issue && issue.code === 'link_target_missing' ? { ...issue, message: `Link to a page that is not published: ${href} (page ${drafts.get(resolved.path)}). Publish the page or change the link.` } : issue };
      }
      broken.push({ from: source.label, href, resolved_path: resolved.path, reason: resolved.reason });
      if (resolved.reason === 'redirect_loop') return { path: resolved.path, target: targetIssue({ loop: true }, href, resolved.path) };
      // Files (media and generated files) and archive pagination are known only once the build ran.
      if (unverifiable(resolved.path, routes)) {
        if (media === null) return { path: resolved.path, target: null };
        return { path: resolved.path, target: { code: 'link_target_unverified' as const, message: `In-site link to ${resolved.path}, which is not a Page or a media file of this site. The build checks it after media preparation.` } };
      }
      return { path: resolved.path, target: targetIssue({ redirected: resolved.reason === 'broken_redirect' }, href, resolved.path, { demo, owner: owners.get(resolved.path) }) };
    };
    const seen = new Set<string>();
    for (const part of source.parts) {
      for (const link of collectLinks(part.value, { field: part.field, mayNotRender: part.mayNotRender })) {
        if (!verdicts.has(link.href)) verdicts.set(link.href, evaluate(link.href) ?? { path: null, target: null });
        const verdict = verdicts.get(link.href)!;
        const key = JSON.stringify([link.href, link.block?.id ?? null, link.field]);
        if (!source.live || seen.has(key)) continue;
        seen.add(key);
        const at = { from: source.label, href: link.href, page_id: source.page?.id ?? null, page_title: source.page?.title ?? null,
          path: source.page ? applyTrailingSlash(pageUrlFromDoc(source.page), trailingSlash) : null,
          block_id: link.block?.id ?? null, block_type: link.block?.type ?? null, field: link.field || null };
        const syntax = linkSyntaxIssue(link.href, { attribute: link.attribute });
        const mayNotRender = link.mayNotRender;
        if (syntax && syntax.code !== verdict.target?.code) {
          issues.push({ ...at, code: syntax.code, severity: linkIssueSeverity(syntax.code, { mayNotRender }), message: syntax.message, resolved_path: verdict.path });
        }
        if (verdict.target) {
          issues.push({ ...at, code: verdict.target.code, severity: linkIssueSeverity(verdict.target.code, { mayNotRender }), message: verdict.target.message,
            resolved_path: verdict.path, ...(verdict.fragment ? { fragment: verdict.fragment } : {}) });
        }
      }
    }
  }

  // Menu page items link by page id: a deleted page is broken, a page that is
  // not published (menus leave out unlisted pages too) is an unpublished
  // target, and a published page counts as a link to its path
  // (with its children for a page-children item, and every top-level page
  // for a menu that adds new pages automatically). The menu leaves such an
  // item out, so these findings never block a publication.
  const byId = new Map(allPages.map(page => [page.id, page]));
  const listed = (page: Page) => page.status === 'published';
  for (const menu of menus) {
    const from = `menu:${menu.id}`;
    const menuIssue = (id: string, path: string | null, message: string): LinkIssue => ({ code: 'link_target_missing', severity: linkIssueSeverity('link_target_missing', { mayNotRender: true }),
      message, from, href: `page:${id}`, resolved_path: path, page_id: null, page_title: null, path: null, block_id: null, block_type: null, field: 'items' });
    for (const item of pageItems(menu.items)) {
      const id = item.page_id ?? '';
      const page = byId.get(id);
      checkedLinks++;
      if (!page) {
        broken.push({ from, href: `page:${id}`, resolved_path: '', reason: 'missing_page' });
        issues.push(menuIssue(id, null, `Menu ${menu.id} links to page ${id}, which does not exist. The menu leaves the item out.`));
        continue;
      }
      const path = normalizeRoute(page.path!);
      unique.add(path);
      if (!listed(page)) {
        unpublished.push({ from, href: `page:${id}`, resolved_path: path, page_id: id });
        issues.push(menuIssue(id, path, `Menu ${menu.id} links to page ${id} (${path}), which is not published. The menu leaves the item out.`));
        continue;
      }
      validLinks++;
      if (!options.includeLinks) continue;
      links.push({ from, path });
      if (item.type === 'children') for (const child of allPages.filter(entry => entry.parent === id && listed(entry))) links.push({ from, path: normalizeRoute(child.path!) });
    }
    if (menu.auto_add_pages && options.includeLinks) {
      for (const page of allPages.filter(entry => !entry.parent && listed(entry) && normalizeRoute(entry.path!) !== '/')) links.push({ from, path: normalizeRoute(page.path!) });
    }
  }

  const errorCount = issues.filter(issue => issue.severity === 'error').length;
  return {
    checked_links: checkedLinks,
    unique_internal_links: unique.size,
    valid_links: validLinks,
    redirected_links: redirectedLinks,
    broken_links: broken.length,
    broken,
    unpublished_targets: unpublished,
    draft_sources: allPages.filter(page => page.status !== 'published' && page.status !== 'unlisted').map(page => `page:${page.id}`),
    routes: routes.size,
    resources_scanned: sources.length,
    issues,
    error_count: errorCount,
    warning_count: issues.length - errorCount,
    ...(options.includeLinks ? { links } : {}),
  };
}

/** The shared verdict on a resolved target, with its message. */
function targetIssue(result: LinkTargetResult, href: string, path: string, options: { demo?: boolean; owner?: string | null } = {}): { code: LinkIssueCode; message: string } | null {
  const issue = linkTargetIssue(result, options);
  if (!issue) return null;
  const messages: Partial<Record<LinkIssueCode, string>> = {
    link_invalid: `Malformed link: ${JSON.stringify(href)} is not a valid URL. The build refuses it.`,
    link_redirect_loop: `Link ends in a redirect loop: ${href} (at ${path}).`,
    link_target_missing: `Broken internal link: ${href} (no page, file or redirect at ${path}).`,
    link_redirected: `Link redirects: ${href}. Link to the final destination where appropriate.`,
    link_target_planned: `Planned page on a demo site: ${path} is not built yet.`,
    link_target_owned_elsewhere: `Link to ${path}, which ${options.owner ?? 'another deployment'} serves; it is not checked here.`,
  };
  return { code: issue.code, message: messages[issue.code] ?? href };
}

/** File types a site serves besides its Pages: media, documents, generated text and feeds. */
const FILE_EXTENSION = /\.(?:pdf|jpe?g|png|gif|webp|avif|svg|ico|bmp|tiff?|heic|mp4|m4v|webm|mov|mp3|m4a|wav|ogg|oga|flac|txt|md|xml|json|csv|zip|gz|rar|7z|docx?|xlsx?|pptx?|odt|ods|odp|rtf|epub|woff2?|ttf|otf|css|js|vtt|srt|ics|gpx|kml)$/iu;

/** The portal's address of a media file's bytes, `/api/sites/<site>/media/<id>/content`. */
const PORTAL_MEDIA_CONTENT = /^\/api\/sites\/[^/]+\/media\/[^/]+\/content\/?$/u;

/**
 * Files (media, generated files such as /llms.txt or <page>/index.md) and
 * archive pagination (`…/page/2`) are served only once the build ran: not
 * verifiable before it. A domain written without a scheme
 * (`www.example.org`) is not a file: it is an in-site path the build refuses.
 */
function unverifiable(path: string, routes: Set<string>): boolean {
  if (FILE_EXTENSION.test(path.slice(path.lastIndexOf('/') + 1))) return true;
  // A media file's portal address (its cdn_url): the build rewrites it to the file's published address.
  if (PORTAL_MEDIA_CONTENT.test(path)) return true;
  const archive = /^(.*)\/page\/\d+$/u.exec(path);
  return Boolean(archive && routes.has(archive[1] || '/'));
}

function bodyPart(doc: Pick<Page | PartialDoc, 'content_mode' | 'html_content' | 'blocks'>): LinkPart {
  return doc.content_mode === 'blocks' ? { value: doc.blocks, field: 'blocks' } : { value: doc.html_content, field: 'html_content' };
}

/**
 * Malformed-URL findings in one Page as it is written (create_page, batch
 * writes, saves): the shared syntax rules only. Whether in-site targets exist
 * is checked across the site (check_internal_links, publication), since an
 * import may link to Pages it has not written yet.
 */
export function pageLinkSyntaxIssues(page: Pick<Page, 'id' | 'title' | 'content_mode' | 'html_content' | 'blocks' | 'fields'> & { path?: string | null }): LinkIssue[] {
  const issues: LinkIssue[] = [];
  const seen = new Set<string>();
  const parts: LinkPart[] = [
    ...(page.html_content !== undefined ? [{ value: page.html_content, field: 'html_content' }] : []),
    ...(page.blocks !== undefined ? [{ value: page.blocks, field: 'blocks' }] : []),
    ...(page.fields !== undefined ? [{ value: page.fields, field: 'fields', mayNotRender: true }] : []),
  ];
  for (const part of parts) {
    for (const link of collectLinks(part.value, { field: part.field, mayNotRender: part.mayNotRender })) {
      const syntax = linkSyntaxIssue(link.href, { attribute: link.attribute });
      const key = JSON.stringify([link.href, link.block?.id ?? null, link.field]);
      if (!syntax || seen.has(key)) continue;
      seen.add(key);
      issues.push({ code: syntax.code, severity: linkIssueSeverity(syntax.code, { mayNotRender: link.mayNotRender }), message: syntax.message,
        from: `page:${page.id}`, href: link.href, resolved_path: null, page_id: page.id ?? null, page_title: page.title ?? null, path: page.path ?? null,
        block_id: link.block?.id ?? null, block_type: link.block?.type ?? null, field: link.field || null });
    }
  }
  return issues;
}

/**
 * The addresses a publication of this content serves: live Pages, facet
 * routes, the fixed files and media on the site's own origins, with the
 * origins that count as the site.
 */
function siteRoutes(input: { pages: Page[]; contentTypes: ContentType[]; media: Media[]; site: Site }) {
  const types = new Map(input.contentTypes.map(type => [type.id, type]));
  if (!types.has('page')) types.set('page', DEFAULT_CONTENT_TYPE);
  const routes = new Set<string>(['/404.html', '/robots.txt', '/sitemap.xml']);
  const allPages = input.pages.flatMap(page => {
    const type = types.get(page.content_type ?? 'page');
    const resolved = type ? resolveContentPage(page, type) : null;
    return resolved ? [resolved] : [];
  });
  const livePages = allPages.filter(page => page.status === 'published' || page.status === 'unlisted');
  for (const page of livePages) routes.add(normalizeRoute(page.path!));
  for (const type of types.values()) {
    const published = input.pages.filter(page => page.status === 'published' && (page.content_type ?? 'page') === type.id)
      .map(page => ({ ...pageContentValues(page), id: page.id }));
    for (const route of facetRoutes(type, published)) routes.add(normalizeRoute(route.path));
  }
  // The site's own addresses. The preview lives on the portal, whose other
  // addresses (sign-in, sign-up) are not the site's: links to them leave the site.
  const { preview_base: _preview, ...siteUrls } = publicUrlsFor(input.site);
  const origins = new Set(
    Object.values(siteUrls)
      .filter((value): value is string => Boolean(value))
      .flatMap((value) => { try { return [new URL(value).origin]; } catch { return []; } }),
  );
  if (input.site.domain) origins.add(`https://${input.site.domain}`);
  for (const entry of input.media) {
    try {
      const url = new URL(entry.cdn_url);
      if (origins.has(url.origin)) routes.add(normalizeRoute(url.pathname));
    } catch { /* malformed media URLs are reported by media validation */ }
  }
  return { routes, origins, allPages, livePages };
}

/** Resolves hrefs against the routes a publication of this content serves (see plannedLinkTarget). */
export interface SiteRouteIndex { routes: Set<string>; origins: Set<string>; redirects: Redirect[] }

export function siteRouteIndex(input: { pages: Page[]; contentTypes: ContentType[]; redirects: Redirect[]; media: Media[]; site: Site }): SiteRouteIndex {
  const { routes, origins } = siteRoutes(input);
  return { routes, origins, redirects: sortRedirectsForEmit(input.redirects) };
}

/**
 * The path an in-site href points to when the publication would have no
 * route for it (a planned page on a demo site), otherwise null: external
 * links, placeholders, served routes, redirects that arrive and invalid or
 * looping addresses (which stay errors) are not planned.
 */
export function plannedLinkTarget(index: SiteRouteIndex, href: string, basePath = '/'): string | null {
  const parsed = internalPath(href, index.origins, basePath);
  if (parsed === null || parsed === '__invalid__') return null;
  const resolved = resolveRoute(parsed, index.routes, index.redirects);
  return !resolved.ok && resolved.reason !== 'redirect_loop' ? resolved.path : null;
}

function flatItems(items: MenuItem[] | undefined): MenuItem[] {
  return (items ?? []).flatMap(item => [item, ...flatItems(item.children)]);
}
/** The address items of a menu, as `{ href }` values for the href scanner. */
function urlItems(items: Menu['items']): Array<{ href: string }> {
  return flatItems(items).filter(item => item.type === 'url' && item.href).map(item => ({ href: item.href! }));
}
function pageItems(items: Menu['items']): MenuItem[] {
  return flatItems(items).filter(item => (item.type === 'page' || item.type === 'children') && item.page_id);
}

/** The fragment of an href without `#`, or null when it has none. */
function fragmentOf(href: string): string | null {
  const index = href.indexOf('#');
  return index === -1 ? null : href.slice(index + 1).trim();
}

/**
 * The in-site path an href points to, `__invalid__` when the build could not
 * parse it, or null for links that leave the site, bindings and schemes the
 * renderer drops (they are reported by the syntax rules).
 */
function internalPath(href: string, origins: Set<string>, basePath: string): string | null {
  const raw = href.trim();
  if (!raw || raw.startsWith('#') || linkHasBinding(raw)) return null;
  const scheme = linkScheme(raw);
  if (scheme && scheme !== 'http' && scheme !== 'https') return null;
  let url: URL;
  try { url = new URL(raw, `https://internal.invalid${basePath}`); } catch { return '__invalid__'; }
  if (url.origin === 'https://internal.invalid' || origins.has(url.origin)) return normalizeRoute(url.pathname);
  return null;
}

function resolveRoute(
  initial: string,
  routes: Set<string>,
  redirects: Redirect[],
): { ok: true; redirected: boolean; path: string | null } | { ok: false; path: string; reason: BrokenInternalLink['reason'] } {
  let path = normalizeRoute(initial);
  if (routes.has(path)) return { ok: true, redirected: false, path };
  const seen = new Set<string>();
  // A redirect that names its own fragment replaces the link's: nothing to check.
  let keepsFragment = true;
  for (let hop = 0; hop < 10; hop++) {
    if (seen.has(path)) return { ok: false, path, reason: 'redirect_loop' };
    seen.add(path);
    let target: string | null = null;
    for (const redirect of redirects) {
      target = matchRedirect(redirect.from_path, redirect.to_path, path);
      if (target !== null) break;
    }
    if (target === null) return { ok: false, path, reason: seen.size > 1 ? 'broken_redirect' : 'missing_route' };
    try {
      const parsed = new URL(target, 'https://internal.invalid');
      if (parsed.origin !== 'https://internal.invalid') return { ok: true, redirected: true, path: null };
      path = normalizeRoute(parsed.pathname);
      if (parsed.hash) keepsFragment = false;
    } catch {
      return { ok: false, path: target, reason: 'broken_redirect' };
    }
    if (routes.has(path)) return { ok: true, redirected: true, path: keepsFragment ? path : null };
  }
  return { ok: false, path, reason: 'redirect_loop' };
}

/** Paths compare decoded and without trailing slash, as the build's file index does. */
function normalizeRoute(path: string): string {
  return normalizeLinkPath(path);
}

/** A written Page's link finding in the shape page writes return as `validation_issues`. */
export type WrittenLinkIssue = Pick<LinkIssue, 'code' | 'severity' | 'message' | 'href' | 'page_id' | 'page_title' | 'path' | 'block_id' | 'block_type' | 'field'>;

/**
 * The malformed-URL findings of the content a write supplies (create_page,
 * update_page, replace_page, batch writes), for its response. The content is
 * stored exactly as written; `severity: 'error'` means a publication will be
 * refused until the link is fixed.
 */
export function writtenLinkIssues(page: { id: string; title?: string | null; path?: string | null }, written: { html_content?: unknown; blocks?: unknown; fields?: unknown }): WrittenLinkIssue[] {
  const issues = pageLinkSyntaxIssues({ id: page.id, title: page.title ?? '', path: page.path ?? null,
    ...(typeof written.html_content === 'string' ? { html_content: written.html_content } : {}),
    ...(Array.isArray(written.blocks) ? { blocks: written.blocks as Page['blocks'] } : {}),
    ...(written.fields && typeof written.fields === 'object' ? { fields: written.fields as Page['fields'] } : {}) } as Parameters<typeof pageLinkSyntaxIssues>[0]);
  return issues.map(({ code, severity, message, href, page_id, page_title, path, block_id, block_type, field }) => ({ code, severity, message, href, page_id, page_title, path, block_id, block_type, field }));
}
