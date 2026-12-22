import type { APIRoute } from 'astro';
import { json, requirePermission, requireSiteAccess } from '../../../../../../lib/access';
import { readAppFiles, rewriteAppFiles } from '../../../../../../lib/app-files/view';

/** The files an app has on the site. POST asks the app again. The same answers as in REST. */
const answer = (work: typeof readAppFiles, admin: boolean): APIRoute => async ({ cookies, params, locals }) => {
  const guard = await requireSiteAccess(cookies, params.siteId, locals);
  if (!guard.ok) return guard.response;
  if (admin) { const check = requirePermission(guard.value, 'admin'); if (!check.ok) return check.response; }
  const files = params.installationId ? await work(guard.value.owner_org_id, guard.value.site.id, params.installationId) : null;
  return files ? json({ live_files: files }) : json({ error: 'This app writes no files on the site' }, 404);
};

export const GET = answer(readAppFiles, false);
export const POST = answer(rewriteAppFiles, true);
