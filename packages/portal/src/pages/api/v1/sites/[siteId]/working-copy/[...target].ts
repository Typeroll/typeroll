// Working-copy operations for agents (Bearer-authed v1 surface):
//   GET    /v1/sites/{id}/working-copy/{target} → read (null when none)
//   PUT    → shallow-merge fields (edit without saving)
//   POST   → COMMIT: promote through the canonical write path + delete
//   DELETE → discard
//
// Target address: `page/{id}`, `partial/{id}`, `item/{collection}/{itemId}`.
// Same lib (and therefore exactly the same whitelists + commit invariants)
// as the cookie-auth editor route — a human Save and an agent commit are
// the same operation.

import { pageEmptyFieldsWarnings } from '../../../../../../lib/required-fields';
import { writtenValidationIssues } from '../../../../../../lib/written-validation';
import type { APIRoute } from 'astro';
import { visibilityAfterWrite } from '../../../../../../lib/page-visibility';
import { apiError, apiResponse, requireApiKey } from '../../../../../../lib/api-auth';
import { PageWriteConflict, vstore } from '../../../../../../lib/version-store';
import { apiWriteAuthority } from '../../../../../../lib/field-authority';
import { treeWriteWarnings } from '../../../../../../lib/block-write-warnings';
import { headingAnchorWarnings, pageDraftBody } from '../../../../../../lib/heading-anchor-warnings';
import {
  commitWorkingCopy,
  discardWorkingCopy,
  filterWcFields,
  mergeWorkingCopy,
  parseWcTarget,
  readWorkingCopy,
  WorkingCopyError,
  type WcCtx,
  type WcTarget,
} from '../../../../../../lib/working-copy';

async function targetExists(ctx: WcCtx, target: WcTarget): Promise<boolean> {
  if (target.kind === 'page') {
    return !!(await vstore.page(ctx.orgId, ctx.siteId, ctx.versionId, target.id));
  }
  if (target.kind === 'partial') return true; // create-on-write, like the canonical PUT
  return false;
}

export const GET: APIRoute = async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  const ctx = guard.value;
  const target = parseWcTarget(params.target);
  if (!target) return apiError('Bad working-copy target — use page/{id}, partial/{id}', 400);
  const wc = await readWorkingCopy(ctx, target);
  return apiResponse(ctx, { working_copy: wc });
};

export const PUT: APIRoute = async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  const ctx = guard.value;
  if (ctx.permission === 'read') return apiError('Write permission required', 403);
  const target = parseWcTarget(params.target);
  if (!target) return apiError('Bad working-copy target — use page/{id}, partial/{id}', 400);

  const body = (await request.json().catch(() => null)) as
    | { fields?: Record<string, unknown> }
    | null;
  if (!body?.fields || typeof body.fields !== 'object') {
    return apiError('fields object required', 400);
  }
  if (!(await targetExists(ctx, target))) return apiError('Target not found', 404);

  try {
    const saved = target.kind === 'page' && ('blocks' in body.fields || 'html_content' in body.fields)
      ? await vstore.page(ctx.orgId, ctx.siteId, ctx.versionId, target.id) : null;
    const before = saved ? await pageDraftBody(ctx, target.id, saved) : null;
    const filtered = await filterWcFields(ctx, target, body.fields);
    const wc = await mergeWorkingCopy(ctx, target, filtered, `api-key:${ctx.keyPrefix}`);
    // Same report as a page or partial write: the tree lands, and keys that
    // will never render travel back in the body.
    const warnings: unknown[] = await treeWriteWarnings(ctx, filtered.blocks);
    if (saved && before) warnings.push(...await headingAnchorWarnings(ctx, saved, before, await pageDraftBody(ctx, target.id, saved)));
    return apiResponse(ctx, { ok: true, updated_at: wc.updated_at, has_unsaved_changes: true, ...(warnings.length ? { warnings } : {}) }, 200, body);
  } catch (e) {
    if (e instanceof WorkingCopyError) return apiError(e.message, e.status, ctx, e);
    throw e;
  }
};

export const POST: APIRoute = async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  const ctx = guard.value;
  if (ctx.permission === 'read') return apiError('Write permission required', 403);
  const target = parseWcTarget(params.target);
  if (!target) return apiError('Bad working-copy target — use page/{id}, partial/{id}', 400);
  const authority = apiWriteAuthority(await request.json().catch(() => ({})));
  if ('error' in authority) return apiError(authority.error, 400);
  try {
    const result = await commitWorkingCopy(ctx, target, `api-key:${ctx.keyPrefix}`, authority.actor, authority.overrideReason);
    // A saved page reports its malformed links (stored as written), like page writes do.
    const saved = target.kind === 'page' ? await vstore.page(ctx.orgId, ctx.siteId, ctx.versionId, target.id) : null;
    const written = saved ? writtenValidationIssues(saved, saved) : {};
    const warnings: Array<{ code: string; message: string }> = await pageEmptyFieldsWarnings(ctx, saved);
    // Nothing to save reads as a success unless it is said: a change sent at the same moment may still be on its way into the draft.
    if (!result.committed) warnings.unshift({ code: 'nothing_to_save', message: `There was no unsaved draft of this ${target.kind}, so nothing was saved. A change sent together with this call is not saved by it: make the change first, then save.` });
    return apiResponse(ctx, { ok: true, ...result, ...(saved ? { visibility: await visibilityAfterWrite(ctx, { page: saved }) } : {}), ...(warnings.length ? { warnings } : {}), ...written }, 200, {});
  } catch (e) {
    if (e instanceof WorkingCopyError) return apiError(e.message, e.status, ctx, e);
    // The saved page changed while its draft was written (two saves at once): the caller reads it again and retries.
    if (e instanceof PageWriteConflict) return apiError(`${e.message} Read the page again and repeat the change.`, 409, ctx);
    throw e;
  }
};

export const DELETE: APIRoute = async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  const ctx = guard.value;
  if (ctx.permission === 'read') return apiError('Write permission required', 403);
  const target = parseWcTarget(params.target);
  if (!target) return apiError('Bad working-copy target — use page/{id}, partial/{id}', 400);
  await discardWorkingCopy(ctx, target);
  return apiResponse(ctx, { ok: true }, 200, {});
};
