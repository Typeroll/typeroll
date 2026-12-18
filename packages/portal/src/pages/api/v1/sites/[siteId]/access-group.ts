// GET  /api/v1/sites/{siteId}/access-group — the Site's access group, whether
//      the caller may move it and to which groups, and its latest moves
// POST /api/v1/sites/{siteId}/access-group — { access_group, reason? }: move
//      the Site to another access group (null: the Organization's default)
//
// The Organization that owns the Site only: a share, a site member and an
// Extension installation are refused. Moving needs admin permission on the
// Site, and with an external access provider administrator rights (or the
// Organization role owner or admin) in both the current and the new group,
// asked from the provider again at the time of the move; Organization and
// Site API keys cannot move a Site then. Rules: lib/access-provider/site-groups.ts.

import type { APIRoute } from 'astro';
import { isArchivedSite, siteTransferFrozen } from '@typeroll/shared';
import { apiError, apiResponse, isApiSiteOwner, requireApiKey, type ApiContext } from '../../../../../lib/api-auth';
import {
  accessGroupFailure, moveSiteAccessGroup, parseAccessGroupInput, siteAccessGroupView, type AccessGroupActor,
} from '../../../../../lib/access-provider/site-groups';

const OWNER_ONLY = 'Only the Organization that owns this Site can see and change its access group.';

function actorOf(ctx: ApiContext): AccessGroupActor {
  return ctx.personalUserId ? { kind: 'person', userId: ctx.personalUserId } : { kind: 'org_key', id: ctx.keyPrefix };
}

export const GET: APIRoute = async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  const ctx = guard.value;
  if (!await isApiSiteOwner(ctx)) return apiError(OWNER_ONLY, 403, ctx, { code: 'owner_organization_required' });
  const view = await siteAccessGroupView({ orgId: ctx.orgId, site: ctx.site, userId: ctx.personalUserId ?? null, siteAdmin: ctx.permission === 'admin' && !isArchivedSite(ctx.site) && !siteTransferFrozen(ctx.site) });
  const response = apiResponse(ctx, view);
  response.headers.set('Cache-Control', 'no-store');
  return response;
};

export const POST: APIRoute = async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  const ctx = guard.value;
  if (!await isApiSiteOwner(ctx)) return apiError(OWNER_ONLY, 403, ctx, { code: 'owner_organization_required' });
  if (ctx.permission !== 'admin') return apiError('Moving a Site to another access group needs admin permission on the Site.', 403, ctx, { code: 'insufficient_permission' });
  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  if (!body || typeof body !== 'object' || Array.isArray(body)) return apiError('Send a JSON object { access_group, reason? }.', 400, ctx, { code: 'invalid_body' });
  const unknown = Object.keys(body).filter(key => key !== 'access_group' && key !== 'reason');
  if (unknown.length) return apiError(`Unknown field${unknown.length > 1 ? 's' : ''}: ${unknown.join(', ')}. Accepted fields: access_group, reason.`, 400, ctx, { code: 'unknown_field' });
  if (!('access_group' in body)) return apiError('access_group is required: a group id, or null for the Organization\'s default group.', 400, ctx, { code: 'invalid_access_group' });
  try {
    const target = parseAccessGroupInput(body.access_group) ?? null;
    const result = await moveSiteAccessGroup({ orgId: ctx.orgId, siteId: ctx.siteId, target, actor: actorOf(ctx), via: 'api', reason: body.reason });
    return apiResponse(ctx, result, 200, body);
  } catch (error) {
    const failure = accessGroupFailure(error);
    if (!failure) throw error;
    return apiResponse(ctx, failure.body, failure.status, body);
  }
};
