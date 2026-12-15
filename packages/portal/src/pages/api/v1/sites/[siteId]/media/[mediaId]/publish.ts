import type { APIRoute } from 'astro';
import { requireApiKey, apiResponse, apiError, withApiIdentity } from '../../../../../../../lib/api-auth';
import { json } from '../../../../../../../lib/access';
import { connectionFailure } from '../../../../../../../lib/publishing/http';
import { publishMediaFile } from '../../../../../../../lib/media/file-publication';
import { apiSiteAuthority, canPublishSite, publishRequiredRefusal } from '../../../../../../../lib/site-authority';

export const POST: APIRoute = async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  // Publishing a file changes the live media host, like a deploy: a site administrator only, never an app installation.
  if (guard.value.extensionIdentity) return apiError('App installations cannot publish media files.', 403, guard.value);
  if (guard.value.permission !== 'admin') return apiError('Publishing a PDF or document requires admin permission on the site.', 403, guard.value);
  if (!canPublishSite(apiSiteAuthority(guard.value))) {
    return withApiIdentity(guard.value, json(publishRequiredRefusal('Publishing a PDF or document changes the live media host, which needs the publish capability on the site.'), 403));
  }
  if (!params.mediaId) return apiError('Missing mediaId');
  try { return apiResponse(guard.value, await publishMediaFile(guard.value.orgId, guard.value.siteId, params.mediaId)); }
  catch (error) { return connectionFailure(error); }
};
