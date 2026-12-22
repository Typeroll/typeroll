import type { APIRoute } from 'astro';
import { json, requirePermission, requireSiteAccess } from '../../../../../../lib/access';
import { readPageVisibility, retryPageVisibility } from '../../../../../../lib/page-visibility';
import { pathParam } from '../../../../../../lib/path-param';

/** What visitors see of this page now. POST writes again what did not reach the live site. The same answers as in REST. */
const answer = (look: typeof readPageVisibility, write: boolean): APIRoute => async ({ cookies, params, locals }) => {
  const guard = await requireSiteAccess(cookies, params.siteId, locals);
  if (!guard.ok) return guard.response;
  if (write) { const check = requirePermission(guard.value, 'write'); if (!check.ok) return check.response; }
  const pageId = pathParam(params.pageId);
  if (!pageId) return json({ error: 'Missing pageId' }, 400);
  const { owner_org_id: orgId, site, versionId } = guard.value;
  const visibility = await look({ orgId, siteId: site.id, versionId }, pageId);
  return visibility ? json({ page_id: pageId, visibility }) : json({ error: 'Page not found' }, 404);
};

export const GET = answer(readPageVisibility, false);
export const POST = answer(retryPageVisibility, true);
