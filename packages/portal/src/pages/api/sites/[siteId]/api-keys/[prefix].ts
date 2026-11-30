// Revoke an API key (mark, never delete — preserves audit history). A share
// recipient cannot revoke keys the owning organization minted.

import type { APIRoute } from 'astro';
import { requireSiteAccess, json, requirePermission } from '../../../../../lib/access';
import { apiKeyCreatedOutsideOwner, revokeApiKey } from '../../../../../lib/api-keys';

export const DELETE: APIRoute = async ({ cookies, params, locals }) => {
  const guard = await requireSiteAccess(cookies, params.siteId, locals);
  if (!guard.ok) return guard.response;
  const adminCheck = requirePermission(guard.value, 'admin');
  if (!adminCheck.ok) return adminCheck.response;
  const { site, owner_org_id, is_owner } = guard.value;
  const prefix = params.prefix;
  if (!prefix) return json({ error: 'Missing prefix' }, 400);
  if (!is_owner && !await apiKeyCreatedOutsideOwner(owner_org_id, site.id, prefix)) {
    return json({ error: 'Only the owning organization can revoke API keys it created.' }, 403);
  }
  await revokeApiKey(owner_org_id, site.id, prefix);
  return json({ ok: true });
};
