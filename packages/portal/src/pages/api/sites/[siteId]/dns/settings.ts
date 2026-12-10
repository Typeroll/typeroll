// PUT /api/sites/{siteId}/dns/settings — turn DNS management on or off,
// choose the scope and edit the site's protection rules:
//   { revision, enabled?, scope?: 'zone' | 'subtree', rules?: [...], apply_preset?: 'email' }
// Owners and administrators of the owning organization only.

import type { APIRoute } from 'astro';
import { updateSiteDnsSettings } from '../../../../../lib/publishing/site-dns/service';
import { readJson, sessionDnsRun } from '../../../../../lib/publishing/site-dns/routes';

export const PUT: APIRoute = async ({ cookies, params, locals, request }) => {
  const body = await readJson(request);
  return sessionDnsRun(cookies, params.siteId, locals, ({ ref, actor }) => updateSiteDnsSettings(ref, actor, body));
};
