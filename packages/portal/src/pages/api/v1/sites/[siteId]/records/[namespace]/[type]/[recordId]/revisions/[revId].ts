// GET /api/v1/sites/{siteId}/records/{namespace}/{type}/{recordId}/revisions/{revId}
//
// One revision with the record's value before that write (`previous`, null
// for the write that added it).

import type { APIRoute } from 'astro';
import { apiError, apiResponse, requireApiKey } from '../../../../../../../../../../lib/api-auth';
import { pathParam } from '../../../../../../../../../../lib/path-param';
import { readSiteRecordRevision } from '../../../../../../../../../../lib/site-records/store';
import { recordFailure, recordReader, routeRecordType } from '../../../../../../../../../../lib/site-records/api';

export const GET: APIRoute = async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  const ctx = guard.value;
  const definition = await routeRecordType(ctx, params);
  if (definition instanceof Response) return definition;
  const id = pathParam(params.recordId);
  const revId = pathParam(params.revId);
  if (!id || !revId) return apiError('Missing recordId or revId', 400, ctx);
  try {
    const revision = await readSiteRecordRevision(ctx, definition, recordReader(ctx, definition), id, revId);
    if (!revision) return apiError('Revision not found', 404, ctx, { code: 'revision_not_found' });
    return apiResponse(ctx, { revision });
  } catch (error) { return recordFailure(error, ctx); }
};
