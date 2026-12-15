// GET /api/sites/{siteId}/records/{namespace}/{type}/{recordId}/revisions[?limit=]
//
// A record's history, newest first: one revision per write with its time,
// actor and action. Everyone who reads the record reads its history.

import type { APIRoute } from 'astro';
import { json } from '../../../../../../../../../lib/access';
import { pathParam } from '../../../../../../../../../lib/path-param';
import { listSiteRecordRevisions } from '../../../../../../../../../lib/site-records/store';
import { sessionRecordFailure, sessionRecordRoute } from '../../../../../../../../../lib/site-records/session';

export const GET: APIRoute = async (context) => {
  const route = await sessionRecordRoute(context);
  if (route instanceof Response) return route;
  const id = pathParam(context.params.recordId);
  if (!id) return json({ error: 'Missing recordId' }, 400);
  try {
    const limit = Number(context.url.searchParams.get('limit')) || 50;
    const history = await listSiteRecordRevisions(route.scope, route.definition!, route.ctx.permission, id, limit);
    return history ? json(history) : json({ error: `No ${route.definition!.label.toLowerCase()} ${id} on this Site.`, code: 'record_not_found' }, 404);
  } catch (error) { return sessionRecordFailure(error); }
};
