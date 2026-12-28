// POST /api/v1/sites/{siteId}/media/films/{uploadId}/process: prepare a completed
// film upload for the Media library → 202 { job } (lib/media/library-films.ts).
import type { APIRoute } from 'astro';
import { apiFilmCaller, apiFilmResponse } from '../../../../../../../../lib/media/library-film-callers';
import { libraryFilmRoutes } from '../../../../../../../../lib/media/library-films';

export const POST: APIRoute = async ({ request, params }) => {
  const who = await apiFilmCaller(request, params.siteId);
  return who.ok ? apiFilmResponse(who.context, await libraryFilmRoutes.process(who.caller, params.uploadId)) : who.response;
};
