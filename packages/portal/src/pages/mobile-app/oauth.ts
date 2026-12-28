// GET /mobile-app/oauth (lib/mobile-app.ts, MOBILE_APP_LINK_PATH)
//
// The Typeroll app's https callback. The phone hands this address to the app
// and the browser never loads it. This page is what a browser shows when the
// phone did not (the app is not installed, or the link was opened by hand).
// The address carries a sign-in code, so the page loads nothing from anywhere,
// sends no referrer, is not stored, and reads nothing of the address. It never
// passes the code on to the app's custom scheme: any app can claim that, which
// is what this callback exists to avoid. The code is of no use without the
// app's own PKCE verifier and ends after ten minutes.

import type { APIRoute } from 'astro';
import { mobileAppLinks } from '../../lib/mobile-app';

export const prerender = false;

const PAGE = '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
  + '<meta name="robots" content="noindex"><title>Open the Typeroll app</title>'
  + '<main style="font-family:system-ui,sans-serif;max-width:28rem;margin:4rem auto;padding:0 1.25rem">'
  + '<h1>Open the Typeroll app</h1><p>Sign-in did not return to the app. Open the Typeroll app and sign in again.</p></main></html>';

export const GET: APIRoute = () => {
  let active = false;
  try { active = mobileAppLinks() !== null; } catch { /* reported where the app signs in (mobileRedirectUris) */ }
  return new Response(active ? PAGE : null, {
    status: active ? 200 : 404,
    headers: {
      'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
      'X-Content-Type-Options': 'nosniff', 'X-Robots-Tag': 'noindex',
    },
  });
};
