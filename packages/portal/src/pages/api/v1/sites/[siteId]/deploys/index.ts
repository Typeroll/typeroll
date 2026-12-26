// GET /api/v1/sites/{siteId}/deploys
//
// Lists recent deploy jobs, newest first. Capped at 50 so a chatty
// integration can't pull a massive history. A failed publication whose built
// site is kept for an upload retry also carries `upload_recovery` (additive),
// as the portal's job list does. Each job is a summary: the lists of
// publication check findings, link warnings and changed pages are left out,
// with their counts kept and `details_omitted` naming them; `?full=true`
// answers every job whole, and the job's own route always does.

import type { APIRoute } from 'astro';
import { apiResponse, requireApiKey } from '../../../../../../lib/api-auth';
import { getStore } from '../../../../../../lib/datastore';
import { withUploadRecovery } from '../../../../../../lib/builds/public-progress';
import { summarizeDeployJob } from '../../../../../../lib/deploy/job-summary';
import { paths } from '@typeroll/shared';
import type { DeployJob } from '@typeroll/shared';

export const GET: APIRoute = async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  const ctx = guard.value;
  const recent = (await getStore().listDocs<DeployJob>(paths.deploys(ctx.orgId, ctx.siteId), { limit: 50, newest: true }))
    .sort((a, b) => (b.started_at ?? '').localeCompare(a.started_at ?? ''));
  const jobs = await Promise.all(recent.map(job => withUploadRecovery(ctx.orgId, ctx.siteId, job)));
  const full = new URL(request.url).searchParams.get('full') === 'true';
  return apiResponse(ctx, { jobs: full ? jobs : jobs.map(summarizeDeployJob) });
};
