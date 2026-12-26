// GET  /api/v1/sites/{siteId}/chat/conversations: the person's conversations with the assistant.
// POST /api/v1/sites/{siteId}/chat/conversations: start one. Personal API token.
import type { APIRoute } from 'astro';
import { apiResponse } from '../../../../../../../lib/api-auth';
import { apiCaller } from '../../../../../../../lib/chat/callers';
import { createConversation, listConversations } from '../../../../../../../lib/chat/conversations';

export const GET: APIRoute = async ({ request, params }) => {
  const who = await apiCaller(request, params.siteId);
  if (!who.ok) return who.response;
  const result = await listConversations(who.caller);
  return apiResponse(who.context, result.body, result.status);
};

export const POST: APIRoute = async ({ request, params }) => {
  const who = await apiCaller(request, params.siteId);
  if (!who.ok) return who.response;
  const result = await createConversation(who.caller, await request.json().catch(() => ({})));
  return apiResponse(who.context, result.body, result.status);
};
