// PUT /api/orgs/ai/models — the model family of the assistant, of the second
// check, or both: { assistant?: a family id of GET /api/orgs/ai, such as 'claude-sonnet' or 'gpt-sol', review?: … }.
// The newest model of a family that this release knows is used. The models
// run on the Organization's own key, so it needs a key first (409
// ai_key_required). Organization owners and admins only.

import type { APIRoute } from 'astro';
import { requireOrganizationOwnerOrAdmin } from '../../../../lib/access';
import { setAiModels } from '../../../../lib/ai/organization-ai';
import { AI_SETTINGS_REFUSAL, aiJsonBody, aiSettingsFailure, privateJson } from '../../../../lib/ai/http';

export const PUT: APIRoute = async ({ cookies, request }) => {
  const guard = await requireOrganizationOwnerOrAdmin(cookies, AI_SETTINGS_REFUSAL);
  if (!guard.ok) return guard.response;
  try {
    const body = await aiJsonBody(request);
    return privateJson(await setAiModels(guard.value.orgId, body, { userId: guard.value.userId, email: guard.value.email }));
  } catch (error) { return aiSettingsFailure(error); }
};
