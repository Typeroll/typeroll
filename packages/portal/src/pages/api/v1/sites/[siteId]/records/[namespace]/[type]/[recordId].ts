// GET   /api/v1/sites/{siteId}/records/{namespace}/{type}/{recordId}
//       One record. Sensitive fields only for the roles the type allows.
// PATCH /api/v1/sites/{siteId}/records/{namespace}/{type}/{recordId}
//       body: { data?, page_id?, expected_updated_at? }
//       Change the named fields (null clears one); the rest is kept.
//       Append-only types refuse it. Records are never deleted: supersede a
//       rule or decision by setting `superseded_by` (or add the new one with
//       `supersedes`). Editors and up; every write keeps a revision.

import type { APIRoute } from 'astro';
import { apiError, apiResponse, requireApiKey } from '../../../../../../../../lib/api-auth';
import { pathParam } from '../../../../../../../../lib/path-param';
import { readSiteRecord, updateSiteRecord } from '../../../../../../../../lib/site-records/store';
import { apiRecordCaller, auditBody, jsonObject, recordFailure, recordReader, routeRecordType } from '../../../../../../../../lib/site-records/api';

export const GET: APIRoute = async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  const ctx = guard.value;
  const definition = await routeRecordType(ctx, params);
  if (definition instanceof Response) return definition;
  const id = pathParam(params.recordId);
  if (!id) return apiError('Missing recordId', 400, ctx);
  try {
    const record = await readSiteRecord(ctx, definition, recordReader(ctx, definition), id);
    if (!record) return apiError(`No ${definition.label.toLowerCase()} ${id} on this Site.`, 404, ctx, { code: 'record_not_found' });
    return apiResponse(ctx, { record });
  } catch (error) { return recordFailure(error, ctx); }
};

export const PATCH: APIRoute = async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  const ctx = guard.value;
  const definition = await routeRecordType(ctx, params);
  if (definition instanceof Response) return definition;
  const id = pathParam(params.recordId);
  if (!id) return apiError('Missing recordId', 400, ctx);
  const body = await jsonObject(request);
  if (!body) return apiError('Invalid JSON body', 400, ctx);
  const unknown = Object.keys(body).filter(key => !['data', 'page_id', 'expected_updated_at'].includes(key));
  if (unknown.length) return apiError(`Unknown fields: ${unknown.join(', ')}. Send { data?, page_id?, expected_updated_at? }.`, 400, ctx);
  try {
    const record = await updateSiteRecord(ctx, definition, apiRecordCaller(ctx, definition), id, {
      data: body.data, page_id: body.page_id,
      ...(typeof body.expected_updated_at === 'string' ? { expected_updated_at: body.expected_updated_at } : {}),
    });
    return apiResponse(ctx, { record }, 200, auditBody(definition, body));
  } catch (error) { return recordFailure(error, ctx); }
};
