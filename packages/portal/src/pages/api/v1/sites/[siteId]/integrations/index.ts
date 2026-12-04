// GET /api/v1/sites/{siteId}/integrations — every tool the site can use, what
// each does and whether it is connected. Secrets are never returned.

import type { APIRoute } from 'astro';
import { apiError, apiResponse, requireApiKey } from '../../../../../../lib/api-auth';
import { siteIntegrations } from '../../../../../../lib/connectors/site';

export const GET: APIRoute = async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  const ctx = guard.value;
  if (ctx.permission !== 'admin') return apiError('Insufficient permission (admin required)', 403, ctx);
  return apiResponse(ctx, await siteIntegrations(ctx.orgId, ctx.siteId));
};
