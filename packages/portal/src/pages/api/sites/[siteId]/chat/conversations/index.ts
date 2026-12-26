// A person's conversations with the assistant on this site (lib/chat/conversations.ts).
import type { APIRoute } from 'astro';
import { sessionCaller, sessionResponse } from '../../../../../../lib/chat/callers';
import { createConversation, listConversations } from '../../../../../../lib/chat/conversations';

export const GET: APIRoute = async context => {
  const who = await sessionCaller(context);
  return who.ok ? sessionResponse(await listConversations(who.caller)) : who.response;
};

export const POST: APIRoute = async context => {
  const who = await sessionCaller(context);
  return who.ok ? sessionResponse(await createConversation(who.caller, await context.request.json().catch(() => ({})))) : who.response;
};
