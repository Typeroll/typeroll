// POST /api/v1/sites/{siteId}/media/upload-links
//
// Make a single-use upload link on the portal (lib/media/upload-links.ts) at
// the moment a file is about to come: the person opens it and drops the file,
// or an agent that cannot reach the storage host PUTs the file to it.

import type { APIRoute } from 'astro';
import { apiError, apiResponse, requireApiKey } from '../../../../../../lib/api-auth';
import { createUploadLink } from '../../../../../../lib/media/upload-links';
import { connectionFailure } from '../../../../../../lib/publishing/http';

export const POST: APIRoute = async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  const ctx = guard.value;
  if (ctx.permission === 'read') return apiError('Uploading media requires write permission.', 403);
  const body = (await request.json().catch(() => ({}))) as { filename?: unknown; alt_text?: unknown; minutes?: unknown } | null;
  try {
    const link = await createUploadLink({
      orgId: ctx.orgId, siteId: ctx.siteId, actor: `api-key:${ctx.keyPrefix}`,
      filename: typeof body?.filename === 'string' ? body.filename : undefined,
      altText: typeof body?.alt_text === 'string' ? body.alt_text : undefined,
      minutes: body?.minutes === undefined ? undefined : Number(body.minutes),
    });
    return apiResponse(ctx, {
      ...link,
      next_step: 'Give upload_url to the person to open and drop the file there, or PUT the file to upload_url yourself (Content-Type: the file type; X-Content-SHA256: its sha256 in hex). Then read the link with GET upload-links/{link_id} for media_id.',
    });
  } catch (error) { return connectionFailure(error); }
};
