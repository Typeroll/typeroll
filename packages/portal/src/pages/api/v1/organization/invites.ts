// GET  /api/v1/organization/invites — the organization's invites, never their
//      links or tokens: id, state (active, used, expired, revoked), uses,
//      expiry, creator and the email address an invite is bound to.
// POST /api/v1/organization/invites — store an invite and return its signed
//      link. Body: { ttl_days?: number, max_uses?: number, email?: string, role?: string }
//        ttl_days  default 7, max 30
//        max_uses  default 1 (single use), 1–50
//        email     only a person signed in with this address can redeem it
//        role      admin, builder or editor (default); never owner
// Revoke with DELETE /api/v1/organization/invites/{inviteId}.
//
// Organization API keys only. Only organization owners and admins can create
// one, so an organization key acts with that authority; a site-scoped key is
// bound to one site and has no say over membership. Redeeming the link still
// requires the invited person to sign in at /join/organization; they join with the
// invite's role (editor by default, or builder or admin), never as an owner,
// so the key never grants more than it holds. Same options and stored records as POST /api/orgs/invite/generate.

import type { APIRoute } from 'astro';
import { apiError, apiResponse, requireAnyApiKey } from '../../../../lib/api-auth';
import { createInvite, InviteRequestError, listInvites, parseInviteOptions } from '../../../../lib/invite';
import { isFormsSigningConfigured } from '../../../../lib/forms-signing';
import { ORGANIZATION_WITHOUT_MEMBERS, apiKeyMayInvite } from '../../../../lib/members';

const ORG_KEY_REQUIRED_FOR_INVITES = 'An organization API key is required to manage organization invites. This key is bound to a single site.';

export const GET: APIRoute = async ({ request }) => {
  const guard = await requireAnyApiKey(request);
  if (!guard.ok) return guard.response;
  const ctx = guard.value;
  if (ctx.tokenSiteId !== null) return apiError(ORG_KEY_REQUIRED_FOR_INVITES, 403, ctx);
  const response = apiResponse(ctx, { invites: await listInvites(ctx.tokenOrgId) });
  response.headers.set('Cache-Control', 'no-store');
  return response;
};

export const POST: APIRoute = async ({ request }) => {
  const guard = await requireAnyApiKey(request);
  if (!guard.ok) return guard.response;
  const ctx = guard.value;
  if (ctx.tokenSiteId !== null) return apiError(ORG_KEY_REQUIRED_FOR_INVITES, 403, ctx);
  if (!isFormsSigningConfigured()) {
    return apiError('Invites are unavailable: FORMS_HMAC_SECRET is not configured on this server.', 503, ctx);
  }
  // A person's own connection is a member; only a key can outlive every member (lib/members.ts).
  if (!ctx.personalUserId && !await apiKeyMayInvite(ctx.tokenOrgId)) {
    return apiError('This Organization has no member, so an API key cannot invite anyone to it. The installation\'s operator adds an owner first.', 409, ctx, { code: ORGANIZATION_WITHOUT_MEMBERS });
  }
  // The body is optional; an empty or absent body uses the defaults.
  const text = await request.text();
  let body: unknown = {};
  if (text.trim()) {
    try { body = JSON.parse(text); } catch { return apiError('Invalid JSON body. Expected { ttl_days?, max_uses?, email?, role? }.', 400, ctx); }
  }
  let options: ReturnType<typeof parseInviteOptions>;
  try {
    options = parseInviteOptions(body);
  } catch (error) {
    if (error instanceof InviteRequestError) return apiError(error.message, 400, ctx);
    throw error;
  }
  const invite = await createInvite({
    orgId: ctx.tokenOrgId,
    ttlDays: options.ttlDays,
    maxUses: options.maxUses,
    email: options.email,
    role: options.role,
    createdBy: { id: `api_key:${ctx.keyPrefix}` },
  });
  const response = apiResponse(ctx, {
    id: invite.inviteId,
    invite_url: invite.inviteUrl,
    expires_at: invite.expiresAt,
    ttl_days: options.ttlDays,
    max_uses: invite.maxUses,
    email: invite.email,
    role: invite.role,
  }, 201, { ttl_days: options.ttlDays, max_uses: invite.maxUses, email_bound: invite.email !== null, role: invite.role });
  response.headers.set('Cache-Control', 'no-store');
  return response;
};
