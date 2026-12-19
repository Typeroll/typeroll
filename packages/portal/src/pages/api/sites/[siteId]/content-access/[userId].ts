// PUT /api/sites/{siteId}/content-access/{userId} — JSON { content_types }:
// choose the only content types the person may change on this site.

import type { APIRoute } from 'astro';
import { json, requireSiteAccess } from '../../../../../lib/access';
import { chooseContentTypes } from '../../../../../lib/content-access-people';
import { noStore, sessionContentAccessActor, siteMemberErrorResponse } from '../../../../../lib/site-member-routes';

export const PUT: APIRoute = async ({ request, cookies, params, locals }) => {
  const guard = await requireSiteAccess(cookies, params.siteId, locals);
  if (!guard.ok) return guard.response;
  const actor = await sessionContentAccessActor(guard.value);
  if (!actor.ok) return actor.response;
  const body = await request.json().catch(() => null) as { content_types?: unknown } | null;
  try {
    const person = await chooseContentTypes({
      ref: { orgId: guard.value.owner_org_id, siteId: guard.value.site.id }, actor: actor.value, via: 'portal', userId: params.userId ?? '', contentTypes: body?.content_types,
    });
    return noStore(json({ person }));
  } catch (error) { return siteMemberErrorResponse(error); }
};
