// One film job (lib/media/library-films.ts).
import type { APIRoute } from 'astro';
import { sessionFilmCaller, sessionFilmResponse } from '../../../../../../../lib/media/library-film-callers';
import { libraryFilmRoutes } from '../../../../../../../lib/media/library-films';

export const GET: APIRoute = async context => {
  const who = await sessionFilmCaller(context, false);
  return who.ok ? sessionFilmResponse(await libraryFilmRoutes.job(who.caller, context.params.jobId)) : who.response;
};
