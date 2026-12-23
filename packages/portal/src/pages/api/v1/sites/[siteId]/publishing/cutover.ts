import type { APIRoute } from 'astro';
import { requireApiKey, apiResponse, apiError, isApiSiteOwner } from '../../../../../../lib/api-auth';
import { DOMAIN_TRAFFIC_REFUSAL, apiPublishRequired } from '../../../../../../lib/site-authority';
import { connectionFailure, publishingJsonBody } from '../../../../../../lib/publishing/http';
import { approveDomainCutover } from '../../../../../../lib/publishing/domain-config';

export const POST: APIRoute = async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  if (guard.value.permission !== 'admin') return apiError('Domain management requires admin permission on the site.', 403);
  const refused = apiPublishRequired(guard.value, DOMAIN_TRAFFIC_REFUSAL);
  if (refused) return refused;
  try { return apiResponse(guard.value, await approveDomainCutover(guard.value.orgId, guard.value.siteId, await publishingJsonBody(request),
    // A share, or a site key the owning organization did not create, may switch new names; a name in use elsewhere needs the owning organization (approveDomainCutover).
    { owner: await isApiSiteOwner(guard.value) })); }
  catch (error) { return connectionFailure(error); }
};
