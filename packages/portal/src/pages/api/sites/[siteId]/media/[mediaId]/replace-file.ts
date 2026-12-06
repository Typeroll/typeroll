import type { APIRoute } from 'astro';
import { requireSiteAccess, json, requirePermission } from '../../../../../../lib/access';
import { connectionFailure } from '../../../../../../lib/publishing/http';
import { replaceMediaFile } from '../../../../../../lib/media/replace-file';

/**
 * Replace the file behind a library item and keep its identity: the client
 * uploads the new file through upload-url, PUT and finalize, then sends that
 * upload's id here. The item keeps its id, filename, library address and
 * descriptions; the upload's record is gone afterwards. Pages show the new
 * file in previews at once and on the live site from the next publication.
 * Responds with the updated Media record (plus `file_replacement`, what
 * happened to the previous file's private objects). See lib/media/replace-file.ts.
 */
export const POST: APIRoute = async ({ cookies, params, locals, request }) => {
  const guard = await requireSiteAccess(cookies, params.siteId, locals);
  if (!guard.ok) return guard.response;
  const writeCheck = requirePermission(guard.value, 'write');
  if (!writeCheck.ok) return writeCheck.response;
  const body = await request.json().catch(() => null) as { upload_media_id?: unknown } | null;
  if (!body || typeof body !== 'object' || Array.isArray(body)) return json({ error: 'Expected a JSON body with upload_media_id.', code: 'upload_media_id_required' }, 400);
  try {
    const { media, cleanup } = await replaceMediaFile(guard.value.owner_org_id, guard.value.site.id, params.mediaId!, body.upload_media_id);
    return json({ ...media, file_replacement: cleanup });
  } catch (error) { return connectionFailure(error); }
};
