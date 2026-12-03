import type { APIRoute } from 'astro';
import { json, requireSiteAccess } from '../../../../lib/access';
import { currentLiveTypes } from '../../../../lib/live-lists';

/** Content types whose records are in lists that update without a publication. */
export const GET: APIRoute = async ({ cookies, params, locals }) => {
  const guard = await requireSiteAccess(cookies, params.siteId, locals);
  if (!guard.ok) return guard.response;
  return json({ types: await currentLiveTypes(guard.value.owner_org_id, guard.value.site.id) });
};
