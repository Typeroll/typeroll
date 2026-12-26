import type { APIRoute } from 'astro';
import { sessionCaller, sessionResponse } from '../../../../../../../lib/chat/callers';
import { stopConversation } from '../../../../../../../lib/chat/conversations';

export const POST: APIRoute = async context => {
  const who = await sessionCaller(context);
  return who.ok ? sessionResponse(await stopConversation(who.caller, context.params.conversationId)) : who.response;
};
