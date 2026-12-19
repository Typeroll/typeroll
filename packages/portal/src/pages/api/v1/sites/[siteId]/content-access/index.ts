// GET /api/v1/sites/{siteId}/content-access — the people limited to some
// content types on this site, and the types there are to choose from:
//     { managed_by, content_types: [{ id, label }], people: [{ user_id, name, content_types }] }
//
// A personal connection of an owner or administrator of the owning
// organization; with built-in access also its organization API key.

import type { APIRoute } from 'astro';
import { apiResponse, requireApiKey } from '../../../../../../lib/api-auth';
import { listContentAccess } from '../../../../../../lib/content-access-people';
import { apiContentAccessActor, noStore, siteMemberErrorResponse } from '../../../../../../lib/site-member-routes';

export const GET: APIRoute = async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  const ctx = guard.value;
  const actor = await apiContentAccessActor(ctx);
  if (!actor.ok) return actor.response;
  try { return noStore(apiResponse(ctx, await listContentAccess({ orgId: ctx.orgId, siteId: ctx.siteId }, actor.value))); }
  catch (error) { return siteMemberErrorResponse(error, ctx); }
};
