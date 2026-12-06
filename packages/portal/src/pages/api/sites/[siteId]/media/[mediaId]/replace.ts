import type { APIRoute } from 'astro';
import { requireSiteAccess, json, requirePermission } from '../../../../../../lib/access';
import { connectionFailure } from '../../../../../../lib/publishing/http';
import { replaceMedia } from '../../../../../../lib/media/replacement';

/**
 * Shows another library file wherever this one is used, from the next
 * publication: the media picker's "show another file in its place" when a
 * used file is removed. The record stays as the forwarding entry and leaves
 * the picker. Library-wide, so it needs site administrator access, as
 * POST /api/v1/sites/{site}/media/{id}/replace does.
 */
export const POST: APIRoute = async ({ cookies, params, locals, request }) => {
  const guard = await requireSiteAccess(cookies, params.siteId, locals);
  if (!guard.ok) return guard.response;
  const admin = requirePermission(guard.value, 'admin');
  if (!admin.ok) return json({ error: 'Only a site administrator can show another file in place of this one.', code: 'admin_required' }, 403);
  const body = await request.json().catch(() => null) as { replacement_media_id?: unknown } | null;
  if (!body || typeof body.replacement_media_id !== 'string') return json({ error: 'Expected replacement_media_id' }, 400);
  if (body.replacement_media_id === params.mediaId) return json({ error: 'Choose another file.', code: 'media_replacement_cycle' }, 400);
  try {
    return json(await replaceMedia(guard.value.owner_org_id, guard.value.site.id, params.mediaId!, body.replacement_media_id, false));
  } catch (error) { return connectionFailure(error); }
};
