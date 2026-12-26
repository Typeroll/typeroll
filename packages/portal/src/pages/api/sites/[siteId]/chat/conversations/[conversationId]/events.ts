import type { APIRoute } from 'astro';
import { sessionCaller, sessionResponse } from '../../../../../../../lib/chat/callers';
import { conversationEvents } from '../../../../../../../lib/chat/conversations';

export const GET: APIRoute = async context => {
  const who = await sessionCaller(context);
  return who.ok ? sessionResponse(await conversationEvents(who.caller, context.params.conversationId)) : who.response;
};
