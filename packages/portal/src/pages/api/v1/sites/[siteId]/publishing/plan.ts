import { logSkipped } from '../../../../../../lib/runtime/error-log';
import type { APIRoute } from 'astro';
import { requireApiKey, apiResponse, apiError, isApiSiteOwner } from '../../../../../../lib/api-auth';
import { previewPublicationImpact } from '../../../../../../lib/publishing/impact-preview';
import { withLiveChanges } from '../../../../../../lib/publishing/live-changes';
import { publicationPlan } from '../../../../../../lib/publishing/publication-plan';

/** Read only: what a publication of this version contains, what blocks it, how long it takes and the steps left. */
export const GET: APIRoute = async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  const { orgId, siteId, versionId } = guard.value;
  // Other sites' builds and the owner's change actors are only for the owning organization.
  const owner = await isApiSiteOwner(guard.value);
  try {
    const plan = await publicationPlan(orgId, siteId, versionId, { owner, comparison: previewPublicationImpact(orgId, siteId, versionId, Infinity) });
    return apiResponse(guard.value, { ...plan, impact: plan.impact && await withLiveChanges({ orgId, siteId, versionId }, plan.impact) });
  }
  catch (error) { logSkipped('plan/GET/apiResponse', error); return apiError('The publication plan could not be prepared. Check publishing setup and content, then try again.', 409); }
};
