// /api/v1/sites/{siteId}/media/films: a film too large for the Media library's
// own upload (up to 4 GB; MP4, MOV or WebM), on a Site with the Advanced
// Design app. Site administrators (lib/media/library-films.ts).
//
// GET  → { available, code?, max_bytes, content_types }
// POST { filename, content_type, size } → 201 { upload: { upload_id, part_size, parts, part_url, complete_url } }
import type { APIRoute } from 'astro';
import { apiFilmCaller, apiFilmResponse } from '../../../../../../../lib/media/library-film-callers';
import { libraryFilmRoutes } from '../../../../../../../lib/media/library-films';

export const GET: APIRoute = async ({ request, params }) => {
  const who = await apiFilmCaller(request, params.siteId);
  return who.ok ? apiFilmResponse(who.context, await libraryFilmRoutes.availability(who.caller)) : who.response;
};

export const POST: APIRoute = async ({ request, params }) => {
  const who = await apiFilmCaller(request, params.siteId);
  return who.ok ? apiFilmResponse(who.context, await libraryFilmRoutes.open(who.caller, await request.json().catch(() => null))) : who.response;
};
