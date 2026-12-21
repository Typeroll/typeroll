import type { APIRoute } from 'astro';
import { requireSiteAccess, json, requirePermission } from '../../../../../../lib/access';
import { vstore } from '../../../../../../lib/version-store';
import { listRevisions, getRevision, snapshotRevision } from '../../../../../../lib/revisions';
import type { Page } from '@typeroll/shared';
import { contentLimitRefusal, contentTypeAllowed } from '../../../../../../lib/content-limit';
import { structureLockRefusal } from '../../../../../../lib/structure-lock';
import { pageContentType } from '../../../../../../lib/page-fields';
import { requiredFieldsRefusal } from '../../../../../../lib/required-fields';
import { BLOCKS_INSTEAD, HTML_MODE_REMOVED } from '../../../../../../lib/html-mode';

export const GET: APIRoute = async ({ cookies, params, locals }) => {
  const guard = await requireSiteAccess(cookies, params.siteId, locals);
  if (!guard.ok) return guard.response;
  const { session, site, versionId, owner_org_id } = guard.value;
  const { pageId } = params;
  if (!pageId) return json({ error: 'Missing pageId' }, 400);

  const revs = await listRevisions({
    orgId: owner_org_id,
    siteId: site.id,
    versionId,
    kind: 'page',
    resourceIds: [pageId],
  });
  return json({ revisions: revs });
};

/** Restore the given revision. Snapshots the current state first so the
 *  restore itself shows up in history and is undoable. */
export const POST: APIRoute = async ({ request, cookies, params, locals }) => {
  const guard = await requireSiteAccess(cookies, params.siteId, locals);
  if (!guard.ok) return guard.response;
  const writeCheck = requirePermission(guard.value, 'write');
  if (!writeCheck.ok) return writeCheck.response;
  const { session, site, versionId, owner_org_id } = guard.value;
  const { pageId } = params;
  if (!pageId) return json({ error: 'Missing pageId' }, 400);

  const { revId } = (await request.json()) as { revId?: string };
  if (!revId) return json({ error: 'revId required' }, 400);

  const rev = await getRevision({
    orgId: owner_org_id,
    siteId: site.id,
    versionId,
    kind: 'page',
    resourceIds: [pageId],
    revId,
  });
  if (!rev) return json({ error: 'Revision not found' }, 404);

  const current = await vstore.page(owner_org_id, site.id, versionId, pageId);
  // Restoring an older version may bring back other blocks: a structural change on a locked site.
  const restoredDoc = rev.doc as Partial<Page>;
  // A blocks page does not go back to HTML mode, also not through its history.
  const restoredMode = restoredDoc.content_mode
    ?? (Array.isArray(restoredDoc.blocks) ? 'blocks' : typeof restoredDoc.html_content === 'string' ? 'html' : undefined);
  if (current?.content_mode === 'blocks' && restoredMode === 'html') {
    return json({ error: `This revision was saved in HTML mode, and a page cannot be switched back to HTML. ${BLOCKS_INSTEAD} Copy what you need from the revision into blocks.`, code: HTML_MODE_REMOVED }, 409);
  }
  const limit = guard.value.content_types;
  if (limit && !contentTypeAllowed(limit, restoredDoc.content_type)) return json(contentLimitRefusal(limit), 403);
  const locked = await structureLockRefusal({ orgId: owner_org_id, siteId: site.id, versionId, canDesign: guard.value.design },
    String(restoredDoc.template ?? '') !== String(current?.template ?? '') || (restoredDoc.content_mode ?? current?.content_mode) !== current?.content_mode
      ? undefined : { before: current?.blocks, after: restoredDoc.blocks ?? current?.blocks });
  if (locked) return locked;
  const type = current ? await pageContentType({ orgId: owner_org_id, siteId: site.id, versionId }, current) : null;
  const incomplete = current && type ? requiredFieldsRefusal(type, { ...current, ...restoredDoc, fields: { ...current.fields, ...restoredDoc.fields } }, current, { actor: 'portal' }) : null;
  if (incomplete) return json({ error: incomplete.message, code: incomplete.code, details: incomplete.details }, 400);
  if (current) {
    await snapshotRevision({
      orgId: owner_org_id,
      siteId: site.id,
      versionId,
      kind: 'page',
      resourceIds: [pageId],
      doc: current as unknown as Record<string, unknown>,
      createdBy: session.email ?? 'unknown',
      note: `Replaced by restore of ${revId}`,
    });
  }

  // Restored doc gets a fresh updated timestamp so its position in lists is
  // current. The body is the snapshot; status falls back to the current
  // page's status when the snapshot doesn't include one.
  const restored = {
    ...(rev.doc as Partial<Page>),
    date_updated: new Date().toISOString(),
  };
  await vstore.writePage(owner_org_id, site.id, versionId, pageId, restored, { actor: 'portal', actorId: session.userId, ...(current ? { expected: current } : {}) });
  return json({ ok: true });
};
