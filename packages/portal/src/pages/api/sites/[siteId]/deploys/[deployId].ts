import { publicationStatus } from '../../../../../lib/builds/public-progress';
import { refreshBuildFailure } from '../../../../../lib/builds/failure-status';
import { attachBuildFailureLog } from '../../../../../lib/builds/failure-log';
import { attachBuildPerformance } from '../../../../../lib/builds/performance';
// Poll endpoint for a deploy job. The client hits this every couple of
// seconds while the job is in 'queued' or 'running' state.

import type { APIRoute } from 'astro';
import { requireSiteAccess, json } from '../../../../../lib/access';
import { getStore } from '../../../../../lib/datastore';
import { paths } from '@typeroll/shared';
import type { DeployJob } from '@typeroll/shared';
import { refreshDeploymentAvailability } from '../../../../../lib/deploy/availability';
import { publicationReceipt } from '../../../../../lib/publishing/publication-receipt';

export const GET: APIRoute = async ({ cookies, params, locals, request }) => {
  const guard = await requireSiteAccess(cookies, params.siteId, locals);
  if (!guard.ok) return guard.response;
  const { session, site, owner_org_id } = guard.value;
  const { deployId } = params;
  if (!deployId) return json({ error: 'Missing deployId' }, 400);

  let job = await getStore().getDoc<DeployJob>(paths.deploy(owner_org_id, site.id, deployId));
  if (!job) return json({ error: 'Not found' }, 404);
  job = await refreshBuildFailure(owner_org_id, site.id, job);
  job = await attachBuildFailureLog(owner_org_id, site.id, job);
  if (['1', 'true'].includes(new URL(request.url).searchParams.get('diagnostics') ?? '')) job = await attachBuildPerformance(owner_org_id, site.id, { ...job, id: deployId });
  job = await refreshDeploymentAvailability(owner_org_id, site.id, job);
  // The phase follows the build step's saved progress, read once with build_progress.
  const status = await publicationStatus(owner_org_id, site.id, { ...job, id: deployId });
  return json({ ...status.job, build_progress: status.build_progress, publication_receipt: publicationReceipt(status.job) });
};
