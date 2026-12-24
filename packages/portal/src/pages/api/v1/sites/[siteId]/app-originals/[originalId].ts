// GET    /api/v1/sites/{siteId}/app-originals/{originalId}
// DELETE /api/v1/sites/{siteId}/app-originals/{originalId}
//
// One original (lib/app-originals/service.ts). DELETE removes the file from
// the Organization's storage, or aborts its upload, and then its record.
// Another installation's original answers 404, as one that does not exist.

import type { APIRoute } from 'astro';
import { originalsAnswer, originalsCall } from '../../../../../../lib/app-originals/api';
import { deleteAppOriginal, readAppOriginal } from '../../../../../../lib/app-originals/service';

export const GET: APIRoute = async ({ request, params }) => {
  const guard = await originalsCall(request, params.siteId, 'reach');
  if (!guard.ok) return guard.response;
  return originalsAnswer(guard.value, async () => ({ data: { original: await readAppOriginal(guard.value.caller, params.originalId ?? '') } }));
};

export const DELETE: APIRoute = async ({ request, params }) => {
  const guard = await originalsCall(request, params.siteId, 'reach');
  if (!guard.ok) return guard.response;
  return originalsAnswer(guard.value, async () => {
    const original = await deleteAppOriginal(guard.value.caller, params.originalId ?? '');
    return { data: { deleted: true, original }, audit: { original_id: original.id, installation_id: original.installation_id } };
  });
};
