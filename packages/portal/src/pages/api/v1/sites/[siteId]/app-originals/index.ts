// GET  /api/v1/sites/{siteId}/app-originals
// POST /api/v1/sites/{siteId}/app-originals
//
// Originals an app keeps in the Organization's own storage
// (lib/app-originals/service.ts). GET lists the ones the caller reaches: an
// installation its own, a site administrator all of the site's (optionally
// `?installation_id=`); `?reference=` finds one by the caller's own name.
// POST starts one and opens its multipart upload; only an installation may.

import type { APIRoute } from 'astro';
import { originalsAnswer, originalsBody, originalsCall } from '../../../../../../lib/app-originals/api';
import { listAppOriginals, startAppOriginal } from '../../../../../../lib/app-originals/service';

const base = (siteId: string) => `/api/v1/sites/${encodeURIComponent(siteId)}/app-originals`;

export const GET: APIRoute = async ({ request, params }) => {
  const guard = await originalsCall(request, params.siteId, 'reach');
  if (!guard.ok) return guard.response;
  const query = new URL(request.url).searchParams;
  return originalsAnswer(guard.value, async () => ({
    data: await listAppOriginals(guard.value.caller, { installationId: query.get('installation_id'), reference: query.get('reference') }),
  }));
};

export const POST: APIRoute = async ({ request, params }) => {
  const guard = await originalsCall(request, params.siteId, 'store');
  if (!guard.ok) return guard.response;
  const { ctx, caller, installation } = guard.value;
  return originalsAnswer(guard.value, async () => {
    const body = await originalsBody(request);
    const started = await startAppOriginal({ ...caller, installationId: installation!.id, extensionId: installation!.extensionId, actor: ctx.keyPrefix }, body);
    const own = `${base(ctx.siteId)}/${started.original.id}`;
    return {
      data: {
        ...started, parts_url: `${own}/parts`, complete_url: `${own}/complete`,
        next_step: started.original.state === 'ready' ? 'This original is already complete.'
          : 'POST the part numbers you are about to send to parts_url, PUT each part to its upload_url with exactly its size, keep the ETag of each answer, then POST all of them to complete_url.',
      },
      status: started.existing ? 200 : 201,
      audit: { filename: started.original.filename, content_type: started.original.content_type, size: started.original.size_bytes, reference: started.original.reference },
    };
  });
};
