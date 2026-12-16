// GET  /api/sites/{siteId}/records/{namespace}/{type}
//      ?limit=&cursor=&page_id=&include_superseded=true&filter.<field>=<value>
//      One page of records, oldest first; sensitive fields are left out.
// POST /api/sites/{siteId}/records/{namespace}/{type}
//      body: { data, page_id?, supersedes? } adds a record. Editors and up.
//
// The portal's session routes for the Notebook and the Page notes; the same
// store, validation, permissions and history as the v1 routes.

import type { APIRoute } from 'astro';
import { json } from '../../../../../../../lib/access';
import { addSiteRecord, listSiteRecords } from '../../../../../../../lib/site-records/store';
import { listOptionsFromQuery, sessionJsonObject, sessionRecordFailure, sessionRecordRoute } from '../../../../../../../lib/site-records/session';

export const GET: APIRoute = async (context) => {
  const route = await sessionRecordRoute(context);
  if (route instanceof Response) return route;
  try {
    return json(await listSiteRecords(route.scope, route.definition!, route.ctx.permission, listOptionsFromQuery(route.definition!, context.url.searchParams)));
  } catch (error) { return sessionRecordFailure(error); }
};

export const POST: APIRoute = async (context) => {
  const route = await sessionRecordRoute(context, 'write');
  if (route instanceof Response) return route;
  const body = await sessionJsonObject(context.request);
  if (!body) return json({ error: 'Invalid JSON body' }, 400);
  const unknown = Object.keys(body).filter(key => !['data', 'page_id', 'supersedes'].includes(key));
  if (unknown.length) return json({ error: `Unknown fields: ${unknown.join(', ')}. Send { data, page_id?, supersedes? }.` }, 400);
  try {
    const record = await addSiteRecord(route.scope, route.definition!, route.caller, {
      data: body.data, page_id: body.page_id,
      ...(typeof body.supersedes === 'string' ? { supersedes: body.supersedes } : {}),
    });
    return json({ record }, 201);
  } catch (error) { return sessionRecordFailure(error); }
};
