// GET /api/v1/sites/{siteId}/deploys/{jobId}/files
//
// The files a publication published, with path, kind, size and SHA-256, read
// from the file list the publication recorded before its upload (never from
// the live site). Paginated by path: pass `next_cursor` back as `cursor`.
// Query: cursor, limit (1–2000, default 500), changed_only (true: only files
// new, changed or removed since the previous publication), kind (page, file,
// redirect, removed) and prefix (e.g. /blog/).

import type { APIRoute } from 'astro';
import { apiError, apiResponse, requireApiKey } from '../../../../../../../lib/api-auth';
import { getStore } from '../../../../../../../lib/datastore';
import { paths } from '@typeroll/shared';
import type { DeployJob } from '@typeroll/shared';
import { ConnectionError } from '../../../../../../../lib/publishing/connections';
import { publishedFilesQuery, readPublishedFiles } from '../../../../../../../lib/publishing/published-files';

export const GET: APIRoute = async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  const ctx = guard.value;
  const jobId = params.jobId;
  if (!jobId) return apiError('Missing jobId', 400, ctx);
  const job = await getStore().getDoc<DeployJob>(paths.deploy(ctx.orgId, ctx.siteId, jobId));
  if (!job) return apiError('Not found', 404, ctx);
  try {
    return apiResponse(ctx, await readPublishedFiles(ctx.orgId, { ...job, id: jobId }, publishedFilesQuery(new URL(request.url).searchParams)));
  } catch (error) {
    if (error instanceof ConnectionError) return apiError(error.message, error.status, ctx, { code: error.code });
    throw error;
  }
};
