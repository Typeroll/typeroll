// Page management actions for the portal: change a page's address, duplicate
// a page. Both reuse the shared write paths — the address change commits
// through the working copy (revision, auto-301 from the old address,
// redirect hygiene) and the duplicate goes through createPage — so the
// browser, REST API and MCP keep one set of rules.

import { contentPagePath, DEFAULT_CONTENT_TYPE, slugify, CONFIGURABLE_PAGE_FIELDS, type ContentType, type Page, type PageSummary } from '@typeroll/shared';
import { pageAddressInfo, slugError } from './page-address';
import { vstore } from './version-store';
import { pageContentType } from './page-fields';
import { validatePathField } from './page-paths';
import { createPage, type CreatePageResult } from './page-create';
import { HTML_MODE_REMOVED, htmlModeRemovedMessage } from './html-mode';
import {
  WorkingCopyError,
  commitWorkingCopy,
  listWorkingCopies,
  mergeWorkingCopy,
  overlayWorkingCopy,
  readWorkingCopy,
  refuseLockedStructure,
  workingCopyDiffers,
  type CommitResult,
  type WcCtx,
} from './working-copy';
import type { WriteActor } from './field-authority';

async function typesById(ctx: WcCtx): Promise<Map<string, ContentType>> {
  const types = new Map((await vstore.contentTypes(ctx.orgId, ctx.siteId, ctx.versionId)).map(type => [type.id, type]));
  if (!types.has('page')) types.set('page', DEFAULT_CONTENT_TYPE);
  return types;
}

/**
 * The page other than `exceptId` that holds `url`: by its saved address or
 * the address its unsaved draft will claim on save. Drafts and unlisted pages count.
 */
export async function addressOwner(ctx: WcCtx, url: string, exceptId: string): Promise<PageSummary | null> {
  const [pages, types, drafts] = await Promise.all([vstore.pageSummaries(ctx.orgId, ctx.siteId, ctx.versionId), typesById(ctx), listWorkingCopies(ctx)]);
  const draftById = new Map(drafts.filter(draft => draft.kind === 'page').map(draft => [draft.target_id, draft]));
  for (const page of pages) {
    if (page.id === exceptId) continue;
    const type = types.get(page.content_type ?? 'page');
    if (!type) continue;
    if (contentPagePath(page, type) === url) return page;
    const draft = draftById.get(page.id);
    if (draft?.fields && contentPagePath(overlayWorkingCopy(page, draft), type) === url) return page;
  }
  return null;
}

export interface ChangeAddressResult {
  page: Page;
  address: string | null;
  auto_redirects: CommitResult['auto_redirects'];
  retired_redirects: CommitResult['retired_redirects'];
}

/**
 * Give a page a new slug (or, for a page with an explicit path, a new path).
 * Refuses an address another page holds, the homepage, and a page with
 * unsaved changes (the commit would publish those too). The change is
 * committed like an editor Save, so a 301 from the old address is added.
 */
export async function changePageAddress(ctx: WcCtx, pageId: string, input: { slug?: unknown; path?: unknown }, createdBy: string): Promise<ChangeAddressResult> {
  await refuseLockedStructure(ctx);
  const page = await vstore.page(ctx.orgId, ctx.siteId, ctx.versionId, pageId);
  if (!page) throw new WorkingCopyError('Page not found', 404);
  const type = await pageContentType(ctx, page);
  if (!type) throw new WorkingCopyError('Content type not found', 400);
  const info = pageAddressInfo(page, type);
  if (info.source === 'home') throw new WorkingCopyError('The homepage keeps the address /.', 400, 'homepage_address');
  if (info.source === 'none') throw new WorkingCopyError('This page has no public address.', 400, 'no_address');
  if (info.source === 'fields') throw new WorkingCopyError(`The address of this ${type.label_singular.toLowerCase()} comes from its fields (${type.route_template}). Change those fields in the editor.`, 400, 'address_from_fields');
  const update: Record<string, unknown> = {};
  if (info.source === 'path') {
    const path = validatePathField(typeof input.path === 'string' ? input.path.trim() : input.path);
    if (!path.ok) throw new WorkingCopyError(`Invalid path: ${path.error}`, 400, 'invalid_path');
    if (!path.path || path.path === '/') throw new WorkingCopyError('Enter a path such as /about/team. The homepage keeps the address /.', 400, 'invalid_path');
    update.path = path.path;
  } else {
    const slug = typeof input.slug === 'string' ? input.slug.trim() : '';
    const error = slugError(slug);
    if (error) throw new WorkingCopyError(error, 400, 'invalid_slug');
    update.slug = slug;
  }
  const next = contentPagePath({ ...page, ...update } as Page, type);
  if (next === info.address) return { page, address: info.address, auto_redirects: [], retired_redirects: [] };
  if (!next) throw new WorkingCopyError('This address cannot be built from the URL pattern.', 400, 'invalid_slug');
  const owner = await addressOwner(ctx, next, page.id);
  if (owner) throw new WorkingCopyError(`${next} is already used by “${owner.title || owner.id}”. Choose another address.`, 409, update.path ? 'path_in_use' : 'slug_in_use', { page_id: owner.id, path: next });
  const target = { kind: 'page' as const, id: page.id };
  if (workingCopyDiffers(page, await readWorkingCopy(ctx, target)))
    throw new WorkingCopyError('This page has unsaved changes. Save or discard them in the editor first.', 409, 'unsaved_changes');
  await mergeWorkingCopy(ctx, target, update, createdBy);
  const result = await commitWorkingCopy(ctx, target, createdBy);
  const saved = await vstore.page(ctx.orgId, ctx.siteId, ctx.versionId, page.id) ?? { ...page, ...update } as Page;
  return { page: saved, address: contentPagePath(saved, type), auto_redirects: result.auto_redirects, retired_redirects: result.retired_redirects };
}

/** Fields the duplicate does not copy: page-specific identity, schedule and structured data. */
const COPIED_FIELDS = ['content_type', 'content_mode', 'template', 'parent', 'kind', 'author', 'language', 'excerpt',
  'seo_title', 'append_seo_suffix', 'seo_description', 'og_title', 'og_description', 'og_image', 'seo_image_alt',
  'noindex', 'nofollow', 'own_page', 'footer_spacing', 'custom_css', 'image_sizes_default', 'schema_type', 'service'] as const;

/** The default title of a copy. */
export function duplicateTitle(title: string): string {
  return `${title.trim() || 'Untitled'} (copy)`;
}

/**
 * Create a draft copy of a page — its unsaved draft included, like the MCP
 * `clone_page` tool — under a new title. The slug comes from the title and
 * is numbered when taken; a page with an explicit path keeps its directory.
 * Canonical URL, structured data, translations, schedule and publication
 * date are not copied.
 */
export async function duplicatePage(ctx: WcCtx, sourceId: string, input: { title?: unknown }, actor: WriteActor, actorId: string): Promise<CreatePageResult> {
  const saved = await vstore.page(ctx.orgId, ctx.siteId, ctx.versionId, sourceId);
  if (!saved) throw new WorkingCopyError('Page not found', 404);
  const source = overlayWorkingCopy(saved, await readWorkingCopy(ctx, { kind: 'page', id: sourceId }));
  // Whole-page HTML is closed for new pages, and a copy is a new page.
  if (source.content_mode === 'html') throw new WorkingCopyError(htmlModeRemovedMessage('duplicate'), 400, HTML_MODE_REMOVED, { page_id: source.id });
  const type = await pageContentType(ctx, source);
  if (!type) throw new WorkingCopyError('Content type not found', 400);
  // The copy would get the same address from the same fields: say so instead of a bare conflict.
  if (pageAddressInfo(source, type).source === 'fields') {
    throw new WorkingCopyError(`A ${type.label_singular?.toLowerCase() || 'page'} gets its address from its fields (${type.route_template}), so a copy would have the same address. Create a new one instead and copy what you need.`, 409, 'address_from_fields');
  }
  const title = typeof input.title === 'string' && input.title.trim() ? input.title.trim() : duplicateTitle(source.title);
  const body: Record<string, unknown> = { title, status: 'draft' };
  for (const field of COPIED_FIELDS) if (source[field] !== undefined && source[field] !== null) body[field] = structuredClone(source[field]);
  // Values only another writer (an owner, an app) may set stay with the original.
  const restricted = new Set([...type.fields, ...CONFIGURABLE_PAGE_FIELDS.map(field => ({ ...field, ...type.page_field_rules?.[field.name] }))]
    .filter(field => Array.isArray(field.writable_by) && !(field.writable_by as string[]).includes(actor)).map(field => field.name));
  for (const name of restricted) delete body[name];
  if (source.fields) body.fields = Object.fromEntries(Object.entries(structuredClone(source.fields)).filter(([name]) => !restricted.has(name)));
  body.blocks = structuredClone(source.blocks ?? []);
  if (!source.path) return createPage(ctx, body as Partial<Page>, actor, actorId, source);
  // An explicit path keeps its directory and takes a numbered last segment when taken.
  const base = slugify(title) || 'page';
  const directory = source.path.replace(/^\/+|\/+$/g, '').split('/').slice(0, -1);
  for (let n = 1; n <= 50; n++) {
    const slug = n === 1 ? base : `${base}-${n}`;
    try {
      return await createPage(ctx, { ...body, slug, path: `/${[...directory, slug].join('/')}` } as Partial<Page>, actor, actorId, source);
    } catch (error) {
      if (!(error instanceof WorkingCopyError) || (error.code !== 'path_in_use' && error.code !== 'slug_in_use')) throw error;
    }
  }
  throw new WorkingCopyError('Could not find a free address for the copy. Duplicate it under another title.', 409, 'path_in_use');
}
