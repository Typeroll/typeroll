// POST /api/v1/sites/{siteId}/records/{namespace}/{type}/{recordId}/revisions/{revId}/restore
//
// Put the record back to the value it had before revision {revId}. The
// restore is a write with its own revision, so it can be undone. A revision
// that added the record cannot be restored (records are never deleted), and
// append-only types (the notebook log) are not restored. Site administrators
// only.

import type { APIRoute } from 'astro';
import { apiError, apiResponse, requireApiKey } from '../../../../../../../../../../../lib/api-auth';
import { pathParam } from '../../../../../../../../../../../lib/path-param';
import { restoreSiteRecordRevision } from '../../../../../../../../../../../lib/site-records/store';
import { apiRecordCaller, recordFailure, routeRecordType } from '../../../../../../../../../../../lib/site-records/api';

export const POST: APIRoute = async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  const ctx = guard.value;
  const definition = await routeRecordType(ctx, params);
  if (definition instanceof Response) return definition;
  const id = pathParam(params.recordId);
  const revId = pathParam(params.revId);
  if (!id || !revId) return apiError('Missing recordId or revId', 400, ctx);
  try {
    const record = await restoreSiteRecordRevision(ctx, definition, apiRecordCaller(ctx, definition), id, revId);
    return apiResponse(ctx, { record, restored_revision: revId }, 200, { restored_revision: revId });
  } catch (error) { return recordFailure(error, ctx); }
};
