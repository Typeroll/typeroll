// Management API for the site's public-API keys. Cookie-authed via the
// session — this is what the in-app settings UI talks to. The keys it
// creates are then presented as bearer tokens to /api/v1/* by external
// clients. The public-API equivalent is /api/v1/sites/{siteId}/api-keys;
// both share the projection and validation in lib/api-keys.
//
// Reads: list keys (metadata only; the plaintext secret has been
// unrecoverable since creation). Site admins only: the metadata names who
// created each key and from which address it was last used, which a share
// recipient does not see.
// Writes: create a new key (returns the plaintext token exactly once). Only
// the owning organization mints keys: a key is stored under the owner and is
// not bound to a share, so a share recipient's key would outlive the share.
// Minting needs a sign-in from the last ten minutes, like a personal API
// token: the key outlives the session that creates it.

import type { APIRoute } from 'astro';
import { requireSiteAccess, json, requireOwnerPermission } from '../../../../../lib/access';
import { apiKeyShareSummary, apiKeySummary, createApiKey, createdApiKeyResponse, listApiKeys, parseApiKeyName } from '../../../../../lib/api-keys';
import { hasRecentSignIn, REAUTHENTICATION_REQUIRED } from '../../../../../lib/recent-sign-in';

export const GET: APIRoute = async ({ cookies, params, locals }) => {
  const guard = await requireSiteAccess(cookies, params.siteId, locals);
  if (!guard.ok) return guard.response;
  // Not requirePermission: listing stays possible on an archived site.
  if (guard.value.permission !== 'admin') return json({ error: 'Insufficient permission' }, 403);
  const { site, owner_org_id, is_owner } = guard.value;
  const keys = await listApiKeys(owner_org_id, site.id);
  const summary = is_owner ? apiKeySummary : apiKeyShareSummary;
  return json({ keys: keys.map((key) => summary(key)) });
};

export const POST: APIRoute = async ({ request, cookies, params, locals }) => {
  const guard = await requireSiteAccess(cookies, params.siteId, locals);
  if (!guard.ok) return guard.response;
  const adminCheck = requireOwnerPermission(guard.value, 'admin', 'Only the owning organization can create API keys for this site');
  if (!adminCheck.ok) return adminCheck.response;
  const { session, site, owner_org_id } = guard.value;
  if (!hasRecentSignIn(session)) {
    const response = json({ error: 'Sign in again to create an API key.', code: REAUTHENTICATION_REQUIRED }, 403);
    response.headers.set('Cache-Control', 'no-store');
    return response;
  }

  const parsed = parseApiKeyName(await request.json().catch(() => ({})));
  if ('error' in parsed) return json({ error: parsed.error }, 400);

  const result = await createApiKey({
    orgId: owner_org_id,
    siteId: site.id,
    name: parsed.name,
    createdBy: session.email ?? 'unknown',
    createdByOrgId: owner_org_id, // owner-only above, so the minting organization
  });

  // The token is shown to the user once and never returned again.
  return json(createdApiKeyResponse(result));
};
