// GET  /api/v1/sites/{siteId}/api-keys — list the site's API keys (metadata only).
// POST /api/v1/sites/{siteId}/api-keys — refused: keys are created in the portal.
//
// Admin on the site may list, as in the settings UI: the metadata names who
// created each key and where it was last used. A caller that reaches the site
// through a share gets the list without creator and last client IP. Revoke
// with DELETE /api/v1/sites/{siteId}/api-keys/{prefix}.

import type { APIRoute } from 'astro';
import { apiError, apiResponse, isApiSiteOwner, requireApiKey } from '../../../../../../lib/api-auth';
import { CREATE_KEY_IN_PORTAL, apiKeyShareSummary, apiKeySummary, createKeyUrl, listApiKeys } from '../../../../../../lib/api-keys';
import { portalOrigin } from '../../../../../../lib/packages/clipboard';

export const GET: APIRoute = async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  const ctx = guard.value;
  if (ctx.permission !== 'admin' || ctx.extensionIdentity) return apiError('Managing API keys requires admin permission on the site.', 403, ctx);
  const keys = await listApiKeys(ctx.orgId, ctx.siteId);
  // Only the owning organization creates keys for the site.
  const owner = await isApiSiteOwner(ctx), summary = owner ? apiKeySummary : apiKeyShareSummary;
  return apiResponse(ctx, { keys: keys.map((key) => summary(key)), ...(owner ? { create_url: createKeyUrl(portalOrigin(request), { orgId: ctx.orgId, siteId: ctx.siteId }) } : {}) });
};

// New secrets are shown only in the portal, so they never land in an agent's
// conversation or a tool log. Listing and revoking stay available here.
export const POST: APIRoute = async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  const ctx = guard.value;
  return apiError(CREATE_KEY_IN_PORTAL, 403, ctx, { code: 'create_key_in_portal', details: { create_url: createKeyUrl(portalOrigin(request), { orgId: ctx.orgId, siteId: ctx.siteId }) } });
};
