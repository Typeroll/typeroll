// Who asks for a library film (lib/media/library-films.ts), for the two route
// families: the public API (bearer) and the portal (session cookie). Both
// produce the same caller and answer through the same operations.

import type { AstroCookies } from 'astro';
import { json, requirePermission, requireSiteAccess } from '../access';
import { apiError, apiResponse, requireApiKey, type ApiContext } from '../api-auth';
import type { LibraryFilmAnswer, LibraryFilmCaller } from './library-films';

type Found<Context> = { ok: true; caller: LibraryFilmCaller; context: Context } | { ok: false; response: Response };

/** An API key or a person's token. An app's own credential is refused: a film is sent by an administrator of the Site. */
export async function apiFilmCaller(request: Request, siteId: string | undefined): Promise<Found<ApiContext>> {
  const guard = await requireApiKey(request, siteId);
  if (!guard.ok) return guard;
  const ctx = guard.value;
  if (ctx.extensionIdentity) return { ok: false, response: apiError('Sending a film to the library requires a Site administrator.', 403, ctx, { code: 'film_admin_required' }) };
  return { ok: true, context: ctx, caller: { userId: ctx.personalUserId ?? `api-key:${ctx.keyPrefix}`, orgId: ctx.orgId, siteId: ctx.siteId, permission: ctx.permission } };
}

export const apiFilmResponse = (ctx: ApiContext, answer: LibraryFilmAnswer): Response => {
  const response = apiResponse(ctx, answer.body, answer.status);
  // An upload answer carries addresses that are authority in themselves.
  response.headers.set('Cache-Control', 'private, no-store');
  return response;
};

/** The signed-in person. `write`: the call changes something, so an archived Site or one being transferred refuses it. */
export async function sessionFilmCaller(input: { cookies: AstroCookies; params: Record<string, string | undefined>; locals: App.Locals }, write: boolean): Promise<Found<undefined>> {
  const guard = await requireSiteAccess(input.cookies, input.params.siteId, input.locals);
  if (!guard.ok) return guard;
  const { session, site, owner_org_id, permission } = guard.value;
  if (write && permission === 'admin') {
    const allowed = requirePermission(guard.value, 'admin');
    if (!allowed.ok) return allowed;
  }
  return { ok: true, context: undefined, caller: { userId: session.userId, orgId: owner_org_id, siteId: site.id, permission } };
}

export const sessionFilmResponse = (answer: LibraryFilmAnswer): Response => {
  const response = json(answer.body, answer.status);
  response.headers.set('Cache-Control', 'private, no-store');
  return response;
};
