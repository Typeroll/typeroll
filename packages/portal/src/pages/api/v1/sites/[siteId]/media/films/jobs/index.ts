// GET /api/v1/sites/{siteId}/media/films/jobs: the Site's recent film jobs,
// newest first → { jobs } (lib/media/library-films.ts).
import type { APIRoute } from 'astro';
import { apiFilmCaller, apiFilmResponse } from '../../../../../../../../lib/media/library-film-callers';
import { libraryFilmRoutes } from '../../../../../../../../lib/media/library-films';

export const GET: APIRoute = async ({ request, params }) => {
  const who = await apiFilmCaller(request, params.siteId);
  return who.ok ? apiFilmResponse(who.context, await libraryFilmRoutes.jobs(who.caller)) : who.response;
};
