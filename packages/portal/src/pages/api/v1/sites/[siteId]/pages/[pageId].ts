import { customCssWarnings } from '../../../../../../lib/custom-css-write';
import { writtenValidationIssues } from '../../../../../../lib/written-validation';
import { validateAnswerSources } from '../../../../../../lib/answer-source-input';
import { pageAddress } from '../../../../../../lib/page-fields';
// /api/v1/sites/{siteId}/pages/{pageId}
//
// GET    — fetch one page. Returns the DRAFT VIEW: the saved doc with any
//          working-copy fields overlaid, plus has_unsaved_changes.
// PATCH  — shallow-merge update. Content fields land in the WORKING COPY
//          (the draft layer); `status`/`date_published` apply immediately.
//          `parent` (a page id, or null for the top level) moves the page
//          in the site tree; it is drafted like content and changes no address.
//          Pass `save: true` to commit the working copy in the same call.
// PUT    — full replace of the writable content fields, into the working
//          copy (absent fields are cleared at commit). Same `save` flag.
// DELETE — remove the page (and its working copy).
//
// The buffer model: agents and the portal editor share one semantics —
// every content write is a draft until an explicit save (here `save: true`
// or POST /working-copy/page/{id}); deploys and default previews only see
// saved content.

import type { APIRoute } from 'astro';
import { measureRequestStep } from '../../../../../../lib/runtime/request-timing';
import { apiError, apiResponse, requireApiKey } from '../../../../../../lib/api-auth';
import { noWritableFieldsError } from '../../../../../../lib/api-body';
import { apiStructureLockRefusal } from '../../../../../../lib/structure-lock';
import { vstore } from '../../../../../../lib/version-store';
import { pageUrlFromDoc } from '../../../../../../lib/page-paths';
import { removeAutoRedirectsTargeting } from '../../../../../../lib/redirect-hygiene';
import { applyContentWrite } from '../../../../../../lib/content-write';
import { apiWriteAuthority, type ApiWriteAuthority } from '../../../../../../lib/field-authority';
import {
  discardWorkingCopy,
  overlayWorkingCopy,
  readWorkingCopy,
  WorkingCopyError,
} from '../../../../../../lib/working-copy';
import { treeWriteWarnings } from '../../../../../../lib/block-write-warnings';
import { headingAnchorWarnings, pageDraftBody } from '../../../../../../lib/heading-anchor-warnings';
import { checkAlternates } from '../../../../../../lib/page-alternates';
import { blockTreeInputError } from '../../../../../../lib/block-tree-input';
import { pickWritable, REPLACEABLE } from '../../../../../../lib/page-writable';
import { movedPageParent } from '../../../../../../lib/page-parent';
import { pageEmptyFieldsWarnings } from '../../../../../../lib/required-fields';
import { contentModeMismatch } from '../../../../../../lib/content-mode-warning';
import { pageExcerpt, type Page, type PageBody } from '@typeroll/shared';
import { featuredImageWarnings } from '../../../../../../lib/page-body-policy';
import { HTML_MODE_REMOVED, htmlModeRemovedMessage } from '../../../../../../lib/html-mode';
import { readPageVisibility, visibilityAfterWrite } from '../../../../../../lib/page-visibility';

function project(p: Page, hasUnsaved: boolean): Record<string, unknown> {
  return {
    id: p.id,
    title: p.title,
    slug: p.slug,
    path: p.path,
    sort_order: p.sort_order ?? null,
    parent: p.parent || null,
    content_type: p.content_type ?? 'page',
    fields: p.fields ?? {},
    status: p.status,
    content_mode: p.content_mode,
    html_content: p.html_content,
    blocks: p.blocks,
    kind: p.kind,
    author: p.author,
    language: p.language,
    breadcrumb_label: p.breadcrumb_label,
    excerpt: pageExcerpt(p),
    seo_title: p.seo_title,
    append_seo_suffix: p.append_seo_suffix,
    seo_description: p.seo_description,
    og_title: p.og_title,
    og_description: p.og_description,
    og_image: p.og_image,
    seo_image_alt: p.seo_image_alt,
    canonical_url: p.canonical_url,
    noindex: p.noindex,
    nofollow: p.nofollow,
    own_page: p.own_page,
    alternates: p.alternates,
    json_ld: p.json_ld,
    template: p.template,
    image_sizes_default: p.image_sizes_default,
    custom_css: p.custom_css,
    date_updated: p.date_updated,
    date_published: p.date_published,
    publish_at: p.publish_at ?? null,
    unpublish_at: p.unpublish_at ?? null,
    has_unsaved_changes: hasUnsaved,
  };
}


/** Draft view of a page: saved doc + working-copy overlay. */
async function draftView(
  ctx: { orgId: string; siteId: string; versionId: string },
  pageId: string,
): Promise<{ page: Page; saved: Page; hasUnsaved: boolean } | null> {
  const page = await measureRequestStep('read_page', () => vstore.page(ctx.orgId, ctx.siteId, ctx.versionId, pageId));
  if (!page) return null;
  const wc = await readWorkingCopy(ctx, { kind: 'page', id: pageId });
  return { page: overlayWorkingCopy(page, wc), saved: page, hasUnsaved: !!wc };
}

export const GET: APIRoute = async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  const ctx = guard.value;
  const pageId = params.pageId;
  if (!pageId) return apiError('Missing pageId');
  const view = await measureRequestStep('readback', () => draftView(ctx, pageId));
  if (!view) return apiError('Not found', 404);
  const [url, visibility] = await Promise.all([pageAddress(ctx, view.page), measureRequestStep('visibility', () => readPageVisibility(ctx, pageId).catch(() => null))]);
  return apiResponse(ctx, { page: { ...project(view.page, view.hasUnsaved), url }, ...(visibility ? { visibility } : {}) });
};

async function handleWrite(
  ctx: { orgId: string; siteId: string; versionId: string; keyPrefix: string },
  pageId: string,
  existing: Page,
  fields: Record<string, unknown>,
  save: boolean,
  answerSources: unknown,
  authority: ApiWriteAuthority,
): Promise<Record<string, unknown>> {
  validateAnswerSources(answerSources);
  const result = await applyContentWrite(
    ctx,
    { kind: 'page', id: pageId },
    fields,
    { save, updatedBy: `api-key:${ctx.keyPrefix}`, ...authority, answerSources: answerSources as Record<string, { source_url?: string; import_run_id?: string }> | undefined },
  );
  const view = await measureRequestStep('readback', () => draftView(ctx, pageId));
  return {
    page: view ? { ...project(view.page, view.hasUnsaved), url: await pageAddress(ctx, view.page) } : null,
    ...(view ? { visibility: await measureRequestStep('visibility', () => visibilityAfterWrite(ctx, { page: view.saved, unsaved: view.hasUnsaved, before: existing })) } : {}),
    saved: result.committed,
    staged_fields: result.staged,
    applied_immediately: result.applied_immediately,
    sanitization_warnings: result.sanitization_warnings,
    sanitization_details: result.sanitization_details,
    seo_warnings: result.seo_warnings,
    ...(result.layout_warnings?.length ? { layout_warnings: result.layout_warnings } : {}),
    auto_redirects: result.auto_redirects,
    retired_redirects: result.retired_redirects,
    body_warnings: result.warnings,
  };
}

/** The draft body before a write that changes it; null when the write leaves the body alone. */
async function bodyBeforeWrite(
  ctx: { orgId: string; siteId: string; versionId: string },
  pageId: string,
  saved: Page,
  update: Record<string, unknown>,
): Promise<PageBody | null> {
  return 'blocks' in update || 'html_content' in update || 'body_html' in update ? pageDraftBody(ctx, pageId, saved) : null;
}

/** Published heading ids the write changed (heading_anchor_changed). */
async function anchorWarnings(
  ctx: { orgId: string; siteId: string; versionId: string },
  saved: Page,
  before: PageBody | null,
  payload: Record<string, unknown>,
): Promise<unknown[]> {
  const page = payload.page as Page | null;
  if (!before || !page) return [];
  return headingAnchorWarnings(ctx, saved, before, page);
}

export const PATCH: APIRoute = async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  const ctx = guard.value;
  const pageId = params.pageId;
  if (!pageId) return apiError('Missing pageId');
  const existing = await measureRequestStep('read_page', () => vstore.page(ctx.orgId, ctx.siteId, ctx.versionId, pageId));
  if (!existing) return apiError('Not found', 404);
  const body = (await measureRequestStep('request_body', () => request.json().catch(() => null))) as (Partial<Page> & { save?: boolean; answer_sources?: unknown }) | null;
  if (!body || typeof body !== 'object' || Array.isArray(body)) return apiError('Invalid JSON body');
  if (body.fields !== undefined && (body.fields === null || typeof body.fields !== 'object' || Array.isArray(body.fields))) return apiError('fields must be an object');
  const blockError = blockTreeInputError(body.blocks);
  if (blockError) return apiError(blockError, 400);
  if (body.content_mode !== undefined) {
    return apiError(
      'content_mode cannot be changed with PATCH; use POST /api/v1/sites/{siteId}/pages/{pageId}/mode',
    );
  }
  const alt = checkAlternates(body);
  if (!alt.ok) return apiError(alt.error);
  const update = pickWritable(body) as Record<string, unknown>;
  // body_html: the body as HTML, stored as one Text block (lib/page-body-policy.ts).
  if ((body as Record<string, unknown>).body_html !== undefined) update.body_html = (body as Record<string, unknown>).body_html;
  // null clears the cluster; the canonicalized array replaces whatever the
  // caller sent so stored tags are uniform.
  if (alt.present) update.alternates = alt.value;
  // parent moves the page in the site tree (lib/page-parent.ts); checked below, before anything is written.
  const moves = body.parent !== undefined;
  if (Object.keys(update).length === 0 && !moves) return apiError(noWritableFieldsError(body));
  const authority = apiWriteAuthority(body);
  if ('error' in authority) return apiError(authority.error);

  try {
    if (moves) update.parent = await movedPageParent(ctx, pageId, body.parent);
    const before = await bodyBeforeWrite(ctx, pageId, existing, update);
    const payload = await handleWrite(ctx, pageId, existing, update, body.save === true, body.answer_sources, authority);
    // Reported, not rejected: the write is otherwise fine and the caller has
    // already spent the round trip. It has to travel in the body, because a
    // caller driving the API cannot read our logs.
    const mismatch = contentModeMismatch((payload.page as Page | null)?.content_mode, body, `/api/v1/sites/${ctx.siteId}/pages/${pageId}/mode`);
    const { body_warnings: bodyWarnings, ...rest } = payload;
    const warnings: unknown[] = [...await treeWriteWarnings(ctx, body.blocks), ...(mismatch ? [mismatch] : []), ...(bodyWarnings as unknown[]), ...await anchorWarnings(ctx, existing, before, payload), ...await pageEmptyFieldsWarnings(ctx, payload.page as Page | null), ...await featuredImageWarnings(ctx, payload.page as Page | null)];
    const cssWarnings = customCssWarnings(body.custom_css).map(({ line, message }) => ({ line, message }));
    const written = writtenValidationIssues(existing, update);
    return apiResponse(ctx, { ...rest, ...(warnings.length ? { warnings } : {}), ...(cssWarnings.length ? { css_warnings: cssWarnings } : {}), ...written }, 200, body);
  } catch (e) {
    if (e instanceof WorkingCopyError) return apiError(e.message, e.status, ctx, e);
    throw e;
  }
};

export const PUT: APIRoute = async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  const ctx = guard.value;
  const pageId = params.pageId;
  if (!pageId) return apiError('Missing pageId');
  const existing = await measureRequestStep('read_page', () => vstore.page(ctx.orgId, ctx.siteId, ctx.versionId, pageId));
  if (!existing) return apiError('Not found', 404);
  const body = (await measureRequestStep('request_body', () => request.json().catch(() => null))) as (Partial<Page> & { save?: boolean; answer_sources?: unknown }) | null;
  if (!body || typeof body !== 'object' || Array.isArray(body)) return apiError('Invalid JSON body');
  if (body.fields !== undefined && (body.fields === null || typeof body.fields !== 'object' || Array.isArray(body.fields))) return apiError('fields must be an object');
  const blockError = blockTreeInputError(body.blocks);
  if (blockError) return apiError(blockError, 400);
  if (!String(body.title ?? '').trim()) return apiError('title required for PUT');
  // PUT keeps the page's mode; asking for HTML on a blocks page is refused, not ignored.
  if (body.content_mode === 'html' && existing.content_mode !== 'html') return apiError(htmlModeRemovedMessage('switch'), 400, ctx, { code: HTML_MODE_REMOVED });
  const alt = checkAlternates(body);
  if (!alt.ok) return apiError(alt.error);
  if (alt.present) (body as Record<string, unknown>).alternates = alt.value;

  // "PUT replaces": every replaceable content field is set explicitly —
  // to the body's value or to null (cleared at commit). Slug falls back to
  // the current value so PUT can be "I don't care about the slug".
  const picked = pickWritable(body);
  const update: Record<string, unknown> = { ...picked };
  const bodyHtml = (body as Record<string, unknown>).body_html;
  for (const k of REPLACEABLE) {
    if (!(k in update)) update[k] = null;
  }
  // body_html replaces the body: it becomes the block tree, so blocks is not also cleared to null.
  if (bodyHtml !== undefined) {
    update.body_html = bodyHtml;
    if (picked.blocks === undefined) delete update.blocks;
  }
  update.fields = { ...Object.fromEntries(Object.keys(existing.fields ?? {}).map(key => [key, null])), ...(body.fields ?? {}) };
  if (body.slug !== undefined) update.slug = body.slug;
  const authority = apiWriteAuthority(body);
  if ('error' in authority) return apiError(authority.error);

  try {
    // PUT keeps the page's place in the tree unless the body names a parent.
    if (body.parent !== undefined) update.parent = await movedPageParent(ctx, pageId, body.parent);
    const before = await bodyBeforeWrite(ctx, pageId, existing, update);
    const payload = await handleWrite(ctx, pageId, existing, update, body.save === true, body.answer_sources, authority);
    // Reported, not rejected: the write is otherwise fine and the caller has
    // already spent the round trip. It has to travel in the body, because a
    // caller driving the API cannot read our logs.
    const mismatch = contentModeMismatch((payload.page as Page | null)?.content_mode, body, `/api/v1/sites/${ctx.siteId}/pages/${pageId}/mode`);
    const { body_warnings: bodyWarnings, ...rest } = payload;
    const warnings: unknown[] = [...await treeWriteWarnings(ctx, body.blocks), ...(mismatch ? [mismatch] : []), ...(bodyWarnings as unknown[]), ...await anchorWarnings(ctx, existing, before, payload), ...await pageEmptyFieldsWarnings(ctx, payload.page as Page | null), ...await featuredImageWarnings(ctx, payload.page as Page | null)];
    const cssWarnings = customCssWarnings(body.custom_css).map(({ line, message }) => ({ line, message }));
    const written = writtenValidationIssues(existing, update);
    return apiResponse(ctx, { ...rest, ...(warnings.length ? { warnings } : {}), ...(cssWarnings.length ? { css_warnings: cssWarnings } : {}), ...written }, 200, body);
  } catch (e) {
    if (e instanceof WorkingCopyError) return apiError(e.message, e.status, ctx, e);
    throw e;
  }
};

export const DELETE: APIRoute = async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  const ctx = guard.value;
  const locked = await apiStructureLockRefusal(ctx);
  if (locked) return locked;
  const pageId = params.pageId;
  if (!pageId) return apiError('Missing pageId');
  const existing = await measureRequestStep('read_page', () => vstore.page(ctx.orgId, ctx.siteId, ctx.versionId, pageId));
  if (!existing) return apiError('Not found', 404);
  await vstore.deletePage(ctx.orgId, ctx.siteId, ctx.versionId, pageId);
  await discardWorkingCopy(ctx, { kind: 'page', id: pageId });
  // Auto-generated redirects pointing at the deleted page's URL would 301
  // visitors into a 404 — drop them. Manual redirects are kept on purpose.
  const removed = await removeAutoRedirectsTargeting(
    ctx.orgId, ctx.siteId, ctx.versionId, await pageAddress(ctx, existing) ?? pageUrlFromDoc(existing),
  );
  return apiResponse(ctx, {
    ok: true,
    visibility: await visibilityAfterWrite(ctx, { page: existing, deleted: true, before: existing }),
    removed_redirects: removed.map((r) => ({ from_path: r.from_path, to_path: r.to_path })),
  });
};
