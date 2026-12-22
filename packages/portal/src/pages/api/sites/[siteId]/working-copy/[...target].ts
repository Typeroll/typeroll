// Working-copy operations for the editors:
//   GET    → read the copy (null when none)
//   PUT    → shallow-merge fields (autosave)
//   POST   → COMMIT: promote the copy through the canonical write path
//            (revision snapshot, SEO transform, redirect hygiene) + delete it
//   DELETE → discard
//
// Target address is the trailing path: `page/{id}`, `partial/{id}`,
// `item/{collection}/{itemId}`. The commit logic lives in
// lib/working-copy.ts and is shared with the v1 REST surface so human and
// agent saves can never drift.

import { pageContentType } from '../../../../../lib/page-fields';
import { emptyFieldNotices } from '../../../../../lib/required-fields';
import type { APIRoute } from 'astro';
import { visibilityAfterWrite } from '../../../../../lib/page-visibility';
import { requireSiteAccess, requirePermission, json } from '../../../../../lib/access';
import { vstore } from '../../../../../lib/version-store';
import { writtenValidationIssues } from '../../../../../lib/written-validation';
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
} from '../../../../../lib/working-copy';

async function targetExists(ctx: WcCtx, target: WcTarget): Promise<boolean> {
  if (target.kind === 'page') {
    return !!(await vstore.page(ctx.orgId, ctx.siteId, ctx.versionId, target.id));
  }
  if (target.kind === 'partial') {
    // Partials are create-on-write (the editor opens header/footer before
    // they exist), so a working copy may precede the canonical doc.
    return true;
  }
  return false;
}

export const GET: APIRoute = async ({ cookies, params, locals }) => {
  const guard = await requireSiteAccess(cookies, params.siteId, locals);
  if (!guard.ok) return guard.response;
  const { site, versionId, owner_org_id } = guard.value;
  const target = parseWcTarget(params.target);
  if (!target) return json({ error: 'Bad working-copy target' }, 400);
  const ctx: WcCtx = { orgId: owner_org_id, siteId: site.id, versionId };
  const wc = await readWorkingCopy(ctx, target);
  return json({ working_copy: wc });
};

export const PUT: APIRoute = async ({ request, cookies, params, locals }) => {
  const guard = await requireSiteAccess(cookies, params.siteId, locals);
  if (!guard.ok) return guard.response;
  const writeCheck = requirePermission(guard.value, 'write');
  if (!writeCheck.ok) return writeCheck.response;
  const { session, site, versionId, owner_org_id, design } = guard.value;
  const target = parseWcTarget(params.target);
  if (!target) return json({ error: 'Bad working-copy target' }, 400);
  const ctx: WcCtx = { orgId: owner_org_id, siteId: site.id, versionId, canDesign: design, approver: session.email ?? undefined };

  const body = (await request.json().catch(() => null)) as
    | { fields?: Record<string, unknown> }
    | null;
  if (!body?.fields || typeof body.fields !== 'object') {
    return json({ error: 'fields object required' }, 400);
  }
  if (!(await targetExists(ctx, target))) return json({ error: 'Target not found' }, 404);

  try {
    const filtered = await filterWcFields(ctx, target, body.fields);
    const wc = await mergeWorkingCopy(ctx, target, filtered, session.email ?? undefined);
    return json({ ok: true, updated_at: wc.updated_at });
  } catch (e) {
    if (e instanceof WorkingCopyError) return json(e.toBody(), e.status);
    throw e;
  }
};

export const POST: APIRoute = async ({ cookies, params, locals }) => {
  const guard = await requireSiteAccess(cookies, params.siteId, locals);
  if (!guard.ok) return guard.response;
  const writeCheck = requirePermission(guard.value, 'write');
  if (!writeCheck.ok) return writeCheck.response;
  const { session, site, versionId, owner_org_id, design } = guard.value;
  const target = parseWcTarget(params.target);
  if (!target) return json({ error: 'Bad working-copy target' }, 400);
  try {
    const result = await commitWorkingCopy(
      { orgId: owner_org_id, siteId: site.id, versionId, canDesign: design },
      target,
      session.email ?? 'unknown',
    );
    // The editor shows the saved page's malformed links beside its other save warnings.
    const saved = target.kind === 'page' ? await vstore.page(owner_org_id, site.id, versionId, target.id) : null;
    const written = saved ? writtenValidationIssues(saved, saved) : {};
    const type = saved ? await pageContentType({ orgId: owner_org_id, siteId: site.id, versionId }, saved) : null;
    return json({ ok: true, ...result, ...written, ...(saved ? { visibility: await visibilityAfterWrite({ orgId: owner_org_id, siteId: site.id, versionId }, { page: saved }) } : {}), field_notices: saved && type ? emptyFieldNotices(type, saved) : [] });
  } catch (e) {
    if (e instanceof WorkingCopyError) return json(e.toBody(), e.status);
    throw e;
  }
};

export const DELETE: APIRoute = async ({ cookies, params, locals, request }) => {
  const guard = await requireSiteAccess(cookies, params.siteId, locals);
  if (!guard.ok) return guard.response;
  const writeCheck = requirePermission(guard.value, 'write');
  if (!writeCheck.ok) return writeCheck.response;
  const { site, versionId, owner_org_id } = guard.value;
  const target = parseWcTarget(params.target);
  if (!target) return json({ error: 'Bad working-copy target' }, 400);
  // ?if_updated_at= discards only the copy the caller read; a newer edit is kept (409).
  const ifUpdatedAt = new URL(request.url).searchParams.get('if_updated_at') || undefined;
  if (!(await discardWorkingCopy({ orgId: owner_org_id, siteId: site.id, versionId }, target, ifUpdatedAt))) {
    return json({ error: 'The draft changed after it was read; it was kept.', code: 'working_copy_changed' }, 409);
  }
  return json({ ok: true });
};
