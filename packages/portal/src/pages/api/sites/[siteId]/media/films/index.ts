// The portal's twin of /api/v1/sites/{siteId}/media/films: whether the Site
// takes large films (GET) and opening an upload (POST) (lib/media/library-films.ts).
import type { APIRoute } from 'astro';
import { sessionFilmCaller, sessionFilmResponse } from '../../../../../../lib/media/library-film-callers';
import { libraryFilmRoutes } from '../../../../../../lib/media/library-films';

export const GET: APIRoute = async context => {
  const who = await sessionFilmCaller(context, false);
  return who.ok ? sessionFilmResponse(await libraryFilmRoutes.availability(who.caller)) : who.response;
};

export const POST: APIRoute = async context => {
  const who = await sessionFilmCaller(context, true);
  return who.ok ? sessionFilmResponse(await libraryFilmRoutes.open(who.caller, await context.request.json().catch(() => null))) : who.response;
};
