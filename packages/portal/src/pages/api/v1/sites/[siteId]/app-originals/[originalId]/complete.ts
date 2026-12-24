// POST /api/v1/sites/{siteId}/app-originals/{originalId}/complete
//
// Join the uploaded parts: { "parts": [{ "part_number": 1, "etag": "…" }] },
// every part once. The stored size must be the declared one. Safe to repeat:
// a complete original answers with itself.

import type { APIRoute } from 'astro';
import { originalsAnswer, originalsBody, originalsCall } from '../../../../../../../lib/app-originals/api';
import { completeAppOriginal } from '../../../../../../../lib/app-originals/service';

export const POST: APIRoute = async ({ request, params }) => {
  const guard = await originalsCall(request, params.siteId, 'store');
  if (!guard.ok) return guard.response;
  return originalsAnswer(guard.value, async () => {
    const body = await originalsBody(request);
    const original = await completeAppOriginal(guard.value.caller, params.originalId ?? '', body.parts);
    return { data: { original }, audit: { original_id: original.id, size: original.size_bytes } };
  });
};
