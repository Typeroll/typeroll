import type { APIRoute } from 'astro';
import { requireSiteAccess, requireOwnerPermission } from '../../../../../lib/access';
import { HOSTING_TRAFFIC_ACTIONS, HOSTING_TRAFFIC_REFUSAL, canPublishSite, publishRequiredRefusal } from '../../../../../lib/site-authority';
import { privateJson, connectionBody, connectionFailure } from '../../../../../lib/publishing/http';
import { hostingMigrationAction } from '../../../../../lib/publishing/hosting-migration';

/** The portal's guided hosting migration card: one status read and one action per request. */
async function handle(context: Parameters<APIRoute>[0], write: boolean) {
  const guard = await requireSiteAccess(context.cookies, context.params.siteId, context.locals);
  if (!guard.ok) return guard.response;
  const admin = requireOwnerPermission(guard.value, 'admin', 'Only the owning organization can move the site to another Hosting Group.');
  if (!admin.ok) return admin.response;
  try {
    const query = new URL(context.request.url).searchParams;
    const input = write ? await connectionBody(context.request) as Record<string, unknown>
      : { action: 'check', hosting_group_id: query.get('hosting_group_id') ?? undefined, mode: query.get('mode') ?? undefined };
    // Approving or rolling back switches which account serves the live site: `publish` on top of owner admin.
    if (HOSTING_TRAFFIC_ACTIONS.has(String(input.action)) && !canPublishSite(guard.value)) return privateJson(publishRequiredRefusal(HOSTING_TRAFFIC_REFUSAL), 403);
    return privateJson(await hostingMigrationAction(guard.value.owner_org_id, guard.value.site.id, input));
  }
  catch (error) { return connectionFailure(error); }
}
export const GET: APIRoute = context => handle(context, false);
export const POST: APIRoute = context => handle(context, true);
