// GET  /api/sites/{siteId}/access-group — the Site's access group, where the
//      signed-in person may move it, and its latest moves
// POST /api/sites/{siteId}/access-group — JSON { access_group, reason? }: move
//      the Site (Site settings › Access & AI › Access group)
//
// The session counterpart of /api/v1/sites/{siteId}/access-group: the
// Organization that owns the Site, admin permission to move, and with an
// external access provider administrator rights in both groups, asked again
// at the time of the move (lib/access-provider/site-groups.ts).

import type { APIRoute } from 'astro';
import { isArchivedSite, siteTransferFrozen } from '@typeroll/shared';
import { json, requireOwnerPermission, requireSiteAccess } from '../../../../lib/access';
import { accessGroupFailure, moveSiteAccessGroup, parseAccessGroupInput, siteAccessGroupView } from '../../../../lib/access-provider/site-groups';

const OWNER_ONLY = 'Only the Organization that owns this Site can see and change its access group.';

export const GET: APIRoute = async ({ cookies, params, locals }) => {
  const guard = await requireSiteAccess(cookies, params.siteId, locals);
  if (!guard.ok) return guard.response;
  const ctx = guard.value;
  if (!ctx.is_owner) return json({ error: OWNER_ONLY, code: 'owner_organization_required' }, 403);
  const response = json(await siteAccessGroupView({ orgId: ctx.owner_org_id, site: ctx.site, userId: ctx.session.userId, siteAdmin: ctx.permission === 'admin' && !isArchivedSite(ctx.site) && !siteTransferFrozen(ctx.site) }));
  response.headers.set('Cache-Control', 'no-store');
  return response;
};

export const POST: APIRoute = async ({ request, cookies, params, locals }) => {
  const guard = await requireSiteAccess(cookies, params.siteId, locals);
  if (!guard.ok) return guard.response;
  const allowed = requireOwnerPermission(guard.value, 'admin', OWNER_ONLY);
  if (!allowed.ok) return allowed.response;
  const ctx = allowed.value;
  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  if (!body || typeof body !== 'object' || Array.isArray(body) || !('access_group' in body)) {
    return json({ error: 'Send a JSON object { access_group, reason? }: a group id, or null for the Organization\'s default group.', code: 'invalid_access_group' }, 400);
  }
  try {
    const result = await moveSiteAccessGroup({
      orgId: ctx.owner_org_id, siteId: ctx.site.id, target: parseAccessGroupInput(body.access_group) ?? null,
      actor: { kind: 'person', userId: ctx.session.userId, email: ctx.session.email ?? null }, via: 'portal', reason: body.reason,
    });
    return json(result);
  } catch (error) {
    const failure = accessGroupFailure(error);
    if (!failure) throw error;
    return json(failure.body, failure.status);
  }
};
