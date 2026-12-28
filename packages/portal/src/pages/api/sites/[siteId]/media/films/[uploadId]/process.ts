// Prepare a completed film upload for the Media library (lib/media/library-films.ts).
import type { APIRoute } from 'astro';
import { sessionFilmCaller, sessionFilmResponse } from '../../../../../../../lib/media/library-film-callers';
import { libraryFilmRoutes } from '../../../../../../../lib/media/library-films';

export const POST: APIRoute = async context => {
  const who = await sessionFilmCaller(context, true);
  return who.ok ? sessionFilmResponse(await libraryFilmRoutes.process(who.caller, context.params.uploadId)) : who.response;
};
