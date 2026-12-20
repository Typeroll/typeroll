// PUT /api/v1/sites/{siteId}/integrations/{toolId} { values } saves a tool's
// values (null clears one); DELETE disconnects the tool.

import type { APIRoute } from 'astro';
import { apiError, apiResponse, requireApiKey } from '../../../../../../lib/api-auth';
import { AppManagementError } from '../../../../../../lib/apps/manage';
import { clearSiteIntegration, saveSiteIntegration, siteIntegrations } from '../../../../../../lib/connectors/site';
import { logError } from '../../../../../../lib/runtime/error-log';

const handle = (clear: boolean): APIRoute => async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  const ctx = guard.value;
  if (ctx.permission !== 'admin') return apiError('Insufficient permission (admin required)', 403, ctx);
  const toolId = String(params.toolId ?? '');
  try {
    let keys: string[] = [];
    if (clear) await clearSiteIntegration(ctx.orgId, ctx.siteId, toolId);
    else {
      const body = await request.json().catch(() => null) as { values?: unknown } | null;
      if (!body?.values || typeof body.values !== 'object' || Array.isArray(body.values)) return apiError('values must be an object', 400, ctx);
      keys = Object.keys(body.values);
      await saveSiteIntegration(ctx.orgId, ctx.siteId, toolId, body.values as Record<string, unknown>);
    }
    const { integrations } = await siteIntegrations(ctx.orgId, ctx.siteId);
    return apiResponse(ctx, { integration: integrations.find((entry) => entry.id === toolId), affects_build: true }, 200, { tool: toolId, keys });
  } catch (error) {
    if (error instanceof AppManagementError) return apiError(error.message, error.status, ctx);
    logError('request_error', error);
    return apiError('The integration could not be saved', 500, ctx);
  }
};

export const PUT = handle(false);
export const DELETE = handle(true);
