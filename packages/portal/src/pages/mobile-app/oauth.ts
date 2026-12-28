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
import type { InterfaceLanguage } from '@typeroll/shared';
import { escapeHtml } from '@typeroll/shared';
import { mobileAppLinks } from '../../lib/mobile-app';
import { LANGUAGE_COOKIE, requestedInterfaceLanguage } from '../../lib/interface-language';
import { translator } from '../../i18n';

export const prerender = false;

/** The page in the browser's language (the language cookie, then Accept-Language); nothing of the address is read. */
function page(language: InterfaceLanguage): string {
  const t = translator(language);
  const title = escapeHtml(t('core.mobile_app.title'));
  return `<!doctype html><html lang="${language}"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">`
    + `<meta name="robots" content="noindex"><title>${title}</title>`
    + '<main style="font-family:system-ui,sans-serif;max-width:28rem;margin:4rem auto;padding:0 1.25rem">'
    + `<h1>${title}</h1><p>${escapeHtml(t('core.mobile_app.body'))}</p></main></html>`;
}

export const GET: APIRoute = ({ cookies, request }) => {
  let active = false;
  try { active = mobileAppLinks() !== null; } catch { /* reported where the app signs in (mobileRedirectUris) */ }
  return new Response(active ? page(requestedInterfaceLanguage(cookies?.get(LANGUAGE_COOKIE)?.value, request?.headers.get('accept-language') ?? null)) : null, {
    status: active ? 200 : 404,
    headers: {
      'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
      'X-Content-Type-Options': 'nosniff', 'X-Robots-Tag': 'noindex',
    },
  });
};
