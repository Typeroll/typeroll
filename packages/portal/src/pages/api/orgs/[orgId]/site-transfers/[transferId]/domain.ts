// GET  /api/orgs/{orgId}/site-transfers/{transferId}/domain — the domain move of a transfer (its page)
// POST /api/orgs/{orgId}/site-transfers/{transferId}/domain — { action, … }: one step of it
//
// The portal (session) door of lib/site-transfer/domain-move.ts, shared with
// /api/v1/organization/site-transfers/{transferId}/domain (MCP guide_site_transfer_domain). Owners and
// administrators of either Organization; who may take which step is decided there, for that Organization.

import type { APIRoute } from 'astro';
import { json } from '../../../../../../lib/access';
import { getSession } from '../../../../../../lib/auth';
import { requireMemberManager } from '../../../../../../lib/member-routes';
import { noStore } from '../../../../../../lib/site-member-routes';
import { runTransferDomainAction } from '../../../../../../lib/site-transfer/routes';

async function handle(context: Parameters<APIRoute>[0], body: unknown): Promise<Response> {
  const guard = await requireMemberManager(context.cookies, context.params.orgId);
  if (!guard.ok) return guard.response;
  const session = await getSession(context.cookies);
  const outcome = await runTransferDomainAction({ transferId: context.params.transferId ?? '', orgId: guard.value.orgId,
    person: { userId: guard.value.userId, role: guard.value.role, email: session?.email ?? null }, via: 'portal', body });
  return noStore(json(outcome.body, outcome.status));
}

export const GET: APIRoute = context => handle(context, { action: 'check', hosting_group_id: context.url.searchParams.get('hosting_group_id') ?? undefined, new_site_id: context.url.searchParams.get('new_site_id') ?? undefined, domain_mode: context.url.searchParams.get('domain_mode') ?? undefined });
export const POST: APIRoute = async context => handle(context, await context.request.json().catch(() => null) ?? {});
