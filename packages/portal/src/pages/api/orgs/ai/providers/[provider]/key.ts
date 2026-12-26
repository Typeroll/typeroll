// PUT    /api/orgs/ai/providers/{provider}/key { api_key } — verify another
//        model provider's key (openai) with that provider, then store it
//        encrypted. It adds the provider's model families to choose from; the
//        Anthropic key stays what switches AI on (409 ai_key_required without it).
// DELETE /api/orgs/ai/providers/{provider}/key — remove it; a model family of
//        that provider goes back to the default.
// Organization owners and admins only; same-origin requests (middleware).

import type { APIRoute } from 'astro';
import { requireOrganizationOwnerOrAdmin } from '../../../../../../lib/access';
import { removeProviderKey, setProviderKey } from '../../../../../../lib/ai/organization-ai';
import { AI_SETTINGS_REFUSAL, aiJsonBody, aiSettingsFailure, privateJson } from '../../../../../../lib/ai/http';

export const PUT: APIRoute = async ({ cookies, request, params }) => {
  const guard = await requireOrganizationOwnerOrAdmin(cookies, AI_SETTINGS_REFUSAL);
  if (!guard.ok) return guard.response;
  try {
    const body = await aiJsonBody(request);
    return privateJson(await setProviderKey(guard.value.orgId, params.provider, { userId: guard.value.userId, email: guard.value.email }, body.api_key));
  } catch (error) { return aiSettingsFailure(error); }
};

export const DELETE: APIRoute = async ({ cookies, params }) => {
  const guard = await requireOrganizationOwnerOrAdmin(cookies, AI_SETTINGS_REFUSAL);
  if (!guard.ok) return guard.response;
  try {
    return privateJson(await removeProviderKey(guard.value.orgId, params.provider, { userId: guard.value.userId, email: guard.value.email }));
  } catch (error) { return aiSettingsFailure(error); }
};
