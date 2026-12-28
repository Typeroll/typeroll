// /api/v1/sites/{siteId}/pages
//
// GET — list pages. Supports ?status= (draft|review|unlisted|published|all)
// and ?limit= (default 50, max 200) and ?cursor=<opaque> for pagination.
// POST — create a new page. An explicit slug or path that is already in use
// answers 409 { error, code: 'slug_in_use' | 'path_in_use', details: { page_id, path } }.
// Only a title-derived slug is numbered; the 201 then carries
// warnings: [{ code: 'slug_adjusted', requested, slug, path, conflicting_page_id }].
// `parent` is a page id or null (400 invalid_parent otherwise; 409 parent_cycle
// for the page's own id). An id that is not a page here yet is stored, with
// the warning parent_not_found. Without it, a page with an explicit path directly below an
// existing page is placed under that page (warning parent_inferred).
// The 201 also lists what a publication will refuse in the written content
// (validation_issues: malformed links and linked images without a name, with
// validation_issues_total beyond 100); the page is created regardless.

import { pageEmptyFieldsWarnings } from '../../../../../../lib/required-fields';
import type { APIRoute } from 'astro';
import { pageSort, comparePageValues, pageContentValues, contentPagePath, pageExcerpt, invalidFieldValuesBody, invalidSelectValues, DEFAULT_CONTENT_TYPE, PAGE_BODY_FIELDS, type Page, type PageRecord, type PageSummary } from '@typeroll/shared';
import { siteBlockRegistry, treeWriteWarnings } from '../../../../../../lib/block-write-warnings';
import { writtenValidationIssues } from '../../../../../../lib/written-validation';
import { apiError, apiResponse, requireApiKey } from '../../../../../../lib/api-auth';
import { vstore } from '../../../../../../lib/version-store';
import { createPage } from '../../../../../../lib/page-create';
import { pageLooksEmptyWarnings } from '../../../../../../lib/page-body-policy';
import { apiWriteAuthority } from '../../../../../../lib/field-authority';
import { pageAddress, pageContentType } from '../../../../../../lib/page-fields';
import { visibilityAfterWrite } from '../../../../../../lib/page-visibility';
import { listWorkingCopies, WorkingCopyError } from '../../../../../../lib/working-copy';

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

interface Cursor {
  after_id: string;
}

function encodeCursor(c: Cursor): string {
  return Buffer.from(JSON.stringify(c), 'utf8').toString('base64url');
}

function decodeCursor(s: string | null): Cursor | null {
  if (!s) return null;
  try {
    const decoded = JSON.parse(Buffer.from(s, 'base64url').toString('utf8'));
    if (typeof decoded?.after_id !== 'string') return null;
    return { after_id: decoded.after_id };
  } catch {
    return null;
  }
}

function projectPage(p: Page | PageSummary, full = false): Record<string, unknown> {
  const base: Record<string, unknown> = {
    id: p.id,
    title: p.title,
    slug: p.slug,
    path: p.path,
    // The page above this one in the site tree, or null at the top level: as GET /pages/{id} gives it.
    parent: p.parent || null,
    content_type: p.content_type ?? 'page',
    fields: p.fields ?? {},
    status: p.status,
    content_mode: p.content_mode,
    language: p.language,
    kind: p.kind,
    author: p.author,
    breadcrumb_label: p.breadcrumb_label,
    excerpt: pageExcerpt(p),
    seo_title: p.seo_title,
    append_seo_suffix: p.append_seo_suffix,
    seo_description: p.seo_description,
    og_title: p.og_title,
    og_description: p.og_description,
    og_image: p.og_image,
    seo_image_alt: p.seo_image_alt,
    noindex: p.noindex,
    nofollow: p.nofollow,
    own_page: p.own_page,
    template: p.template,
    sort_order: p.sort_order,
    image_sizes_default: p.image_sizes_default,
    date_updated: p.date_updated,
    date_published: p.date_published,
  };
  if (full) {
    // Body fields included when explicitly requested (or on create/update
    // response) so the caller can verify what was stored without a follow-up.
    base.html_content = p.html_content;
    base.blocks = p.blocks;
  }
  return base;
}

export const GET: APIRoute = async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  const ctx = guard.value;
  const url = new URL(request.url);
  const status = (url.searchParams.get('status') ?? 'all').trim();
  const limitRaw = Number(url.searchParams.get('limit') ?? DEFAULT_LIMIT);
  const limit = Math.max(1, Math.min(MAX_LIMIT, Number.isFinite(limitRaw) ? limitRaw : DEFAULT_LIMIT));
  const cursor = decodeCursor(url.searchParams.get('cursor'));
  // ?full=true includes html_content + blocks in each page object. Default
  // is summary-only (id, title, slug, status, SEO) to avoid megabyte payloads
  // on sites with many pages. Use batch_read_pages or read_page for body content.
  const fullBody = url.searchParams.get('full') === 'true';

  // The body is read only when it is returned or sorted on.
  const sortBy = url.searchParams.get('sort_by') || undefined;
  const withBody = fullBody || ['body', ...PAGE_BODY_FIELDS].includes(sortBy ?? '');
  let pages: Array<Page | PageSummary> = withBody
    ? await vstore.pages(ctx.orgId, ctx.siteId, ctx.versionId) : await vstore.pageSummaries(ctx.orgId, ctx.siteId, ctx.versionId);
  const contentType = url.searchParams.get('content_type');
  if (contentType) pages = pages.filter(page => (page.content_type ?? 'page') === contentType);
  // Stable order so cursors don't shift between calls. id is unique and
  // immutable per page so it's the safe sort key.
  const direction = url.searchParams.get('sort_order');
  if (direction && !['asc', 'desc'].includes(direction)) return apiError('sort_order must be asc or desc', 400);
  const selectedType = url.searchParams.get('content_type');
  if (sortBy || selectedType) {
    const type = selectedType ? await vstore.contentType(ctx.orgId, ctx.siteId, ctx.versionId, selectedType) ?? (selectedType === 'page' ? DEFAULT_CONTENT_TYPE : undefined) : undefined;
    const sort = pageSort(type, { sort_by: sortBy, sort_order: (direction || undefined) as 'asc' | 'desc' | undefined });
    pages.sort((a, b) => comparePageValues(pageContentValues(a), pageContentValues(b), sort));
  } else pages.sort((a, b) => a.id.localeCompare(b.id));
  if (status !== 'all') {
    pages = pages.filter((p) => p.status === status);
  }
  if (cursor) {
    const idx = pages.findIndex((p) => p.id === cursor.after_id);
    pages = idx >= 0 ? pages.slice(idx + 1) : pages;
  }
  const slice = pages.slice(0, limit);
  // Same signal as GET /pages/{id}: an edit in the working copy is unsaved until committed.
  const unsaved = new Set((await listWorkingCopies(ctx)).filter(wc => wc.kind === 'page').map(wc => wc.target_id));
  // Each content type is read once, not once per page.
  const types = new Map<string, ReturnType<typeof pageContentType>>();
  const addressOf = async (page: PageRecord) => {
    const id = page.content_type ?? 'page';
    if (!types.has(id)) types.set(id, pageContentType(ctx, page));
    const type = await types.get(id)!;
    return type ? contentPagePath(page, type) : null;
  };
  const nextCursor = pages.length > limit ? encodeCursor({ after_id: slice[slice.length - 1]!.id }) : null;

  return apiResponse(ctx, {
    pages: await Promise.all(slice.map(async p => ({ ...projectPage(p, fullBody), has_unsaved_changes: unsaved.has(p.id), url: await addressOf(p) }))),
    next_cursor: nextCursor,
    total: undefined, // not computed — pagination is forward-only by design
  });
};

export const POST: APIRoute = async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  const ctx = guard.value;
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== 'object' || Array.isArray(body)) return apiError('Invalid JSON body', 400);
  if (body.write_mode !== undefined && !['editor', 'import'].includes(body.write_mode)) return apiError('write_mode must be editor or import', 400);
  if (body.write_mode === 'import' && body.override_reason !== undefined) return apiError('Import cannot override answer authority', 400);
  const authority = apiWriteAuthority(body);
  if ('error' in authority) return apiError(authority.error, 400);
  const { override_reason: _reason, write_mode: _mode, ...input } = body as Record<string, unknown>;
  // Every value of a new page is new: a select value outside its options is refused.
  const invalid = Array.isArray(input.blocks) ? invalidSelectValues(input.blocks, await siteBlockRegistry(ctx)) : [];
  if (invalid.length) return apiResponse(ctx, invalidFieldValuesBody(invalid), 400, body);
  try {
    const result = await createPage(ctx, input, body.write_mode === 'import' ? 'import' : authority.actor, `api-key:${ctx.keyPrefix}`);
    // Malformed links are stored as written and reported; an error-severity one will refuse publication until fixed.
    const written = writtenValidationIssues(result.page, input);
    // The blocks of a new page are checked as any written tree: what was stored and will not show as meant.
    const warnings = [...result.warnings ?? [], ...await treeWriteWarnings(ctx, Array.isArray(input.blocks) ? input.blocks : undefined), ...await pageEmptyFieldsWarnings(ctx, result.page), ...await pageLooksEmptyWarnings(ctx, result.page)];
    return apiResponse(ctx, { ...result, ...(warnings.length ? { warnings } : {}), page: { ...projectPage(result.page, true), url: await pageAddress(ctx, result.page) }, visibility: await visibilityAfterWrite(ctx, { page: result.page, before: null }), ...written }, 201, body);
  } catch (error) {
    if (error instanceof WorkingCopyError) return apiError(error.message, error.status, ctx, error);
    throw error;
  }
};
