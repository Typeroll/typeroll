// POST /api/v1/organization/integrations — install a tool description for the
// organization, or replace its own one with the same id:
//     { description, dry_run? } → { connector, replaced }
// dry_run only checks the description. Organization API key, or a personal
// connection of an owner or administrator.

import type { APIRoute } from 'astro';
import { apiError, apiResponse } from '../../../../../lib/api-auth';
import { checkConnector, ConnectorError, installConnector } from '../../../../../lib/connectors/registry';
import { requireApiMemberActor } from '../../../../../lib/member-api';
import { logError } from '../../../../../lib/runtime/error-log';

export const POST: APIRoute = async ({ request }) => {
  const guard = await requireApiMemberActor(request);
  if (!guard.ok) return guard.response;
  const { ctx, actor } = guard.value;
  if (actor.role !== 'owner' && actor.role !== 'admin') return apiError('Only Organization owners and admins can add tools', 403, ctx);
  const body = await request.json().catch(() => null) as { description?: unknown; dry_run?: unknown } | null;
  if (!body) return apiError('Invalid JSON body', 400, ctx);
  try {
    if (body.dry_run === true) return apiResponse(ctx, { connector: checkConnector(body.description), dry_run: true });
    const result = await installConnector(ctx.tokenOrgId, body.description, actor.userId);
    return apiResponse(ctx, result, 200, { id: result.connector.id });
  } catch (error) {
    if (error instanceof ConnectorError) return apiError(error.message, error.status, ctx);
    logError('request_error', error);
    return apiError('The tool could not be added', 500, ctx);
  }
};
