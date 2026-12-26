// PUT /api/orgs/ai/review — whether a second, small model reads the
// assistant's changes once per message that changed something:
// { review_changes: true | false }. It runs on the Organization's own key, so
// it needs a key first (409 ai_key_required). Organization owners and admins
// only.

import type { APIRoute } from 'astro';
import { requireOrganizationOwnerOrAdmin } from '../../../../lib/access';
import { setAiReview } from '../../../../lib/ai/organization-ai';
import { AI_SETTINGS_REFUSAL, aiJsonBody, aiSettingsFailure, privateJson } from '../../../../lib/ai/http';

export const PUT: APIRoute = async ({ cookies, request }) => {
  const guard = await requireOrganizationOwnerOrAdmin(cookies, AI_SETTINGS_REFUSAL);
  if (!guard.ok) return guard.response;
  try {
    const body = await aiJsonBody(request);
    return privateJson(await setAiReview(guard.value.orgId, { userId: guard.value.userId, email: guard.value.email }, body));
  } catch (error) { return aiSettingsFailure(error); }
};
