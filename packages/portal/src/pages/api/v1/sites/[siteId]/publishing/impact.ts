import { fallBack, logSkipped } from '../../../../../../lib/runtime/error-log';
import type { APIRoute } from 'astro';
import { requireApiKey, apiResponse, apiError, isApiSiteOwner } from '../../../../../../lib/api-auth';
import { previewPublicationImpact } from '../../../../../../lib/publishing/impact-preview';
import { withLiveChanges } from '../../../../../../lib/publishing/live-changes';
import { publicationTargets } from '../../../../../../lib/publishing/publication-targets';
import { buildEngineRuntime } from '../../../../../../lib/builds/selection';
import { impactForViewer } from '../../../../../../lib/publishing/publication-plan';

export const GET: APIRoute = async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  const { orgId, siteId, versionId } = guard.value;
  // Targets come first in agent output: after cutover a deploy is a production release.
  const targets = await publicationTargets(orgId, siteId, versionId);
  // The engine's Node.js against this Typeroll's: a new Core can require a newer one.
  const buildEngine = await buildEngineRuntime(orgId).catch(fallBack('impact/GET/buildEngineRuntime', null));
  // changed_by names the owner organization's actors: only the owning organization sees it.
  const owner = await isApiSiteOwner(guard.value);
  try { return apiResponse(guard.value, { version_id: versionId, ...targets, ...await withLiveChanges({ orgId, siteId, versionId }, impactForViewer(await previewPublicationImpact(orgId, siteId, versionId, Infinity), owner)), ...(buildEngine ? { build_engine: buildEngine } : {}) }); }
  catch (error) { logSkipped('impact/GET/apiResponse', error); return apiError('Saved content could not be compared with the verified publication. Check content and template validity before deploying.', 409); }
};
