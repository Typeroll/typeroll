// GET  /api/sites/{siteId}/transfer?target_organization_id=…&submissions=…
//      — what transferring this site to another Organization moves, keeps and
//        revokes, what stops it, and the digest to confirm (the dialog)
// POST /api/sites/{siteId}/transfer — { target_organization_id, submissions,
//      confirm_digest, reason?, move_domain?, accept?, hosting_group_id?, new_site_id? }: propose the
//      transfer, with its live domain when `move_domain` is true; `accept` also accepts it when the same
//      person runs both Organizations
//
// The portal (session) door of Site settings › Advanced › Transfer this site.
// The rules are in lib/site-transfer, shared with /api/v1/sites/{siteId}/transfer
// (MCP get_site_transfer_inventory and create_site_transfer). Same authority:
// an owner of the Organization that owns the site. A share never qualifies.

import type { APIRoute } from 'astro';
import { json, requireSiteAccess, type SiteContext } from '../../../../lib/access';
import { organizationMembership } from '../../../../lib/organization-session';
import { createSiteTransfer, readSiteTransferInventory } from '../../../../lib/site-transfer/service';
import { transferActor, transferOutcome } from '../../../../lib/site-transfer/routes';

const OWNER_ONLY = 'Only an owner of the organization that owns this site can transfer it.';

async function requireSiteOwner(ctx: SiteContext): Promise<Response | null> {
  if (!ctx.is_owner) return json({ error: OWNER_ONLY, code: 'owner_authority_required' }, 403);
  const membership = await organizationMembership(ctx.session.userId, ctx.owner_org_id);
  if (membership?.role !== 'owner') return json({ error: OWNER_ONLY, code: 'owner_authority_required' }, 403);
  return null;
}

const noStore = (response: Response) => { response.headers.set('Cache-Control', 'no-store'); return response; };

export const GET: APIRoute = async ({ cookies, params, locals, url }) => {
  const guard = await requireSiteAccess(cookies, params.siteId, locals);
  if (!guard.ok) return guard.response;
  const refused = await requireSiteOwner(guard.value);
  if (refused) return refused;
  const { site, owner_org_id } = guard.value;
  const outcome = await transferOutcome(() => readSiteTransferInventory({
    orgId: owner_org_id, site,
    query: { target_organization_id: url.searchParams.get('target_organization_id'), submissions: url.searchParams.get('submissions') ?? undefined, move_domain: url.searchParams.get('move_domain') ?? undefined },
    confirmPath: `/api/sites/${site.id}/transfer`, viewer: { userId: guard.value.session.userId },
  }));
  return noStore(json(outcome.body, outcome.status));
};

export const POST: APIRoute = async ({ request, cookies, params, locals }) => {
  const guard = await requireSiteAccess(cookies, params.siteId, locals);
  if (!guard.ok) return guard.response;
  const refused = await requireSiteOwner(guard.value);
  if (refused) return refused;
  const { session, site, owner_org_id } = guard.value;
  const body = await request.json().catch(() => null);
  const outcome = await transferOutcome(() => createSiteTransfer({
    orgId: owner_org_id, site, body, actor: transferActor({ userId: session.userId, role: 'owner', email: session.email ?? null }, 'portal'), inviteActor: { kind: 'org_member', userId: session.userId, email: session.email ?? null, role: 'owner' },
  }));
  return noStore(json(outcome.body, outcome.status));
};
