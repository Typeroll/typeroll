// GET /api/v1/organization/site-transfers?direction=incoming|outgoing&status=pending|executing|completed|declined|cancelled|expired
// — site transfers the Organization sends or receives, newest first:
// { transfers: [...] }.
//
// A personal connection (MCP or personal API token) of an owner or
// administrator in the Organization named by Typeroll-Organization.
// Organization API keys cannot: transfers are decisions of the people who
// own or run the Organization. Same records as GET /api/orgs/{orgId}/site-transfers.

import type { APIRoute } from 'astro';
import { apiResponse } from '../../../../lib/api-auth';
import { listSiteTransfers } from '../../../../lib/site-transfer/service';
import { requireTransferManager } from '../../../../lib/site-transfer/api-guard';

export const GET: APIRoute = async ({ request, url }) => {
  const guard = await requireTransferManager(request);
  if (!guard.ok) return guard.response;
  const { ctx } = guard.value;
  const transfers = await listSiteTransfers(ctx.tokenOrgId, { direction: url.searchParams.get('direction'), status: url.searchParams.get('status') });
  const response = apiResponse(ctx, { transfers });
  response.headers.set('Cache-Control', 'no-store');
  return response;
};
