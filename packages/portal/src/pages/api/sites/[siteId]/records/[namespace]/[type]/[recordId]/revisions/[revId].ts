// GET /api/sites/{siteId}/records/{namespace}/{type}/{recordId}/revisions/{revId}
//
// One revision with the record's value before that write (`previous`, null
// for the write that added it).

import type { APIRoute } from 'astro';
import { json } from '../../../../../../../../../lib/access';
import { pathParam } from '../../../../../../../../../lib/path-param';
import { readSiteRecordRevision } from '../../../../../../../../../lib/site-records/store';
import { sessionRecordFailure, sessionRecordRoute } from '../../../../../../../../../lib/site-records/session';

export const GET: APIRoute = async (context) => {
  const route = await sessionRecordRoute(context);
  if (route instanceof Response) return route;
  const id = pathParam(context.params.recordId);
  const revId = pathParam(context.params.revId);
  if (!id || !revId) return json({ error: 'Missing recordId or revId' }, 400);
  try {
    const revision = await readSiteRecordRevision(route.scope, route.definition!, route.ctx.permission, id, revId);
    return revision ? json({ revision }) : json({ error: 'Revision not found', code: 'revision_not_found' }, 404);
  } catch (error) { return sessionRecordFailure(error); }
};
