// PUT /api/v1/sites/{siteId}/content-access/{userId} — { content_types }:
// choose the only content types the person may change on this site. Same
// callers as GET …/content-access (lib/content-access-people.ts).

import type { APIRoute } from 'astro';
import { apiResponse, requireApiKey } from '../../../../../../lib/api-auth';
import { chooseContentTypes } from '../../../../../../lib/content-access-people';
import { apiContentAccessActor, noStore, siteMemberErrorResponse } from '../../../../../../lib/site-member-routes';

export const PUT: APIRoute = async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  const ctx = guard.value;
  const actor = await apiContentAccessActor(ctx);
  if (!actor.ok) return actor.response;
  const body = await request.json().catch(() => null) as { content_types?: unknown } | null;
  try {
    const person = await chooseContentTypes({ ref: { orgId: ctx.orgId, siteId: ctx.siteId }, actor: actor.value, via: 'api', userId: params.userId ?? '', contentTypes: body?.content_types });
    return noStore(apiResponse(ctx, { person }, 200, body));
  } catch (error) { return siteMemberErrorResponse(error, ctx); }
};
