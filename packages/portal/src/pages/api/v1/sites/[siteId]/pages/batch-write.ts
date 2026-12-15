import { validateAnswerSources } from '../../../../../../lib/answer-source-input';
// POST /api/v1/sites/{siteId}/pages/batch-write
//
// Body: [{ page_id, patch: Partial<Page>, save?: boolean }]   — up to BATCH_MAX
// Returns: { results: Array<{ page_id, ok, saved, error?, warnings?, validation_issues?, validation_issues_total? }> }
//
// Buffer model: each patch's content fields land in that page's WORKING
// COPY; `status`/`date_published` apply immediately. Per-entry `save: true`
// commits the page's working copy (revision snapshot, SEO transform,
// redirect hygiene) in the same call — typical for pre-approved sweeps.
// Each entry is applied independently — one failed page doesn't abort the
// rest.
//
// An entry that writes blocks, html_content or fields also runs the
// publication's content check on the page's draft and lists what a
// publication would refuse (`validation_issues`, at most 100, with
// `validation_issues_total`). Warnings only: the write still applies. This is
// how an import that updates its pages learns about every affected page before
// publishing.

import type { APIRoute } from 'astro';
import { measureRequestStep } from '../../../../../../lib/runtime/request-timing';
import { apiError, apiResponse, requireApiKey } from '../../../../../../lib/api-auth';
import { vstore } from '../../../../../../lib/version-store';
import { applyContentWrite } from '../../../../../../lib/content-write';
import { WorkingCopyError, overlayWorkingCopy, readWorkingCopy } from '../../../../../../lib/working-copy';
import { pageAddress } from '../../../../../../lib/page-fields';
import { pageWriteValidationIssues } from '../../../../../../lib/publishing/content-check';
import type { PublicationValidationIssue } from '../../../../../../lib/publishing/validation-issues';
import { apiWriteAuthority } from '../../../../../../lib/field-authority';
import { checkAlternates } from '../../../../../../lib/page-alternates';
import { ensureBlockIds, type BlockTreeWarning, type BlockType, type HeadingAnchorChangedWarning, type Page } from '@typeroll/shared';
import { siteBlockRegistry, treeWriteWarnings } from '../../../../../../lib/block-write-warnings';
import { headingAnchorWarnings, pageDraftBody } from '../../../../../../lib/heading-anchor-warnings';
import { blockTreeInputError } from '../../../../../../lib/block-tree-input';

const BATCH_MAX = 200;
const WRITE_CONCURRENCY = 4;

/** Bound datastore pressure without serializing unrelated pages. */
async function mapWrites<T>(items: unknown[], write: (item: unknown) => Promise<T>): Promise<T[]> {
  const results = new Array<T>(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(WRITE_CONCURRENCY, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await write(items[index]);
    }
  }));
  return results;
}

const WRITABLE: Array<keyof Page> = [
  'title', 'slug', 'html_content', 'status', 'content_mode', 'kind', 'author',
  'breadcrumb_label', 'excerpt', 'seo_title', 'append_seo_suffix', 'seo_description', 'og_title', 'og_description', 'og_image', 'canonical_url', 'noindex', 'nofollow', 'own_page',
  'alternates', 'json_ld', 'template', 'date_published',
  'path', 'fields', 'blocks', 'parent', 'sort_order', 'seo_image_alt', 'language',
  'lastmod_override', 'image_sizes_default', 'custom_css', 'publish_at', 'unpublish_at',
];

function pickWritable(body: Partial<Page>): Partial<Page> {
  const out: Partial<Page> = {};
  for (const k of WRITABLE) {
    if (body[k] !== undefined) (out as Record<string, unknown>)[k] = body[k];
  }
  if (out.blocks !== undefined) out.blocks = ensureBlockIds(out.blocks);
  return out;
}

interface Item {
  page_id: unknown;
  patch?: unknown;
  save?: unknown;
  answer_sources?: unknown;
  authority?: unknown;
  override_reason?: unknown;
}

export const POST: APIRoute = async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  const ctx = guard.value;
  // Read the site's block types once for the whole batch, and only if a patch carries blocks.
  let siteRegistry: Promise<Map<string, BlockType>> | undefined;
  const registry = () => (siteRegistry ??= siteBlockRegistry(ctx));
  const body = (await measureRequestStep('request_body', () => request.json().catch(() => null))) as unknown;
  if (!Array.isArray(body)) {
    return apiError('Body must be an array of { page_id, patch }');
  }
  if (body.length > BATCH_MAX) return apiError(`Too many entries (max ${BATCH_MAX})`);

  const ids = body.flatMap(raw => raw && typeof raw === 'object' && typeof raw.page_id === 'string' ? [raw.page_id] : []);
  if (new Set(ids).size !== ids.length) return apiError('Each page_id may occur only once per batch');

  const results = await mapWrites(body, async (raw): Promise<{ page_id: string; ok: boolean; saved?: boolean; staged?: string[]; applied_immediately?: string[]; error?: string; code?: string; details?: Record<string, unknown>; warnings?: Array<BlockTreeWarning | HeadingAnchorChangedWarning>; validation_issues?: PublicationValidationIssue[]; validation_issues_total?: number }> => {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { page_id: '', ok: false, error: 'Each entry must be an object' };
      const item = raw as Item;
      const pageId = typeof item.page_id === 'string' ? item.page_id : '';
      if (!pageId) return { page_id: String(item.page_id ?? ''), ok: false, error: 'page_id required' };
      try {
        validateAnswerSources(item.answer_sources);
        const authority = apiWriteAuthority(item);
        if ('error' in authority) return { page_id: pageId, ok: false, error: authority.error };
        if (item.patch && typeof item.patch === 'object' && 'answer_sources' in item.patch) return { page_id: pageId, ok: false, error: 'Set answer_sources on the batch entry, beside patch' };
        const existing = await measureRequestStep('read_page', () => vstore.page(ctx.orgId, ctx.siteId, ctx.versionId, pageId));
        if (!existing) return { page_id: pageId, ok: false, error: 'not found' };
        if (!item.patch || typeof item.patch !== 'object' || Array.isArray(item.patch)) return { page_id: pageId, ok: false, error: 'patch must be an object' };
        if (item.save !== undefined && typeof item.save !== 'boolean') return { page_id: pageId, ok: false, error: 'save must be boolean' };
        const rawPatch = item.patch as Partial<Page>;
        const blockError = blockTreeInputError(rawPatch.blocks);
        if (blockError) return { page_id: pageId, ok: false, error: blockError };
        if (rawPatch.content_mode !== undefined) {
          return {
            page_id: pageId,
            ok: false,
            error: 'content_mode cannot be changed in batch-write; use POST /api/v1/sites/{siteId}/pages/{pageId}/mode',
          };
        }
        // Per-entry, not whole-batch: one page's bad hreflang tag must not
        // abort the other 199 writes, but it must be reported as a failure
        // rather than written half-valid.
        const alt = checkAlternates(rawPatch);
        if (!alt.ok) return { page_id: pageId, ok: false, error: alt.error };
        const patch = pickWritable(rawPatch) as Record<string, unknown>;
        if (alt.present) patch.alternates = alt.value;
        if (Object.keys(patch).length === 0) {
          return { page_id: pageId, ok: false, error: 'no writable fields in patch' };
        }
        const before = 'blocks' in patch || 'html_content' in patch ? await pageDraftBody(ctx, pageId, existing) : null;
        const result = await applyContentWrite(
          ctx, { kind: 'page', id: pageId }, patch,
          { save: item.save === true, updatedBy: `api-key:${ctx.keyPrefix}`, ...authority, answerSources: item.answer_sources },
        );
        // Per entry, beside its own result: a sweep of 200 pages must say
        // which page carried the inert key, not that one of them did.
        const warnings: Array<BlockTreeWarning | HeadingAnchorChangedWarning> = rawPatch.blocks === undefined ? [] : await treeWriteWarnings(ctx, rawPatch.blocks, await registry());
        const fresh = before ? await measureRequestStep('read_page', () => vstore.page(ctx.orgId, ctx.siteId, ctx.versionId, pageId)) : null;
        if (before && fresh) warnings.push(...await headingAnchorWarnings(ctx, existing, before, await pageDraftBody(ctx, pageId, fresh)));
        let validation: ReturnType<typeof pageWriteValidationIssues> = null;
        if ('blocks' in patch || 'html_content' in patch || 'fields' in patch) {
          const stored = fresh ?? await measureRequestStep('read_page', () => vstore.page(ctx.orgId, ctx.siteId, ctx.versionId, pageId));
          const draft = stored ? overlayWorkingCopy(stored, await readWorkingCopy(ctx, { kind: 'page', id: pageId })) : null;
          if (draft) validation = pageWriteValidationIssues(draft as unknown as Record<string, unknown>, await pageAddress(ctx, draft));
        }
        return { ...(result.layout_warnings?.length ? { layout_warnings: result.layout_warnings } : {}), page_id: pageId, ok: true, saved: result.committed || (result.staged.length === 0 && result.applied_immediately.length > 0), staged: result.staged, applied_immediately: result.applied_immediately, ...(warnings.length ? { warnings } : {}), ...(validation ?? {}) };
      } catch (e) {
        return { page_id: pageId, ok: false, error: e instanceof Error ? e.message : 'unknown error', ...(e instanceof WorkingCopyError && e.code ? { code: e.code } : {}), ...(e instanceof WorkingCopyError && e.details ? { details: e.details } : {}) };
      }
    });

  // body-for-audit summarises rather than dumps the full array (could be MB
  // of patches). The audit log just needs to show "10 pages touched".
  const summary = {
    count: body.length,
    page_ids_preview: body.slice(0, 5).map((b) => (b as Item | null)?.page_id),
  };
  return apiResponse(ctx, { results }, 200, summary);
};
