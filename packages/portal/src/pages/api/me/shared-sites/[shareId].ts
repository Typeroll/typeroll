// POST /api/me/shared-sites/{shareId} — the active organization's answer to a
// share another organization offered it. Body: { action: 'accept' | 'decline' }.
//
// A share grants nothing until it is accepted. Declining ends it, also after
// it was accepted. Owners and administrators of the recipient organization
// only: accepting gives every member of the organization access to the site.
//
// The public-API equivalent is POST /api/v1/organization/shared-sites/{shareId}.

import type { APIRoute } from 'astro';
import { json, requireOrganizationOwnerOrAdmin } from '../../../../lib/access';
import { respondToShare, shareAnswer } from '../../../../lib/shares';

const REFUSAL = 'Only an owner or administrator of your organization can accept or decline a shared site.';

export const POST: APIRoute = async ({ request, cookies, params }) => {
  const guard = await requireOrganizationOwnerOrAdmin(cookies, REFUSAL);
  if (!guard.ok) return guard.response;
  const body = await request.json().catch(() => null) as { action?: unknown } | null;
  if (body?.action !== 'accept' && body?.action !== 'decline') return json({ error: 'action must be accept or decline' }, 400);
  // With an external access provider shares are not in use; respondToShare then
  // throws and the middleware answers 409 access_managed_externally.
  const result = await respondToShare({
    recipientOrgId: guard.value.orgId, shareId: params.shareId ?? '', actorId: guard.value.userId, action: body.action,
  });
  if (!result.ok) return json({ error: result.error, ...(result.code ? { code: result.code } : {}) }, result.status);
  return json({ share: shareAnswer(result.share), ...(result.same_site_id ? { same_site_id: result.same_site_id } : {}) });
};

