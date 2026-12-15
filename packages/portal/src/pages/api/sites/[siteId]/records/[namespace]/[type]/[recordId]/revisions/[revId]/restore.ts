// POST /api/sites/{siteId}/records/{namespace}/{type}/{recordId}/revisions/{revId}/restore
//
// Put the record back to the value it had before revision {revId}. The
// restore keeps a revision of its own, so it can be undone. Site
// administrators only; append-only types are not restored.

import type { APIRoute } from 'astro';
import { json } from '../../../../../../../../../../lib/access';
import { pathParam } from '../../../../../../../../../../lib/path-param';
import { restoreSiteRecordRevision } from '../../../../../../../../../../lib/site-records/store';
import { sessionRecordFailure, sessionRecordRoute } from '../../../../../../../../../../lib/site-records/session';

export const POST: APIRoute = async (context) => {
  const route = await sessionRecordRoute(context, 'admin');
  if (route instanceof Response) return route;
  const id = pathParam(context.params.recordId);
  const revId = pathParam(context.params.revId);
  if (!id || !revId) return json({ error: 'Missing recordId or revId' }, 400);
  try {
    const record = await restoreSiteRecordRevision(route.scope, route.definition!, route.caller, id, revId);
    return json({ record, restored_revision: revId });
  } catch (error) { return sessionRecordFailure(error); }
};
