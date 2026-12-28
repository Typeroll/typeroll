// GET /api/v1/sites/{siteId}/chat/conversations/{conversationId}/events: server-sent
// events that announce each change of the conversation's snapshot. For a device of the
// Typeroll app the stream ends when its access token does, and within about a minute of
// the device being signed out or the account losing access (lib/mobile-app.ts): the app
// connects again with a fresh token.
import type { APIRoute } from 'astro';
import { apiResponse } from '../../../../../../../../lib/api-auth';
import { apiCaller } from '../../../../../../../../lib/chat/callers';
import { conversationEvents } from '../../../../../../../../lib/chat/conversations';
import { endStreamAt } from '../../../../../../../../lib/mobile-app';

export const GET: APIRoute = async ({ request, params }) => {
  const who = await apiCaller(request, params.siteId);
  if (!who.ok) return who.response;
  const result = await conversationEvents(who.caller, params.conversationId);
  return result instanceof Response ? endStreamAt(result, who.context.credentialExpiresAtMs, { stillValid: who.context.credentialStillValid }) : apiResponse(who.context, result.body, result.status);
};
