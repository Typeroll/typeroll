import type { APIRoute } from 'astro';
import { requireApiKey, apiResponse, apiError, isApiSiteOwner } from '../../../../../../lib/api-auth';
import { HOSTING_TRAFFIC_ACTIONS, HOSTING_TRAFFIC_REFUSAL, apiPublishRequired } from '../../../../../../lib/site-authority';
import { connectionFailure, publishingJsonBody } from '../../../../../../lib/publishing/http';
import { hostingMigrationAction } from '../../../../../../lib/publishing/hosting-migration';

/** Hosting migration between Hosting Groups: GET reads the status, POST runs one action (`check`, `start`, …). */
async function handle(request: Request, siteId: string | undefined, write: boolean) {
  const guard = await requireApiKey(request, siteId); if (!guard.ok) return guard.response;
  const ctx = guard.value;
  if (ctx.permission !== 'admin') return apiError('Hosting migration requires admin permission on the site.', 403);
  // The Hosting Groups and their accounts belong to the owner organization; a share may not move the site between them.
  if (!await isApiSiteOwner(ctx)) return apiError('Only the owning organization can move the site to another Hosting Group.', 403, ctx);
  try {
    const input = write ? await publishingJsonBody(request) : Object.fromEntries(new URL(request.url).searchParams);
    // Approving or rolling back switches which account serves the live site: `publish` on top of owner admin.
    const refused = write && HOSTING_TRAFFIC_ACTIONS.has(String(input.action)) ? apiPublishRequired(ctx, HOSTING_TRAFFIC_REFUSAL) : null;
    if (refused) return refused;
    return apiResponse(ctx, await hostingMigrationAction(ctx.orgId, ctx.siteId, write ? input : { action: 'check', hosting_group_id: input.hosting_group_id, mode: input.mode }));
  }
  catch (error) { return connectionFailure(error); }
}
export const GET: APIRoute = ({ request, params }) => handle(request, params.siteId, false);
export const POST: APIRoute = ({ request, params }) => handle(request, params.siteId, true);
