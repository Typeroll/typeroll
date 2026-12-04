// DELETE /api/v1/organization/integrations/{toolId} — remove one of the
// organization's own tool descriptions. Bundled and shared tools stay.

import type { APIRoute } from 'astro';
import { apiError, apiResponse } from '../../../../../lib/api-auth';
import { removeConnector } from '../../../../../lib/connectors/registry';
import { requireApiMemberActor } from '../../../../../lib/member-api';

export const DELETE: APIRoute = async ({ request, params }) => {
  const guard = await requireApiMemberActor(request);
  if (!guard.ok) return guard.response;
  const { ctx, actor } = guard.value;
  if (actor.role !== 'owner' && actor.role !== 'admin') return apiError('Only Organization owners and admins can remove tools', 403, ctx);
  const id = String(params.toolId ?? '');
  return await removeConnector(ctx.tokenOrgId, id) ? apiResponse(ctx, { ok: true, id }) : apiError('Not found', 404, ctx);
};
