// POST /api/v1/sites/{siteId}/app-originals/{originalId}/parts
//
// Presigned addresses for parts of an open upload: { "part_numbers": [1, 2] }.
// Each takes one PUT of exactly the part's size, straight to the
// Organization's storage; no file bytes pass through Typeroll.

import type { APIRoute } from 'astro';
import { originalsAnswer, originalsBody, originalsCall } from '../../../../../../../lib/app-originals/api';
import { appOriginalPartAddresses } from '../../../../../../../lib/app-originals/service';

export const POST: APIRoute = async ({ request, params }) => {
  const guard = await originalsCall(request, params.siteId, 'store');
  if (!guard.ok) return guard.response;
  return originalsAnswer(guard.value, async () => {
    const body = await originalsBody(request);
    const granted = await appOriginalPartAddresses(guard.value.caller, params.originalId ?? '', body.part_numbers);
    // The addresses carry a signature: the audit names the parts, never the answer.
    return { data: { ...granted, method: 'PUT' }, audit: { original_id: params.originalId, part_numbers: granted.parts.map(part => part.part_number) } };
  });
};
