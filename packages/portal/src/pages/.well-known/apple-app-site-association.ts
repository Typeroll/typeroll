// GET /.well-known/apple-app-site-association
//
// Tells iOS which app may open the Typeroll app's https callback
// (lib/mobile-app.ts, MOBILE_APP_LINK_PATH) as a Universal Link: the app ids in
// MOBILE_APP_IOS_APP_IDS, for exactly that path and nothing else on this host.
// 404 without them. Served as JSON without a redirect, as Apple requires.

import type { APIRoute } from 'astro';
import { MOBILE_APP_LINK_PATH, mobileAppLinks } from '../../lib/mobile-app';

export const prerender = false;

export const GET: APIRoute = () => {
  let appIds: string[] = [];
  try { appIds = mobileAppLinks()?.iosAppIds ?? []; } catch { /* reported where the app signs in (mobileRedirectUris) */ }
  if (!appIds.length) return new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store' } });
  return new Response(JSON.stringify({
    applinks: { details: [{ appIDs: appIds, components: [{ '/': MOBILE_APP_LINK_PATH, comment: 'Typeroll app sign-in' }] }] },
  }), { status: 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=3600', 'X-Content-Type-Options': 'nosniff' } });
};
