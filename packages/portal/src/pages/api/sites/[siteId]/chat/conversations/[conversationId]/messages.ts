import type { APIRoute } from 'astro';
import { sessionCaller, sessionResponse } from '../../../../../../../lib/chat/callers';
import { sendMessage } from '../../../../../../../lib/chat/conversations';

export const POST: APIRoute = async context => {
  const who = await sessionCaller(context);
  return who.ok ? sessionResponse(await sendMessage(who.caller, context.params.conversationId, await context.request.json().catch(() => null))) : who.response;
};
