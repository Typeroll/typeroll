// GET /api/v1/sites/{siteId}/chat/conversations/{conversationId}/events: server-sent
// events that announce each change of the conversation's snapshot.
import type { APIRoute } from 'astro';
import { apiResponse } from '../../../../../../../../lib/api-auth';
import { apiCaller } from '../../../../../../../../lib/chat/callers';
import { conversationEvents } from '../../../../../../../../lib/chat/conversations';

export const GET: APIRoute = async ({ request, params }) => {
  const who = await apiCaller(request, params.siteId);
  if (!who.ok) return who.response;
  const result = await conversationEvents(who.caller, params.conversationId);
  return result instanceof Response ? result : apiResponse(who.context, result.body, result.status);
};
