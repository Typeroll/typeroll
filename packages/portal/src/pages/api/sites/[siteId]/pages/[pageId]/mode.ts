// POST /api/sites/{siteId}/pages/{pageId}/mode
//   body: { to: 'blocks', convert?: boolean }
//
// Switch an existing HTML page to blocks. Always snapshots a revision before
// the flip so the previous state survives. `to: 'html'` is refused
// (html_mode_removed): no page switches to HTML. `convert: true` is refused:
// no automatic converter is available, and this route never rewrites the body.

import type { APIRoute } from 'astro';
import { json, requireSiteAccess, requirePermission } from '../../../../../../lib/access';
import { vstore } from '../../../../../../lib/version-store';
import { snapshotRevision } from '../../../../../../lib/revisions';
import { AUTOMATIC_CONVERSION_REFUSAL, HTML_MODE_REMOVED, htmlModeRemovedMessage } from '../../../../../../lib/html-mode';
import type { Page } from '@typeroll/shared';
import { structureLockRefusal } from '../../../../../../lib/structure-lock';

export const POST: APIRoute = async ({ request, cookies, params, locals }) => {
  const guard = await requireSiteAccess(cookies, params.siteId, locals);
  if (!guard.ok) return guard.response;
  const writeCheck = requirePermission(guard.value, 'write');
  if (!writeCheck.ok) return writeCheck.response;
  const { session, site, versionId, owner_org_id } = guard.value;
  const pageId = params.pageId;
  if (!pageId) return json({ error: 'Missing pageId' }, 400);

  const body = await request.json().catch(() => null) as {
    to?: 'blocks' | 'html';
    convert?: boolean;
  } | null;
  if (!body?.to || (body.to !== 'blocks' && body.to !== 'html')) {
    return json({ error: 'body.to must be "blocks" or "html"' }, 400);
  }
  if (body.to === 'html') return json({ error: htmlModeRemovedMessage('switch'), code: HTML_MODE_REMOVED }, 400);
  if (body.convert) return json({ error: AUTOMATIC_CONVERSION_REFUSAL }, 400);
  const locked = await structureLockRefusal({ orgId: owner_org_id, siteId: site.id, versionId, canDesign: guard.value.design });
  if (locked) return locked;

  const page = await vstore.page(owner_org_id, site.id, versionId, pageId);
  if (!page) return json({ error: 'Not found' }, 404);
  if (page.content_mode === body.to) {
    return json({ ok: true, content_mode: body.to, unchanged: true });
  }

  // Always snapshot before destructive change so users can restore.
  await snapshotRevision({
    orgId: owner_org_id,
    siteId: site.id,
    versionId,
    kind: 'page',
    resourceIds: [pageId],
    doc: page as unknown as Record<string, unknown>,
    createdBy: session.userId ?? 'system',
    note: `Pre-mode-switch: ${page.content_mode} → ${body.to}`,
  });

  // HTML → blocks does not rewrite the body. Existing blocks stay;
  // html_content remains on the page, unused, and in the revision.
  const update: Partial<Page> = { content_mode: 'blocks', blocks: page.blocks ?? [] };

  await vstore.writePage(owner_org_id, site.id, versionId, pageId, update);
  return json({ ok: true, content_mode: body.to });
};
