// GET /api/v1/sites/{siteId}/deploys
//
// Lists recent deploy jobs, newest first. Capped at 50 so a chatty
// integration can't pull a massive history. A failed publication whose built
// site is kept for an upload retry also carries `upload_recovery` (additive),
// as the portal's job list does.

import type { APIRoute } from 'astro';
import { apiResponse, requireApiKey } from '../../../../../../lib/api-auth';
import { getStore } from '../../../../../../lib/datastore';
import { withUploadRecovery } from '../../../../../../lib/builds/public-progress';
import { paths } from '@typeroll/shared';
import type { DeployJob } from '@typeroll/shared';

export const GET: APIRoute = async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  const ctx = guard.value;
  const all = await getStore().listDocs<DeployJob>(paths.deploys(ctx.orgId, ctx.siteId));
  const recent = all
    .sort((a, b) => (b.started_at ?? '').localeCompare(a.started_at ?? ''))
    .slice(0, 50);
  const jobs = await Promise.all(recent.map(job => withUploadRecovery(ctx.orgId, ctx.siteId, job)));
  return apiResponse(ctx, { jobs });
};
