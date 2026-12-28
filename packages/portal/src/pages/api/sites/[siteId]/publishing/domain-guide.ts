import type { APIRoute } from 'astro';
import { requireSiteAccess, requirePermission } from '../../../../../lib/access';
import { DOMAIN_TRAFFIC_ACTIONS, DOMAIN_TRAFFIC_REFUSAL, canPublishSite, publishRequiredRefusal } from '../../../../../lib/site-authority';
import { privateJson, connectionBody, connectionFailure } from '../../../../../lib/publishing/http';
import { domainGuideAction, readDomainGuide } from '../../../../../lib/publishing/domain-guide';
import { withLocalizedTitle } from '../../../../../lib/api-language';
export const GET: APIRoute = async context => {
  const guard = await requireSiteAccess(context.cookies, context.params.siteId, context.locals);
  if (!guard.ok) return guard.response;
  const admin = requirePermission(guard.value, 'admin'); if (!admin.ok) return admin.response;
  try { return privateJson(withLocalizedTitle(await readDomainGuide(guard.value.owner_org_id, guard.value.site.id))); }
  catch (error) { return connectionFailure(error); }
};
export const POST: APIRoute = async context => {
  const guard = await requireSiteAccess(context.cookies, context.params.siteId, context.locals);
  if (!guard.ok) return guard.response;
  const admin = requirePermission(guard.value, 'admin'); if (!admin.ok) return admin.response;
  try {
    const body = await connectionBody(context.request) as Record<string, unknown>;
    if (DOMAIN_TRAFFIC_ACTIONS.has(String(body.action)) && !canPublishSite(guard.value)) return privateJson(publishRequiredRefusal(DOMAIN_TRAFFIC_REFUSAL), 403);
    return privateJson(withLocalizedTitle(await domainGuideAction(guard.value.owner_org_id, guard.value.site.id, body, { owner: guard.value.is_owner })));
  }
  catch (error) { return connectionFailure(error); }
};
