import type { APIRoute } from 'astro';
import { requireSiteAccess, json, requirePermission } from '../../../../../../lib/access';
import { connectionFailure } from '../../../../../../lib/publishing/http';
import { deleteMediaItem } from '../../../../../../lib/media-deletion';
import { parseMediaDeleteOptions } from '../../../../../../lib/media/forwarding';

/**
 * Delete a library file, optionally pointing it elsewhere (lib/media/forwarding.ts):
 *
 *   { "forward": { "media_id": "…" } | { "url": "…" } | null,
 *     "usages":  { "media_id": "…" } | { "url": "…" } | null }
 *
 * `usages` shows another file or address wherever the file was used, from
 * now on; `forward` redirects its old public addresses from the next
 * publication. Both are library-wide, so they need site administrator access,
 * as showing another file in place of one does (POST …/replace). Without them
 * this is DELETE …/media/{id}, with write access. Nothing is published here.
 *
 * 200 `{ deleted: true, warnings, forward?, usages?, … }`, or 207 when
 * published copies could not all be removed (retryable, as with DELETE).
 */
export const POST: APIRoute = async ({ cookies, params, locals, request }) => {
  const guard = await requireSiteAccess(cookies, params.siteId, locals);
  if (!guard.ok) return guard.response;
  const text = await request.text().catch(() => '');
  let body: unknown = null;
  if (text.trim()) {
    try { body = JSON.parse(text); } catch { return json({ error: 'Invalid JSON body.', code: 'invalid_json' }, 400); }
  }
  let options;
  try { options = parseMediaDeleteOptions(body); } catch (error) { return connectionFailure(error); }
  if (options.forward || options.usages) {
    if (!requirePermission(guard.value, 'admin').ok) return json({ error: 'Only a site administrator can forward a deleted file or show another file where it was used.', code: 'admin_required' }, 403);
  } else {
    const writeCheck = requirePermission(guard.value, 'write');
    if (!writeCheck.ok) return writeCheck.response;
  }
  const { site, owner_org_id, session } = guard.value;
  let outcome;
  try { outcome = await deleteMediaItem(owner_org_id, site.id, params.mediaId!, { actor: session.userId ?? null, ...options }); }
  catch (error) { return connectionFailure(error); }
  if (!outcome) return json({ error: 'Media not found on this site.', code: 'media_not_found' }, 404);
  return json({ deleted: true, ...outcome.body }, outcome.status);
};
