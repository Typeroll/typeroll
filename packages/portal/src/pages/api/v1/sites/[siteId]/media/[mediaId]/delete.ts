// POST /api/v1/sites/{siteId}/media/{mediaId}/delete
//
// Delete a media item, optionally pointing it elsewhere (lib/media/forwarding.ts):
//
//   { "forward": { "media_id": "…" } | { "url": "…" } | null,
//     "usages":  { "media_id": "…" } | { "url": "…" } | null }
//
// `usages` shows another file or address wherever the item was used (preview
// now, every publication); `forward` redirects its old public addresses (301)
// from the next publication. Either needs site administrator access, as the
// library-wide replace does; an Extension installation is refused. Without
// them this is DELETE /api/v1/sites/{siteId}/media/{mediaId}: write access,
// never an Extension. 207 when published copies are left for a retry.

import type { APIRoute } from 'astro';
import { apiError, apiResponse, requireApiKey } from '../../../../../../../lib/api-auth';
import { connectionFailure } from '../../../../../../../lib/publishing/http';
import { deleteMediaItem } from '../../../../../../../lib/media-deletion';
import { parseMediaDeleteOptions } from '../../../../../../../lib/media/forwarding';

export const POST: APIRoute = async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  const ctx = guard.value;
  if (ctx.extensionIdentity) {
    return apiError('Extension installation credentials cannot delete media: deleting removes the original and every published copy and cannot be undone. Ask a person with write access to the site, or use an API key.', 403, ctx, { code: 'extension_media_delete_refused' });
  }
  const text = await request.text().catch(() => '');
  let body: unknown = null;
  if (text.trim()) {
    try { body = JSON.parse(text); } catch { return apiError('Invalid JSON body.', 400, ctx, { code: 'invalid_json' }); }
  }
  let options;
  try { options = parseMediaDeleteOptions(body); } catch (error) { return connectionFailure(error); }
  if ((options.forward || options.usages) && ctx.permission !== 'admin') {
    return apiError('Site administrator access is required to forward a deleted file or show another file where it was used.', 403, ctx, { code: 'admin_required' });
  }
  if (ctx.permission === 'read') return apiError('Media changes require write permission.', 403, ctx);
  let outcome;
  try { outcome = await deleteMediaItem(ctx.orgId, ctx.siteId, params.mediaId!, { actor: ctx.personalUserId ?? ctx.keyPrefix ?? null, ...options }); }
  catch (error) { return connectionFailure(error); }
  if (!outcome) return apiError('Not found', 404, ctx, { code: 'media_not_found' });
  return apiResponse(ctx, { deleted: true, ...outcome.body }, outcome.status, body ?? undefined);
};
