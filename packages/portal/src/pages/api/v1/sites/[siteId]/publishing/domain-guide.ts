import type { APIRoute } from 'astro';
import { requireApiKey, apiResponse, apiError, isApiSiteOwner } from '../../../../../../lib/api-auth';
import { DOMAIN_TRAFFIC_ACTIONS, DOMAIN_TRAFFIC_REFUSAL, apiPublishRequired } from '../../../../../../lib/site-authority';
import { connectionFailure, publishingJsonBody } from '../../../../../../lib/publishing/http';
import { domainGuideAction, readDomainGuide } from '../../../../../../lib/publishing/domain-guide';
import { withLocalizedTitle } from '../../../../../../lib/api-language';
async function handle(request: Request, siteId: string | undefined, write: boolean) {
  const guard = await requireApiKey(request, siteId); if (!guard.ok) return guard.response;
  const ctx = guard.value;
  if (ctx.permission !== 'admin') return apiError('Domain management requires admin permission on the site.', 403);
  try {
    if (!write) return apiResponse(ctx, withLocalizedTitle(await readDomainGuide(ctx.orgId, ctx.siteId)));
    const body = await publishingJsonBody(request);
    const refused = DOMAIN_TRAFFIC_ACTIONS.has(String(body.action)) ? apiPublishRequired(ctx, DOMAIN_TRAFFIC_REFUSAL) : null;
    if (refused) return refused;
    return apiResponse(ctx, withLocalizedTitle(await domainGuideAction(ctx.orgId, ctx.siteId, body, { owner: await isApiSiteOwner(ctx) })));
  }
  catch (error) { return connectionFailure(error); }
}
export const GET: APIRoute = ({ request, params }) => handle(request, params.siteId, false);
export const POST: APIRoute = ({ request, params }) => handle(request, params.siteId, true);
