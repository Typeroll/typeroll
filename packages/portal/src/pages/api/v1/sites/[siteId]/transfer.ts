// GET  /api/v1/sites/{siteId}/transfer?target_organization_id=…&submissions=follow|export_then_delete
//      — what a transfer of this site to another Organization moves, keeps,
//        revokes and asks to reconnect, what blocks it, and the digest to confirm
// POST /api/v1/sites/{siteId}/transfer — { target_organization_id, submissions,
//      confirm_digest, reason?, move_domain?, accept?, hosting_group_id?, new_site_id? }: propose the
//      transfer. `move_domain: true` takes the live domain along (lib/site-transfer/domain-move.ts).
//      `accept: true` also accepts it, when the same person runs both Organizations. Otherwise nothing moves until an
//      owner or administrator of the receiving Organization accepts it
//      (POST /api/v1/organization/site-transfers/{id}/accept).
//
// Owner authority only (lib/api-auth.ts → requireApiOwnerAuthority): a
// personal connection of an owner of the Organization that owns the site.
// The rules are in lib/site-transfer.

import type { APIRoute } from 'astro';
import { apiError, apiResponse, requireApiKey, requireApiOwnerAuthority } from '../../../../../lib/api-auth';
import { createSiteTransfer, readSiteTransferInventory } from '../../../../../lib/site-transfer/service';
import { transferActor, transferOutcome } from '../../../../../lib/site-transfer/routes';

const ACTION = 'transfer this site to another organization';

export const GET: APIRoute = async ({ request, params, url }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  const allowed = await requireApiOwnerAuthority(guard.value, ACTION);
  if (!allowed.ok) return allowed.response;
  const ctx = allowed.value;
  const outcome = await transferOutcome(() => readSiteTransferInventory({
    orgId: ctx.orgId, site: ctx.site,
    query: { target_organization_id: url.searchParams.get('target_organization_id'), submissions: url.searchParams.get('submissions') ?? undefined, move_domain: url.searchParams.get('move_domain') ?? undefined },
    confirmPath: `/api/v1/sites/${ctx.siteId}/transfer`, ...(ctx.personalUserId ? { viewer: { userId: ctx.personalUserId } } : {}),
  }));
  const response = apiResponse(ctx, outcome.body, outcome.status);
  response.headers.set('Cache-Control', 'no-store');
  return response;
};

export const POST: APIRoute = async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  const allowed = await requireApiOwnerAuthority(guard.value, ACTION);
  if (!allowed.ok) return allowed.response;
  const ctx = allowed.value;
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== 'object' || Array.isArray(body)) return apiError('Invalid JSON body', 400, ctx, { code: 'invalid_body' });
  const outcome = await transferOutcome(() => createSiteTransfer({
    orgId: ctx.orgId, site: ctx.site, body, actor: transferActor({ userId: ctx.personalUserId!, role: 'owner' }, 'api'), inviteActor: { kind: 'org_member', userId: ctx.personalUserId!, email: null, role: 'owner' },
  }));
  return apiResponse(ctx, outcome.body, outcome.status, body);
};
