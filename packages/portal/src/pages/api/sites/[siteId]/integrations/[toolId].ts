// Cookie-auth, admin-only: save (PUT) or clear (DELETE) one tool's values.

import type { APIRoute } from 'astro';
import { json, requirePermission, requireSiteAccess } from '../../../../../lib/access';
import { AppManagementError } from '../../../../../lib/apps/manage';
import { clearSiteIntegration, saveSiteIntegration, siteIntegrations } from '../../../../../lib/connectors/site';
import { logError } from '../../../../../lib/runtime/error-log';

const handle = (clear: boolean): APIRoute => async ({ request, cookies, params, locals }) => {
  const guard = await requireSiteAccess(cookies, params.siteId, locals);
  if (!guard.ok) return guard.response;
  const admin = requirePermission(guard.value, 'admin');
  if (!admin.ok) return admin.response;
  const { site, owner_org_id } = guard.value;
  const toolId = String(params.toolId ?? '');
  try {
    if (clear) await clearSiteIntegration(owner_org_id, site.id, toolId);
    else {
      const body = await request.json().catch(() => null) as { values?: unknown } | null;
      if (!body?.values || typeof body.values !== 'object' || Array.isArray(body.values)) return json({ error: 'values must be an object' }, 400);
      await saveSiteIntegration(owner_org_id, site.id, toolId, body.values as Record<string, unknown>);
    }
    const { integrations } = await siteIntegrations(owner_org_id, site.id);
    return json({ integration: integrations.find((entry) => entry.id === toolId) });
  } catch (error) {
    if (error instanceof AppManagementError) return json({ error: error.message }, error.status);
    logError('request_error', error);
    return json({ error: 'The integration could not be saved' }, 500);
  }
};

export const PUT = handle(false);
export const DELETE = handle(true);
