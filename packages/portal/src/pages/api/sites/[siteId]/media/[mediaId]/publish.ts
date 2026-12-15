import type { APIRoute } from 'astro';
import { requireSiteAccess, requirePermission, json } from '../../../../../../lib/access';
import { connectionFailure } from '../../../../../../lib/publishing/http';
import { publishMediaFile } from '../../../../../../lib/media/file-publication';
import { canPublishSite, publishRequiredRefusal } from '../../../../../../lib/site-authority';

export const POST: APIRoute = async ({ request, cookies, params, locals }) => {
  const guard = await requireSiteAccess(cookies, params.siteId, locals);
  if (!guard.ok) return guard.response;
  // Publishing a file changes the live media host, like a deploy: a site administrator only.
  if (guard.value.permission !== 'admin') return json({ error: 'Publishing a PDF or document requires admin permission on the site.' }, 403);
  const permission = requirePermission(guard.value, 'admin');
  if (!permission.ok) return permission.response;
  if (!canPublishSite(guard.value)) return json(publishRequiredRefusal('Publishing a PDF or document changes the live media host, which needs the publish capability on the site.'), 403);
  if (request.headers.get('origin') !== new URL(process.env.PORTAL_PUBLIC_URL || request.url).origin) return json({ error: 'A same-origin request is required.' }, 403);
  if (!params.mediaId) return json({ error: 'Missing mediaId' }, 400);
  try { return json(await publishMediaFile(guard.value.owner_org_id, guard.value.site.id, params.mediaId)); }
  catch (error) { return connectionFailure(error); }
};
