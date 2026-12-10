// PUT /api/v1/sites/{siteId}/dns/settings — turn DNS management on or off,
// choose the scope and edit the site's protection rules:
//   { revision, enabled?: boolean, scope?: 'zone' | 'subtree', rules?: [...], apply_preset?: 'email' }
// A personal connection of an owner or administrator of the owning
// organization. MCP: configure_site_dns.

import type { APIRoute } from 'astro';
import { updateSiteDnsSettings } from '../../../../../../lib/publishing/site-dns/service';
import { apiDnsRun, readJson } from '../../../../../../lib/publishing/site-dns/routes';

export const PUT: APIRoute = async ({ request, params }) => {
  const body = await readJson(request.clone());
  return apiDnsRun(request, params.siteId, ({ ref, actor }) => updateSiteDnsSettings(ref, actor, body));
};
