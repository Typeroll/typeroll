import type { APIRoute } from 'astro';
import { requireApiKey, apiResponse, apiError } from '../../../../../../../lib/api-auth';
import { connectionFailure } from '../../../../../../../lib/publishing/http';
import { publishMediaFile } from '../../../../../../../lib/media/file-publication';

export const POST: APIRoute = async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  // Publishing a file changes the live media host, like a deploy: a site administrator only, never an app installation.
  if (guard.value.extensionIdentity) return apiError('App installations cannot publish media files.', 403, guard.value);
  if (guard.value.permission !== 'admin') return apiError('Publishing a PDF requires admin permission on the site.', 403, guard.value);
  if (!params.mediaId) return apiError('Missing mediaId');
  try { return apiResponse(guard.value, await publishMediaFile(guard.value.orgId, guard.value.siteId, params.mediaId)); }
  catch (error) { return connectionFailure(error); }
};
