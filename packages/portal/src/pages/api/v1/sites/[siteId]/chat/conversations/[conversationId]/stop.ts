// POST /api/v1/sites/{siteId}/chat/conversations/{conversationId}/stop: stop the run in flight.
import type { APIRoute } from 'astro';
import { apiResponse } from '../../../../../../../../lib/api-auth';
import { apiCaller } from '../../../../../../../../lib/chat/callers';
import { stopConversation } from '../../../../../../../../lib/chat/conversations';

export const POST: APIRoute = async ({ request, params }) => {
  const who = await apiCaller(request, params.siteId);
  if (!who.ok) return who.response;
  const result = await stopConversation(who.caller, params.conversationId);
  return apiResponse(who.context, result.body, result.status);
};
