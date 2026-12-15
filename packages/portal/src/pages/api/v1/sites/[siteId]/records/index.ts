// GET /api/v1/sites/{siteId}/records[?namespace=notebook]
//
// The Site's record types the caller may read: Core's notebook (and, later,
// the types of enabled apps), each with its JSON Schema, filterable and
// sensitive fields, permissions, limits, and its count, size and last
// change. Site records are working data about the Site; they are never
// published. Everyone with access to the Site reads the notebook.

import type { APIRoute } from 'astro';
import { apiResponse, requireApiKey } from '../../../../../../lib/api-auth';
import { listSiteRecordTypes } from '../../../../../../lib/site-records/store';

export const GET: APIRoute = async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  const ctx = guard.value;
  const namespace = new URL(request.url).searchParams.get('namespace') ?? undefined;
  return apiResponse(ctx, { types: await listSiteRecordTypes(ctx, ctx.permission, { namespace }) });
};
