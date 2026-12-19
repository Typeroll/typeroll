// GET /api/sites/{siteId}/content-access — the people limited to some content
// types on this site and the types there are to choose from. Owners and
// administrators of the owning organization (lib/content-access-people.ts).

import type { APIRoute } from 'astro';
import { json, requireSiteAccess } from '../../../../../lib/access';
import { listContentAccess } from '../../../../../lib/content-access-people';
import { noStore, sessionContentAccessActor, siteMemberErrorResponse } from '../../../../../lib/site-member-routes';

export const GET: APIRoute = async ({ cookies, params, locals }) => {
  const guard = await requireSiteAccess(cookies, params.siteId, locals);
  if (!guard.ok) return guard.response;
  const actor = await sessionContentAccessActor(guard.value);
  if (!actor.ok) return actor.response;
  try { return noStore(json(await listContentAccess({ orgId: guard.value.owner_org_id, siteId: guard.value.site.id }, actor.value))); }
  catch (error) { return siteMemberErrorResponse(error); }
};
