import type { APIRoute } from 'astro';
import { requireSiteAccess, requirePermission } from '../../../../../lib/access';
import { DOMAIN_TRAFFIC_REFUSAL, canPublishSite, publishRequiredRefusal } from '../../../../../lib/site-authority';
import { privateJson, connectionBody, connectionFailure } from '../../../../../lib/publishing/http';
import { prepareDomainTransition } from '../../../../../lib/publishing/domain-transition';

export const POST: APIRoute = async context => {
  const guard = await requireSiteAccess(context.cookies, context.params.siteId, context.locals);
  if (!guard.ok) return guard.response;
  const admin = requirePermission(guard.value, 'admin');
  if (!admin.ok) return admin.response;
  if (!canPublishSite(guard.value)) return privateJson(publishRequiredRefusal(DOMAIN_TRAFFIC_REFUSAL), 403);
  try { return privateJson(await prepareDomainTransition(guard.value.owner_org_id, guard.value.site.id, await connectionBody(context.request) as Record<string, unknown>)); }
  catch (error) { return connectionFailure(error); }
};
