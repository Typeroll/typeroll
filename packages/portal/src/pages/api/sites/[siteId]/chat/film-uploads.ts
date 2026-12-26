// Open an upload for a film attached to a conversation (lib/chat/film.ts).
import type { APIRoute } from 'astro';
import { sessionCaller, sessionResponse } from '../../../../../lib/chat/callers';
import { startFilmUpload } from '../../../../../lib/chat/conversations';

export const POST: APIRoute = async context => {
  const who = await sessionCaller(context);
  return who.ok ? sessionResponse(await startFilmUpload(who.caller, await context.request.json().catch(() => null))) : who.response;
};
