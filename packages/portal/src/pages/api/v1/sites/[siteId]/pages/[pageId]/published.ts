import type { APIRoute } from 'astro';
import { apiError, apiResponse, requireApiKey } from '../../../../../../../lib/api-auth';
import { publishedBodyOptions, readPublishedPage } from '../../../../../../../lib/publishing/published-page';
import { logError } from '../../../../../../../lib/runtime/error-log';

export const GET: APIRoute = async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  if (!params.pageId) return apiError('Missing pageId');
  const options = publishedBodyOptions(new URL(request.url).searchParams);
  if ('error' in options) return apiError(options.error, 400, guard.value);
  const { orgId, siteId, versionId } = guard.value;
  try {
    const result = await readPublishedPage(orgId, siteId, versionId, params.pageId, options);
    return result ? apiResponse(guard.value, result) : apiError('This page has no readable verified publication', 404);
  } catch (error) { logError('request_error', error); return apiError('Published content could not be read; draft content was not substituted', 503); }
};
