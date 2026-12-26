// GET    /api/v1/sites/{siteId}/chat/conversations/{conversationId}: the conversation and its snapshot.
// DELETE /api/v1/sites/{siteId}/chat/conversations/{conversationId}: stop and erase it.
import type { APIRoute } from 'astro';
import { apiResponse } from '../../../../../../../../lib/api-auth';
import { apiCaller } from '../../../../../../../../lib/chat/callers';
import { deleteConversation, readConversation } from '../../../../../../../../lib/chat/conversations';

export const GET: APIRoute = async ({ request, params }) => {
  const who = await apiCaller(request, params.siteId);
  if (!who.ok) return who.response;
  const result = await readConversation(who.caller, params.conversationId);
  return apiResponse(who.context, result.body, result.status);
};

export const DELETE: APIRoute = async ({ request, params }) => {
  const who = await apiCaller(request, params.siteId);
  if (!who.ok) return who.response;
  const result = await deleteConversation(who.caller, params.conversationId);
  return apiResponse(who.context, result.body, result.status);
};
