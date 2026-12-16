import type { APIRoute } from 'astro';
import { requireApiKey, apiResponse, apiError } from '../../../../../../lib/api-auth';
import { DOMAIN_TRAFFIC_REFUSAL, apiPublishRequired } from '../../../../../../lib/site-authority';
import { connectionFailure, publishingJsonBody } from '../../../../../../lib/publishing/http';
import { prepareDomainTransition } from '../../../../../../lib/publishing/domain-transition';

export const POST: APIRoute = async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  if (guard.value.permission !== 'admin') return apiError('Domain management requires admin permission on the site.', 403);
  const refused = apiPublishRequired(guard.value, DOMAIN_TRAFFIC_REFUSAL);
  if (refused) return refused;
  try { return apiResponse(guard.value, await prepareDomainTransition(guard.value.orgId, guard.value.siteId, await publishingJsonBody(request))); }
  catch (error) { return connectionFailure(error); }
};
