import type { APIRoute } from 'astro';
import { sessionCaller, sessionResponse } from '../../../../../../../lib/chat/callers';
import { deleteConversation, readConversation } from '../../../../../../../lib/chat/conversations';

export const GET: APIRoute = async context => {
  const who = await sessionCaller(context);
  return who.ok ? sessionResponse(await readConversation(who.caller, context.params.conversationId)) : who.response;
};

export const DELETE: APIRoute = async context => {
  const who = await sessionCaller(context);
  return who.ok ? sessionResponse(await deleteConversation(who.caller, context.params.conversationId)) : who.response;
};
