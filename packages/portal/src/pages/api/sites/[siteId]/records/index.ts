// GET /api/sites/{siteId}/records[?namespace=notebook]
//
// The portal's view of GET /api/v1/sites/{siteId}/records: the Site's record
// types the signed-in person may read, with their schemas, permissions,
// counts and last changes. Site records are never published.

import type { APIRoute } from 'astro';
import { json } from '../../../../../lib/access';
import { listSiteRecordTypes } from '../../../../../lib/site-records/store';
import { sessionRecordRoute } from '../../../../../lib/site-records/session';

export const GET: APIRoute = async (context) => {
  const route = await sessionRecordRoute(context);
  if (route instanceof Response) return route;
  const namespace = context.url.searchParams.get('namespace') ?? undefined;
  return json({ types: await listSiteRecordTypes(route.scope, route.ctx.permission, { namespace }) });
};
