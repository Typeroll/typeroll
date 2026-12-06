// POST /api/v1/sites/{siteId}/media/{mediaId}/forward
// Point an already deleted file elsewhere, or change or clear that: the body
// of POST …/media/{id}/delete (`forward`, `usages`; both null clears them).
// 404 when {mediaId} is not a deleted file of this site. Site administrator
// access; an Extension installation is refused.
import type { APIRoute } from 'astro';
import { apiError, apiResponse, requireApiKey } from '../../../../../../../lib/api-auth';
import { connectionFailure } from '../../../../../../../lib/publishing/http';
import { parseMediaDeleteOptions } from '../../../../../../../lib/media/forwarding';
import { updateDeletedMediaPointers } from '../../../../../../../lib/media/deleted-media';

export const POST: APIRoute = async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  const ctx = guard.value;
  if (ctx.permission !== 'admin' || ctx.extensionIdentity) return apiError('Site administrator access is required to point a deleted file elsewhere.', 403, ctx, { code: 'admin_required' });
  const body = await request.json().catch(() => undefined);
  if (body === undefined) return apiError('Expected a JSON object with forward and usages.', 400, ctx, { code: 'invalid_json' });
  try {
    return apiResponse(ctx, await updateDeletedMediaPointers(ctx.orgId, ctx.siteId, params.mediaId!, parseMediaDeleteOptions(body)), 200, body);
  } catch (error) { return connectionFailure(error); }
};
