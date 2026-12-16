// Astro handlers for the taxonomy routes, for the public API and the portal.
import type { APIRoute } from 'astro';
import { apiError, apiResponse, requireApiKey } from './api-auth';
import { json, requirePermission, requireSiteAccess } from './access';
import { runTaxonomyAction, taxonomyActionWrites, type TaxonomyAction } from './taxonomy-routes';

type Params = Record<string, string | undefined>;
const decode = (value: string | undefined) => { try { return decodeURIComponent(value ?? ''); } catch { return value ?? ''; } };

/** A /api/v1 handler: API key, `read` access for reads and `write` for changes. */
export function apiTaxonomyRoute(action: (params: Params, url: URL) => TaxonomyAction): APIRoute {
  return async ({ request, params }) => {
    const guard = await requireApiKey(request, params.siteId);
    if (!guard.ok) return guard.response;
    const ctx = guard.value;
    const resolved = action(Object.fromEntries(Object.entries(params).map(([key, value]) => [key, decode(value)])), new URL(request.url));
    if (taxonomyActionWrites(resolved) && ctx.permission === 'read') return apiError('Write access required', 403, ctx);
    const body = request.method === 'GET' || request.method === 'DELETE' ? null : await request.json().catch(() => null);
    const result = await runTaxonomyAction(ctx, resolved, body);
    return result.ok ? apiResponse(ctx, result.body, result.status, body ?? undefined) : apiError(result.error, result.status, ctx, { code: result.code, details: result.details });
  };
}

/** A portal handler: a signed-in member of the site, with write access for changes. */
export function portalTaxonomyRoute(action: (params: Params, url: URL) => TaxonomyAction): APIRoute {
  return async ({ request, params, cookies, locals }) => {
    const guard = await requireSiteAccess(cookies, params.siteId, locals);
    if (!guard.ok) return guard.response;
    const resolved = action(Object.fromEntries(Object.entries(params).map(([key, value]) => [key, decode(value)])), new URL(request.url));
    if (taxonomyActionWrites(resolved)) { const check = requirePermission(guard.value, 'write'); if (!check.ok) return check.response; }
    const { owner_org_id: orgId, site, versionId } = guard.value;
    const body = request.method === 'GET' || request.method === 'DELETE' ? null : await request.json().catch(() => null);
    const result = await runTaxonomyAction({ orgId, siteId: site.id, versionId }, resolved, body);
    return result.ok ? json(result.body, result.status) : json({ error: result.error, code: result.code, details: result.details }, result.status);
  };
}
