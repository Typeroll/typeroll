// GET  /api/v1/sites/{siteId}/records/{namespace}/{type}
//      ?limit=&cursor=&page_id=&include_superseded=true&filter.<field>=<value>&order=newest
//      One page of records, oldest first, or the newest first with
//      order=newest (next_cursor continues either). Sensitive fields are left
//      out of lists.
// POST /api/v1/sites/{siteId}/records/{namespace}/{type}
//      body: { data, page_id?, id?, supersedes? }
//      Add a record, validated against the type's schema. Editors and up.
//      `supersedes` names the record of the same type this one replaces
//      (types that are superseded, never deleted: notebook rules and
//      decisions). Every write keeps a revision.

import type { APIRoute } from 'astro';
import type { SiteRecordTypeDefinition } from '@typeroll/shared';
import { apiError, apiResponse, requireApiKey } from '../../../../../../../../lib/api-auth';
import { addSiteRecord, listSiteRecords } from '../../../../../../../../lib/site-records/store';
import { apiRecordCaller, auditBody, jsonObject, recordFailure, recordReader, routeRecordType } from '../../../../../../../../lib/site-records/api';

function filterValue(definition: SiteRecordTypeDefinition, field: string, raw: string): string | number | boolean {
  const type = definition.schema.properties[field]?.type;
  if (type === 'boolean') return raw === 'true';
  if ((type === 'number' || type === 'integer') && raw.trim() !== '' && Number.isFinite(Number(raw))) return Number(raw);
  return raw;
}

export const GET: APIRoute = async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  const ctx = guard.value;
  const definition = await routeRecordType(ctx, params);
  if (definition instanceof Response) return definition;
  const query = new URL(request.url).searchParams;
  const filters: Record<string, string | number | boolean> = {};
  for (const [key, value] of query) if (key.startsWith('filter.')) filters[key.slice(7)] = filterValue(definition, key.slice(7), value);
  try {
    const order = query.get('order');
    const list = await listSiteRecords(ctx, definition, recordReader(ctx, definition), {
      ...(order ? { order: order as 'oldest' | 'newest' } : {}),
      filters,
      ...(query.get('page_id') ? { page_id: query.get('page_id')! } : {}),
      include_superseded: query.get('include_superseded') === 'true',
      ...(query.get('cursor') ? { cursor: query.get('cursor')! } : {}),
      ...(query.get('limit') ? { limit: Number(query.get('limit')) || 50 } : {}),
    });
    return apiResponse(ctx, list);
  } catch (error) { return recordFailure(error, ctx); }
};

export const POST: APIRoute = async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  const ctx = guard.value;
  const definition = await routeRecordType(ctx, params);
  if (definition instanceof Response) return definition;
  const body = await jsonObject(request);
  if (!body) return apiError('Invalid JSON body', 400, ctx);
  const unknown = Object.keys(body).filter(key => !['data', 'page_id', 'id', 'supersedes'].includes(key));
  if (unknown.length) return apiError(`Unknown fields: ${unknown.join(', ')}. Send { data, page_id?, id?, supersedes? }.`, 400, ctx);
  try {
    const record = await addSiteRecord(ctx, definition, apiRecordCaller(ctx, definition), {
      data: body.data, page_id: body.page_id,
      ...(typeof body.id === 'string' ? { id: body.id } : {}),
      ...(typeof body.supersedes === 'string' ? { supersedes: body.supersedes } : {}),
    });
    return apiResponse(ctx, { record }, 201, auditBody(definition, body));
  } catch (error) { return recordFailure(error, ctx); }
};
