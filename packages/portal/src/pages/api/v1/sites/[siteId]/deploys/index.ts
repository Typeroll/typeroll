// GET /api/v1/sites/{siteId}/deploys
//
// Lists the site's deploy jobs, newest first, in pages: `limit` (1–50,
// default 10) and `cursor` (the previous answer's `next_cursor`; null on the
// last page). `total` counts every job. A failed publication whose built
// site is kept for an upload retry also carries `upload_recovery` (additive),
// as the portal's job list does. Each job is a summary: the lists of
// publication check findings, link warnings and changed pages are left out,
// and the publication's bookkeeping (`git_publication`) are left out,
// with their counts kept and `details_omitted` naming them; `?full=true`
// answers every job whole, and the job's own route always does.

import type { APIRoute } from 'astro';
import { apiError, apiResponse, requireApiKey } from '../../../../../../lib/api-auth';
import { getStore } from '../../../../../../lib/datastore';
import { withUploadRecovery } from '../../../../../../lib/builds/public-progress';
import { DeployListQueryError, pageDeployJobs, summarizeDeployJob } from '../../../../../../lib/deploy/job-summary';
import { paths } from '@typeroll/shared';
import type { DeployJob } from '@typeroll/shared';

export const GET: APIRoute = async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  const ctx = guard.value;
  const query = new URL(request.url).searchParams;
  let page;
  try {
    page = pageDeployJobs(await getStore().listDocs<DeployJob>(paths.deploys(ctx.orgId, ctx.siteId)), { cursor: query.get('cursor'), limit: query.get('limit') });
  } catch (error) {
    if (error instanceof DeployListQueryError) return apiError(error.message, 400, ctx, { code: error.code });
    throw error;
  }
  const jobs = await Promise.all(page.jobs.map(job => withUploadRecovery(ctx.orgId, ctx.siteId, job)));
  return apiResponse(ctx, { jobs: query.get('full') === 'true' ? jobs : jobs.map(summarizeDeployJob), total: page.total, next_cursor: page.next_cursor });
};
