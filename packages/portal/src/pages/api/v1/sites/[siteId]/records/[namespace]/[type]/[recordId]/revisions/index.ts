// GET /api/v1/sites/{siteId}/records/{namespace}/{type}/{recordId}/revisions[?limit=]
//
// A record's history, newest first: one revision per write (add, update,
// supersede, restore) with its time and actor. Each revision holds the value
// the record had before that write; read one for it.

import type { APIRoute } from 'astro';
import { apiError, apiResponse, requireApiKey } from '../../../../../../../../../../lib/api-auth';
import { pathParam } from '../../../../../../../../../../lib/path-param';
import { listSiteRecordRevisions } from '../../../../../../../../../../lib/site-records/store';
import { recordFailure, recordReader, routeRecordType } from '../../../../../../../../../../lib/site-records/api';

export const GET: APIRoute = async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  const ctx = guard.value;
  const definition = await routeRecordType(ctx, params);
  if (definition instanceof Response) return definition;
  const id = pathParam(params.recordId);
  if (!id) return apiError('Missing recordId', 400, ctx);
  try {
    const limit = Number(new URL(request.url).searchParams.get('limit')) || 50;
    const history = await listSiteRecordRevisions(ctx, definition, recordReader(ctx, definition), id, limit);
    if (!history) return apiError(`No ${definition.label.toLowerCase()} ${id} on this Site.`, 404, ctx, { code: 'record_not_found' });
    return apiResponse(ctx, history);
  } catch (error) { return recordFailure(error, ctx); }
};
