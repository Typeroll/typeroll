// The Site's recent film jobs (lib/media/library-films.ts).
import type { APIRoute } from 'astro';
import { sessionFilmCaller, sessionFilmResponse } from '../../../../../../../lib/media/library-film-callers';
import { libraryFilmRoutes } from '../../../../../../../lib/media/library-films';

export const GET: APIRoute = async context => {
  const who = await sessionFilmCaller(context, false);
  return who.ok ? sessionFilmResponse(await libraryFilmRoutes.jobs(who.caller)) : who.response;
};
