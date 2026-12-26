// POST /api/v1/sites/{siteId}/chat/conversations/{conversationId}/messages: send a message.
// Answers 202 once the message is admitted; the answer is read from the snapshot.
import type { APIRoute } from 'astro';
import { apiResponse } from '../../../../../../../../lib/api-auth';
import { apiCaller } from '../../../../../../../../lib/chat/callers';
import { sendMessage } from '../../../../../../../../lib/chat/conversations';

export const POST: APIRoute = async ({ request, params }) => {
  const who = await apiCaller(request, params.siteId);
  if (!who.ok) return who.response;
  const result = await sendMessage(who.caller, params.conversationId, await request.json().catch(() => null));
  return apiResponse(who.context, result.body, result.status);
};
