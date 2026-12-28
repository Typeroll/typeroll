// GET /.well-known/assetlinks.json
//
// Tells Android which app may open links to this host as App Links: the
// package in MOBILE_APP_ANDROID_PACKAGE, signed with a certificate in
// MOBILE_APP_ANDROID_CERT_FINGERPRINTS. The statement is for the host; the
// app's own intent filter names the one path it handles (lib/mobile-app.ts,
// MOBILE_APP_LINK_PATH). 404 without them.

import type { APIRoute } from 'astro';
import { mobileAppLinks } from '../../lib/mobile-app';

export const prerender = false;

export const GET: APIRoute = () => {
  let android: { packageName: string; fingerprints: string[] } | null = null;
  try { android = mobileAppLinks()?.android ?? null; } catch { /* reported where the app signs in (mobileRedirectUris) */ }
  if (!android) return new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store' } });
  return new Response(JSON.stringify([{
    relation: ['delegate_permission/common.handle_all_urls'],
    target: { namespace: 'android_app', package_name: android.packageName, sha256_cert_fingerprints: android.fingerprints },
  }]), { status: 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=3600', 'X-Content-Type-Options': 'nosniff' } });
};
