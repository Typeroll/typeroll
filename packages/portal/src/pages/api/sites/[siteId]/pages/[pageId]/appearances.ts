// GET /api/sites/{siteId}/pages/{pageId}/appearances
//
// Where a record without a page of its own is shown (lib/record-appearances).
// Read by the record's form, which has no preview.

import type { APIRoute } from 'astro';
import { requireSiteAccess, json } from '../../../../../../lib/access';
import { recordAppearancesAnswer } from '../../../../../../lib/record-appearances';
import { pathParam } from '../../../../../../lib/path-param';

export const GET: APIRoute = async ({ cookies, params, locals }) => {
  const guard = await requireSiteAccess(cookies, params.siteId, locals);
  if (!guard.ok) return guard.response;
  const { site, versionId, owner_org_id } = guard.value;
  const pageId = pathParam(params.pageId);
  if (!pageId) return json({ error: 'Missing pageId' }, 400);
  const answer = await recordAppearancesAnswer({ orgId: owner_org_id, siteId: site.id, versionId }, pageId);
  return 'error' in answer ? json({ error: answer.error, code: answer.code }, answer.status) : json(answer.value);
};
