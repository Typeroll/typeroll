// POST /api/v1/organization/shared-sites/{share_id} — the Organization's
// answer to a share another Organization offered it.
// Body: { action: 'accept' | 'decline' }.
//
// A share grants nothing until it is accepted. Declining ends it, also after
// it was accepted. An organization API key, or a personal connection of an
// owner or administrator in the Organization named by Typeroll-Organization.
// A key bound to one Site is refused. Same as POST /api/me/shared-sites/{id}.

import type { APIRoute } from 'astro';
import { apiError, apiResponse, requireAnyApiKey } from '../../../../../lib/api-auth';
import { respondToShare, shareAnswer } from '../../../../../lib/shares';
import { ORG_KEY_REQUIRED } from '../shared-sites';

export const POST: APIRoute = async ({ request, params }) => {
  const guard = await requireAnyApiKey(request);
  if (!guard.ok) return guard.response;
  const ctx = guard.value;
  if (ctx.tokenSiteId !== null) return apiError(ORG_KEY_REQUIRED, 403, ctx);
  const body = await request.json().catch(() => null) as { action?: unknown } | null;
  if (body?.action !== 'accept' && body?.action !== 'decline') return apiError('action must be accept or decline', 400, ctx);
  const result = await respondToShare({
    recipientOrgId: ctx.tokenOrgId, shareId: params.shareId ?? '',
    actorId: ctx.personalUserId ?? `api-key:${ctx.keyPrefix}`, action: body.action,
  });
  if (!result.ok) return apiError(result.error, result.status, ctx, result.code ? { code: result.code } : undefined);
  return apiResponse(ctx, { share: shareAnswer(result.share), ...(result.same_site_id ? { same_site_id: result.same_site_id } : {}) }, 200, body);
};
