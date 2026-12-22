import type { APIRoute } from 'astro';
import { json, requirePermission, requireSiteAccess } from '../access';
import { apiError, apiResponse, requireApiKey } from '../api-auth';
import { contentSourceRequest, type SourceAction } from './requests';

const writes = (action: SourceAction) => action !== 'list' && action !== 'read';

/** /api/sites/{siteId}/content-sources…: a person in the portal. */
export const sessionSourceRoute = (action: SourceAction): APIRoute => async ({ request, cookies, params, locals }) => {
  const guard = await requireSiteAccess(cookies, params.siteId, locals);
  if (!guard.ok) return guard.response;
  if (writes(action)) { const check = requirePermission(guard.value, 'write'); if (!check.ok) return check.response; }
  const { owner_org_id: orgId, site, versionId, design, content_types, permission, session } = guard.value;
  const answer = await contentSourceRequest({ orgId, siteId: site.id, versionId, canDesign: design, contentTypes: content_types, permission, actor: 'portal', actorId: session.email ?? 'portal' }, action, params.installationId, request);
  return json(answer.body, answer.status);
};

/** /api/v1/sites/{siteId}/content-sources…: an API key or MCP, with the same rules. Apps have no use for each other's sources. */
export const apiSourceRoute = (action: SourceAction): APIRoute => async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  const ctx = guard.value;
  if (ctx.extensionIdentity) return apiError('Site API key required', 403, ctx);
  if (writes(action) && ctx.permission === 'read') return apiError('Write permission required', 403, ctx);
  const { orgId, siteId, versionId, permission, design, contentTypes, keyPrefix } = ctx;
  const answer = await contentSourceRequest({ orgId, siteId, versionId, canDesign: permission === 'admin' || design === true, contentTypes, permission, keyPrefix, actor: 'api', actorId: `api-key:${keyPrefix}` }, action, params.installationId, request);
  if (answer.status >= 400) { const { error, ...details } = answer.body; return apiError(String(error), answer.status, ctx, details); }
  return apiResponse(ctx, answer.body);
};
