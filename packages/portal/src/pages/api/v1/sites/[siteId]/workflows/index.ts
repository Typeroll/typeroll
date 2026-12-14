// GET  /api/v1/sites/{siteId}/workflows — available workflow types and the
//      site's most recent runs (?limit=, default 20, max 100).
// POST /api/v1/sites/{siteId}/workflows — start a workflow.
//      Body: { type, config? }. Returns { workflow_id } with 202; the run
//      continues in the background — poll GET .../workflows/{workflowId}.
//
// Same rules as the portal (/api/sites/{siteId}/workflows/start): starting
// needs write on the site, and rebuild_deploy, which publishes, also needs the
// publish capability like every other deploy route (lib/site-authority.ts). Types: migration, site_planning, seo_audit,
// content_improvement, link_check, performance_audit, content_generation,
// schema_markup, url_parity, rebuild_deploy.

import type { APIRoute } from 'astro';
import { apiError, apiResponse, requireApiKey } from '../../../../../../lib/api-auth';
import { connectionFailure } from '../../../../../../lib/publishing/http';
import { ConnectionError } from '../../../../../../lib/publishing/connections';
import { apiSiteAuthority, canPublishSite } from '../../../../../../lib/site-authority';
import {
  listSiteWorkflows, listWorkflowTypes, resolveWorkflowType,
  startSiteWorkflow, workflowStartRefusal, workflowSummary, WorkflowRequestError,
} from '../../../../../../lib/workflows/service';

export const GET: APIRoute = async ({ request, params, url }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  const ctx = guard.value;
  const limit = Number(url.searchParams.get('limit') ?? 20);
  const runs = await listSiteWorkflows(ctx.orgId, ctx.siteId, Number.isFinite(limit) ? limit : 20);
  return apiResponse(ctx, { types: listWorkflowTypes(), workflows: runs.map(workflowSummary) });
};

export const POST: APIRoute = async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  const ctx = guard.value;

  let body: { type?: unknown; config?: unknown };
  try { body = (await request.json()) as typeof body; } catch { return apiError('Invalid JSON body. Expected { type, config? }.', 400, ctx); }
  if (!body || typeof body !== 'object') return apiError('Invalid JSON body. Expected { type, config? }.', 400, ctx);
  try {
    const type = resolveWorkflowType(body.type);
    const refusal = workflowStartRefusal(type, ctx.permission, canPublishSite(apiSiteAuthority(ctx)));
    if (refusal) return apiError(refusal, 403, ctx);
    const { workflowId } = await startSiteWorkflow({
      orgId: ctx.orgId,
      siteId: ctx.siteId,
      type,
      config: body.config,
      versionId: ctx.versionId,
      createdBy: `api-key:${ctx.keyPrefix}`,
    });
    return apiResponse(ctx, { ok: true, workflow_id: workflowId, type, status: 'running' }, 202, { type });
  } catch (error) {
    if (error instanceof WorkflowRequestError) return apiError(error.message, error.status, ctx, { code: error.code, details: error.details });
    if (error instanceof ConnectionError) return connectionFailure(error);
    throw error;
  }
};
