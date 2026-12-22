// POST /api/v1/sites/{siteId}/bulk-replace
//
// Body: { pattern, replacement, regex?, scope?, page_ids?, collection?,
//         item_ids?, partial_ids?, dry_run?, save? }
//
// Wraps lib/bulk-operations.bulkReplaceText. Agents should always send
// dry_run: true on the first call and surface the sample_diffs to the user
// before re-calling without dry_run. Writes use the shared working-copy and
// commit path, preserving revision, SEO and field-authority invariants.

import { summarizeVisibility } from '../../../../../lib/page-visibility';
import type { APIRoute } from 'astro';
import { apiError, apiResponse, requireApiKey } from '../../../../../lib/api-auth';
import { workingCopyUnsavedWarning } from '../../../../../lib/unsaved-warning';
import { bulkReplaceText } from '../../../../../lib/bulk-operations';

export const POST: APIRoute = async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  const ctx = guard.value;
  const body = (await request.json().catch(() => null)) as {
    pattern?: string;
    replacement?: string;
    regex?: boolean;
    scope?: 'pages' | 'partials' | 'all';
    page_ids?: string[];
    content_type?: string;
    partial_ids?: string[];
    dry_run?: boolean;
    /** Commit each touched page's working copy in the same call. */
    save?: boolean;
  } | null;
  if (!body) return apiError('Invalid JSON body');
  if (typeof body.pattern !== 'string' || !body.pattern) return apiError('pattern required');
  if (typeof body.replacement !== 'string') return apiError('replacement required');
  const scopes = new Set(['pages', 'partials', 'all']);
  if (body.scope !== undefined && !scopes.has(body.scope)) return apiError('Invalid scope');

  try {
    const { saved_page_ids: savedPages, ...r } = await bulkReplaceText(ctx.orgId, ctx.siteId, ctx.versionId, {
      pattern: body.pattern,
      replacement: body.replacement,
      regex: Boolean(body.regex),
      scope: body.scope,
      pageIds: Array.isArray(body.page_ids) ? body.page_ids : undefined,
      contentType: typeof body.content_type === 'string' ? body.content_type : undefined,
      partialIds: Array.isArray(body.partial_ids) ? body.partial_ids : undefined,
      dryRun: Boolean(body.dry_run),
      save: Boolean(body.save),
      updatedBy: `api-key:${ctx.keyPrefix}`,
    });
    // Audit preview summarises pattern + counts so a leaked log doesn't
    // also leak full page bodies.
    const audit = {
      pattern: body.pattern.slice(0, 60),
      regex: !!body.regex,
      dry_run: !!body.dry_run,
      updated: r.updated,
      matches: r.total_matches,
      scope: body.scope ?? 'pages',
    };
    // Drafts written but not saved: say so, with how to save (lib/unsaved-warning.ts).
    const unsaved = !r.dry_run && r.updated > r.saved ? [workingCopyUnsavedWarning(null)] : [];
    const visibility = savedPages.length ? await summarizeVisibility(ctx, savedPages) : null;
    return apiResponse(ctx, { ...r, ...(visibility ? { visibility } : {}), ...(unsaved.length ? { warnings: unsaved } : {}) }, 200, audit);
  } catch (e) {
    return apiError(e instanceof Error ? e.message : 'Bulk replace failed', 400);
  }
};
