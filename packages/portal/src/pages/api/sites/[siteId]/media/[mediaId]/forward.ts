import type { APIRoute } from 'astro';
import { requireSiteAccess, json, requirePermission } from '../../../../../../lib/access';
import { connectionFailure } from '../../../../../../lib/publishing/http';
import { parseMediaDeleteOptions } from '../../../../../../lib/media/forwarding';
import { updateDeletedMediaPointers } from '../../../../../../lib/media/deleted-media';

/**
 * Point an already deleted file elsewhere, or change or clear that: the body
 * of POST …/media/{id}/delete (`forward`, `usages`; both null clears them),
 * applied to the file's tombstone. 404 when {id} is not a deleted file of
 * this site. Site administrator access. Nothing is published here.
 */
export const POST: APIRoute = async ({ cookies, params, locals, request }) => {
  const guard = await requireSiteAccess(cookies, params.siteId, locals);
  if (!guard.ok) return guard.response;
  if (!requirePermission(guard.value, 'admin').ok) return json({ error: 'Only a site administrator can forward a deleted file or show another file where it was used.', code: 'admin_required' }, 403);
  const text = await request.text().catch(() => '');
  let body: unknown;
  try { body = JSON.parse(text); } catch { return json({ error: 'Expected a JSON object with forward and usages.', code: 'invalid_json' }, 400); }
  try {
    const options = parseMediaDeleteOptions(body);
    return json(await updateDeletedMediaPointers(guard.value.owner_org_id, guard.value.site.id, params.mediaId!, options));
  } catch (error) { return connectionFailure(error); }
};
