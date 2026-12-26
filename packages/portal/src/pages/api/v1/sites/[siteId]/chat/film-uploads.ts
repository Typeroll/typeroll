// POST /api/v1/sites/{siteId}/chat/film-uploads: open an upload for a film to attach
// to a conversation, on a site with the Advanced Design app. Site administrators.
import type { APIRoute } from 'astro';
import { apiResponse } from '../../../../../../lib/api-auth';
import { apiCaller } from '../../../../../../lib/chat/callers';
import { startFilmUpload } from '../../../../../../lib/chat/conversations';

export const POST: APIRoute = async ({ request, params }) => {
  const who = await apiCaller(request, params.siteId);
  if (!who.ok) return who.response;
  const result = await startFilmUpload(who.caller, await request.json().catch(() => null));
  return apiResponse(who.context, result.body, result.status);
};
