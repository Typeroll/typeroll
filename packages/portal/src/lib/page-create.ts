import { CONTENT_LIMIT_CODE, contentLimitMessage, contentTypeAllowed } from './content-limit';
import { pageFooterSpacingWarnings } from './footer-spacing-warnings';
import type { LayoutWarning } from '@typeroll/shared';
import { customCssWriteError } from './custom-css-write';
import { paths, slugify, escapeHtml, pageAuthorityFields, ensureBlockIds, oneQuoteFormat, contentPagePath, DEFAULT_CONTENT_TYPE, type ContentType, type Page, type PageRecord } from '@typeroll/shared';
import { getStore, type ConditionalEffect } from './datastore';
import { vstore } from './version-store';
import { pageContentType, routePageExcerpt, validatePageFields, validatePagePresentation } from './page-fields';
import { requiredFieldsRefusal } from './required-fields';
import { applyFieldAuthority, conflictResponse, type WriteActor } from './field-authority';
import { WorkingCopyError, listWorkingCopies, overlayWorkingCopy, refuseLockedStructure, type WcCtx } from './working-copy';
import { validatePathField, makeSafePageId } from './page-paths';
import { blockTreeInputError } from './block-tree-input';
import { checkAlternates } from './page-alternates';
import { newPageParent, parentNotFoundWarning, type ParentNotFoundWarning } from './page-parent';
import { sanitizeBody } from './sanitize';
import { buildMediaLookup, transformBodyForSeo } from './seo-transform';
import { isLivePageStatus, retireRedirectsShadowingUrl } from './redirect-hygiene';
import { markSiteDirty } from './auto-deploy';
import { recordsChanged } from './live-destinations';
import { repeatedPageWarning, type RepeatedPageWarning } from './missing-template';
import { mediaSummaries } from './media/media-list';
import { mediaReferenceIssue } from './media/write-readiness';
import { resolveContentMedia } from './media/media-field-writes';
import { siteBlockRegistry } from './block-write-warnings';
import { HTML_MODE_REMOVED, htmlModeRemovedMessage } from './html-mode';
import { bodyHtmlBlocks, bodyHtmlInputError, effectiveTemplateBlocks, enforcePageHtmlBlocks, featuredImageWarnings, PageBodyPolicyError, type DuplicateH1Warning, type FeaturedImageNotRenderedWarning } from './page-body-policy';

const CREATE_FIELDS = ['path', 'parent', 'sort_order', 'template', 'kind', 'author', 'language',
  'breadcrumb_label', 'excerpt', 'seo_title', 'seo_description', 'og_title', 'og_description', 'og_image', 'seo_image_alt', 'canonical_url', 'append_seo_suffix', 'footer_spacing',
  'noindex', 'nofollow', 'own_page', 'alternates', 'lastmod_override', 'json_ld', 'schema_type', 'service', 'image_sizes_default',
  'custom_css', 'date_published', 'publish_at', 'unpublish_at'] as const;

/** Returned when a title-derived slug had to change because its address was taken. */
export interface SlugAdjustedWarning {
  code: 'slug_adjusted';
  message: string;
  /** The slug derived from the title. */
  requested: string;
  /** The slug the page was created with. */
  slug: string;
  /** The new page's address, or null for a content type without routes. */
  path: string | null;
  /** The page that already held the requested address. */
  conflicting_page_id: string;
}

/** Returned when a page created at an address below an existing page was placed under that page in the site tree. */
export interface ParentInferredWarning {
  code: 'parent_inferred';
  message: string;
  /** The page the new page was placed under. */
  parent: string;
  /** That page's address. */
  parent_path: string;
}

export interface CreatePageResult {
  layout_warnings?: LayoutWarning[];
  page: Page;
  retired_redirects: Array<{ from_path: string; to_path: string }>;
  warnings?: Array<SlugAdjustedWarning | ParentInferredWarning | ParentNotFoundWarning | RepeatedPageWarning | DuplicateH1Warning | FeaturedImageNotRenderedWarning>;
}

/**
 * Every address a new page could collide with: each page's saved address and,
 * when its unsaved draft (working copy) changes slug, path or fields, the
 * address that draft will claim on save. Drafts and unlisted pages count.
 */
async function occupiedAddresses(ctx: WcCtx, pages: PageRecord[], types: Map<string, ContentType>): Promise<Map<string, PageRecord>> {
  const owners = new Map<string, PageRecord>();
  const claim = (page: PageRecord) => {
    const definition = types.get(page.content_type ?? 'page');
    const url = definition ? contentPagePath(page, definition) : null;
    if (url !== null && !owners.has(url)) owners.set(url, page);
  };
  for (const page of pages) claim(page);
  const byId = new Map(pages.map(page => [page.id, page]));
  for (const draft of await listWorkingCopies(ctx)) {
    const page = draft.kind === 'page' ? byId.get(draft.target_id) : undefined;
    if (page && draft.fields && ['slug', 'path', 'fields', 'own_page'].some(key => key in draft.fields)) claim(overlayWorkingCopy(page, draft));
  }
  return owners;
}

function addressInUse(owner: PageRecord, url: string | null, requested: { slug: string; path?: string; slugRoutes: boolean }): WorkingCopyError {
  const details = { page_id: owner.id, path: url };
  const code = requested.path || !requested.slugRoutes ? 'path_in_use' : 'slug_in_use';
  if (url === '/') return new WorkingCopyError('A homepage already exists. Edit the existing page.', 409, code, details);
  if (requested.path) return new WorkingCopyError(`A page already uses ${requested.path} (page ${owner.id}). Choose another path, or edit the existing page.`, 409, code, details);
  if (!requested.slugRoutes) return new WorkingCopyError(`A page already uses ${url} (page ${owner.id}). This content type builds the address from fields other than the slug; change those fields, set path, or edit the existing page.`, 409, code, details);
  const where = url === null ? `another ${owner.content_type ?? 'page'} record` : url;
  return new WorkingCopyError(`Slug "${requested.slug}" is already in use: ${where} belongs to page ${owner.id}. Choose another slug, or edit the existing page.`, 409, 'slug_in_use', details);
}

/**
 * All surfaces create the same Page. Content types only supply schema and defaults.
 *
 * Address rule: an explicit `slug` or `path` that is already in use answers 409
 * (`slug_in_use` / `path_in_use`, details `{ page_id, path }`) — the requested
 * address is never silently changed. Only a slug derived from the title gets a
 * numeric suffix, and the result then carries a `slug_adjusted` warning.
 *
 * `copiedFrom` is existing content the page repeats (a duplicated page, a
 * copied site, a package): values it already held are not refused as new ones.
 *
 * Tree rule: a `parent` that is not a page id or null answers 400
 * `invalid_parent`, the page's own id 409 `parent_cycle`. A page id that is
 * not in this version is stored as written, as before, with the warning
 * `parent_not_found`: imports create pages in any order. Without `parent`, a page created
 * with an explicit `path` directly below an existing page's address is placed
 * under that page (warning `parent_inferred`); `parent: null` keeps it at the
 * top level. Copied content keeps the parent it had.
 *
 * Body rule: a new page is always built with blocks in its content type's
 * template. `content_mode: "html"` and a non-empty `html_content` are refused
 * (`html_mode_removed`); `body_html` becomes one Text block. Only existing
 * content copied here (`copiedFrom`, e.g. a site copy) keeps HTML mode, and
 * its HTML blocks need no new approval.
 */
export async function createPage(ctx: WcCtx, input: Partial<Page> & { body_html?: unknown }, actor: WriteActor, actorId: string, copiedFrom?: unknown, approver?: string,
  /** Written with the page or not at all, and where its values came from. */
  origin: { effects?: ConditionalEffect[]; importRunId?: string } = {}): Promise<CreatePageResult> {
  await refuseLockedStructure(ctx);
  const title = String(input.title ?? '').trim();
  if (!title) throw new WorkingCopyError('title required', 400);
  if (input.content_mode !== undefined && !['blocks', 'html'].includes(input.content_mode)) throw new WorkingCopyError('Invalid content mode', 400);
  const copied = copiedFrom !== undefined;
  if (!copied && (input.content_mode === 'html' || (typeof input.html_content === 'string' && input.html_content.trim()))) {
    throw new WorkingCopyError(htmlModeRemovedMessage('create'), 400, HTML_MODE_REMOVED, { content_mode: 'blocks', accepted_body_fields: ['blocks', 'body_html'] });
  }
  const bodyError = bodyHtmlInputError(input);
  if (bodyError) throw new WorkingCopyError(bodyError, 400);
  const type = await pageContentType(ctx, input);
  if (!type) throw new WorkingCopyError('Content type not found', 400);
  const bodyWarnings: DuplicateH1Warning[] = [];
  if (typeof input.body_html === 'string') {
    const template = await effectiveTemplateBlocks(ctx, { template: typeof input.template === 'string' ? input.template : undefined, content_type: type.id }, type);
    const body = bodyHtmlBlocks(input.body_html, { title, templateBlocks: template?.blocks ?? null });
    bodyWarnings.push(...body.warnings);
    const { body_html: _body, ...rest } = input;
    input = { ...rest, blocks: body.blocks };
  }
  if (!copied) {
    // A blocks page never shows html_content; an empty one is just dropped.
    const { html_content: _html, ...rest } = input;
    input = rest;
  }
  if (!contentTypeAllowed(ctx.contentTypes, type.id)) throw new WorkingCopyError(contentLimitMessage(ctx.contentTypes!), 403, CONTENT_LIMIT_CODE, { content_types: [...ctx.contentTypes!] });
  input = routePageExcerpt(type, input as Record<string, unknown>) as Partial<Page>;
  if (input.fields !== undefined) {
    const error = validatePageFields(type, input.fields);
    if (error) throw new WorkingCopyError(error, 400);
  }
  const treeError = blockTreeInputError(input.blocks);
  if (treeError) throw new WorkingCopyError(treeError, 400);
  // A new page's values are new, except the content type's defaults and copied ones.
  const media = await resolveContentMedia(ctx, input as Record<string, unknown>, [type.fields.map(field => field.default), copiedFrom],
    { fields: async () => type.fields, registry: () => siteBlockRegistry(ctx) });
  if ('issue' in media) throw new WorkingCopyError(media.issue.message, media.issue.status, media.issue.code, media.issue.details);
  input = media.value as Partial<Page>;
  const fields = { ...Object.fromEntries(type.fields.filter(field => field.default !== undefined).map(field => [field.name, field.default])), ...input.fields };
  const fieldError = validatePageFields(type, fields);
  if (fieldError) throw new WorkingCopyError(fieldError, 400);
  const authority = applyFieldAuthority({ fields: pageAuthorityFields(type), incoming: { ...input, ...fields }, existing: undefined, actor, actorId, importRunId: origin.importRunId });
  if (authority.rejected.length) throw new WorkingCopyError(conflictResponse(authority.rejected).error, 409);
  const path = validatePathField(input.path);
  if (!path.ok) throw new WorkingCopyError(`Invalid path: ${path.error}`, 400);
  const alternate = checkAlternates(input);
  if (!alternate.ok) throw new WorkingCopyError(alternate.error, 400);
  const status = input.status ?? 'draft';
  if (!['draft', 'review', 'unlisted', 'published'].includes(status)) throw new WorkingCopyError('Invalid publication status', 400);
  // Existing content that is copied here keeps what it lacked; a new page is complete when it goes live.
  const incomplete = copiedFrom === undefined ? requiredFieldsRefusal(type, { fields, status, publish_at: input.publish_at }, null, { actor }) : null;
  if (incomplete) throw new WorkingCopyError(incomplete.message, 400, incomplete.code, incomplete.details as unknown as Record<string, unknown>);
  const mode = copied && (input.content_mode === 'html' || (input.content_mode === undefined && typeof input.html_content === 'string')) ? 'html' : 'blocks';
  const slug = input.slug === undefined ? slugify(title) || 'page' : String(input.slug).replace(/^\/+|\/+$/g, '');
  if (slug.includes('/')) throw new WorkingCopyError('Page slugs must be a single path segment without slashes. Use the path field for a nested URL.', 400);
  const page: Page = { id: '', title, slug, content_type: type.id, fields, content_mode: mode, status, date_updated: new Date().toISOString() };
  for (const field of CREATE_FIELDS) if (input[field] !== undefined) (page as unknown as Record<string, unknown>)[field] = input[field];
  if (path.path) page.path = path.path;
  else delete page.path;
  let missingParent = false;
  if (!copied && input.parent !== undefined) {
    const requested = (input as Record<string, unknown>).id;
    const checked = await newPageParent(ctx, input.parent, typeof requested === 'string' ? requested : undefined);
    if (checked.parent) page.parent = checked.parent;
    else delete page.parent;
    missingParent = checked.missing;
  }
  if (alternate.present) page.alternates = alternate.value ?? [];
  const cssError = customCssWriteError(page.custom_css);
  if (cssError) throw new WorkingCopyError(cssError, 400);
  const presentationError = await validatePagePresentation(ctx, type, page);
  if (presentationError) throw new WorkingCopyError(presentationError, 400);
  // Only the repeated-page warning compares content, and only for a page built without a template.
  const comparable = mode === 'blocks' && !page.template && !type.template ? await vstore.pages(ctx.orgId, ctx.siteId, ctx.versionId) : null;
  const pages: PageRecord[] = comparable ?? await vstore.pageSummaries(ctx.orgId, ctx.siteId, ctx.versionId);
  const types = new Map((await vstore.contentTypes(ctx.orgId, ctx.siteId, ctx.versionId)).map(type => [type.id, type]));
  if (!types.has('page')) types.set('page', DEFAULT_CONTENT_TYPE);
  const owners = await occupiedAddresses(ctx, pages, types);
  const usedIds = new Set(pages.map(existing => existing.id));
  const explicitSlug = input.slug !== undefined;
  const baseSlug = page.slug;
  let conflict: PageRecord | undefined;
  let suffix = 2;
  while (true) {
    const url = contentPagePath(page, type);
    // Routeless content types have no address; their slug is unique per type.
    const owner = url !== null ? owners.get(url) : pages.find(existing => (existing.content_type ?? 'page') === type.id && existing.slug === page.slug);
    if (!owner) break;
    // A route built from other fields (or an explicit path) does not change with the slug.
    const slugRoutes = url === null || contentPagePath({ ...page, slug: `${page.slug}-x` }, type) !== url;
    if (url === '/' || page.path || !slugRoutes || explicitSlug) throw addressInUse(owner, url, { slug: page.slug, path: page.path, slugRoutes });
    conflict ??= owner;
    page.slug = `${baseSlug}-${suffix++}`;
    if (suffix > owners.size + pages.length + 3) throw new WorkingCopyError('URL pattern does not produce a unique page address', 409);
  }
  const url = contentPagePath(page, type);
  // The id is internal: when an unrelated page already holds the id derived
  // from this address (e.g. it moved to another path), number the id, never the slug.
  const requestedId = (input as Record<string, unknown>).id;
  if (requestedId !== undefined && requestedId !== null) {
    // A caller-chosen id keeps references (parent, filter values) stable; it is never silently replaced.
    if (typeof requestedId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(requestedId)) throw new WorkingCopyError('Page id must be 1-100 letters, digits, dots, underscores or hyphens, starting with a letter or digit', 400);
    if (usedIds.has(requestedId)) throw new WorkingCopyError(`Page id ${requestedId} is already in use. Choose another id or omit it to derive one from the address.`, 409);
    page.id = requestedId;
  } else {
    const baseId = makeSafePageId(url ?? `${type.id}-${page.slug}`);
    page.id = baseId;
    for (let n = 2; usedIds.has(page.id); n++) page.id = `${baseId.slice(0, 94)}-${n}`;
  }
  const warnings: NonNullable<CreatePageResult['warnings']> = conflict ? [{
    code: 'slug_adjusted',
    message: `The slug "${baseSlug}" derived from the title is already in use by page ${conflict.id}, so the page was created as "${page.slug}"${url ? ` at ${url}` : ''}. Pass an explicit slug to be told about a conflict instead.`,
    requested: baseSlug, slug: page.slug, path: url, conflicting_page_id: conflict.id,
  }] : [];
  // "A page under Our menu" is an address and a place in the tree: the address alone leaves breadcrumbs and child lists without it.
  const above = !copied && input.parent === undefined && page.path && url ? url.slice(0, url.lastIndexOf('/')) : '';
  const parentPage = above ? owners.get(above) : undefined;
  if (parentPage) {
    page.parent = parentPage.id;
    warnings.push({
      code: 'parent_inferred', parent: parentPage.id, parent_path: above,
      message: `The page was placed under page ${parentPage.id} (${above}) in the site tree, because its address is directly below that page's. Send parent: null to create it at the top level, or another page id as parent.`,
    });
  }
  if (missingParent && page.parent) {
    // The id derived from the address can be the parent's too.
    if (page.parent === page.id) throw new WorkingCopyError('A page cannot be its own parent.', 409, 'parent_cycle', { page_id: page.id });
    warnings.push(parentNotFoundWarning(page.parent));
  }
  warnings.push(...bodyWarnings);
  if (mode === 'blocks') {
    page.blocks = oneQuoteFormat([], ensureBlockIds(input.blocks ?? [
      ...((page.template || type.template) ? [] : [{ id: 'title', type: 'core/heading', data: { text: title, level: 'h1' } }]),
      // An empty Text block: the editor shows its placeholder, the site renders no text.
      { id: 'body', type: 'core/prose', data: { html: '' } },
    ]));
    // A copy repeats blocks that already exist; a new page's raw HTML blocks need approval.
    if (!copied) {
      try {
        page.blocks = await enforcePageHtmlBlocks(ctx, page, page.blocks, [], { writer: actorId, approver });
      } catch (error) {
        if (error instanceof PageBodyPolicyError) throw new WorkingCopyError(error.message, error.status, error.code, error.details);
        throw error;
      }
    }
  } else {
    const settings = await vstore.settings(ctx.orgId, ctx.siteId, ctx.versionId);
    const clean = sanitizeBody(input.html_content ?? `<h1>${escapeHtml(title)}</h1>`, settings?.iframe_allowed_hosts);
    const media = await mediaSummaries(ctx.orgId, ctx.siteId);
    // The page template may place a hero before this body. Assign automatic
    // loading priority only after the complete body and template are composed.
    page.html_content = transformBodyForSeo(clean, buildMediaLookup(media), { deferImageLoading: true, cfImageOrigin: process.env.CF_IMAGE_ORIGIN || undefined, defaultSizes: page.image_sizes_default || settings?.image_sizes_default });
  }
  const headingError = await validatePagePresentation(ctx, type, page);
  if (headingError) throw new WorkingCopyError(headingError, 400);
  const mediaIssue = await mediaReferenceIssue(ctx, page);
  if (mediaIssue) throw new WorkingCopyError(mediaIssue.message, 409, mediaIssue.code, mediaIssue.details);
  const repeated = comparable && repeatedPageWarning(page, type, comparable, other => {
    const definition = types.get(other.content_type ?? 'page');
    return definition ? contentPagePath(other, definition) : null;
  });
  if (repeated) warnings.push(repeated);
  warnings.push(...await featuredImageWarnings(ctx, page));
  const layout_warnings = await pageFooterSpacingWarnings(ctx, page, input as Record<string, unknown>, type.template);
  const pagePath = paths.page(ctx.orgId, ctx.siteId, page.id, ctx.versionId), document = { ...page, _provenance: authority.provenance };
  const created = origin.effects ? await getStore().compareAndReplaceDoc(pagePath, null, document, origin.effects) : await getStore().createDocIfMissing(pagePath, document);
  if (!created) throw new WorkingCopyError('A page with this address was just created. Reload and try again.', 409);
  const retired = url && isLivePageStatus(page.status) ? await retireRedirectsShadowingUrl(ctx.orgId, ctx.siteId, ctx.versionId, url) : [];
  await markSiteDirty(ctx.orgId, ctx.siteId, ctx.versionId);
  await recordsChanged(ctx.orgId, ctx.siteId, ctx.versionId, [type.id]);
  return { page, ...(layout_warnings.length ? { layout_warnings } : {}), retired_redirects: retired.map(redirect => ({ from_path: redirect.from_path, to_path: redirect.to_path })), ...(warnings.length ? { warnings } : {}) };
}
