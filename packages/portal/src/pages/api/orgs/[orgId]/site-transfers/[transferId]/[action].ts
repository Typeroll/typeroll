// POST /api/orgs/{orgId}/site-transfers/{transferId}/{accept|decline|cancel|continue}
//
// accept   — the receiving Organization: { confirm_digest, new_site_id?, hosting_group_id? }
// decline  — the receiving Organization: { reason? }
// cancel   — either Organization, before execution: { reason? }
// continue — either Organization: the next bounded slice of an executing transfer;
//            on a completed one, the upkeep that removes what is left in the source
// confirm_domain_moved — the sending Organization: { confirm: true, domain, reason? }
//
// Owners and administrators only; the role is read again by lib/site-transfer.

import type { APIRoute } from 'astro';
import { json } from '../../../../../../lib/access';
import { getSession } from '../../../../../../lib/auth';
import { requireMemberManager } from '../../../../../../lib/member-routes';
import { noStore } from '../../../../../../lib/site-member-routes';
import { runTransferAction } from '../../../../../../lib/site-transfer/routes';

export const POST: APIRoute = async ({ cookies, params, request }) => {
  const guard = await requireMemberManager(cookies, params.orgId);
  if (!guard.ok) return guard.response;
  const body = await request.json().catch(() => ({}));
  const session = await getSession(cookies);
  const outcome = await runTransferAction({
    action: params.action, transferId: params.transferId ?? '', orgId: guard.value.orgId,
    person: { userId: guard.value.userId, role: guard.value.role, email: session?.email ?? null }, via: 'portal', body,
  });
  return noStore(json(outcome.body, outcome.status));
};
