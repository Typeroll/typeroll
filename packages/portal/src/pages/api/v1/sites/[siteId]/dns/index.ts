// GET /api/v1/sites/{siteId}/dns — the site's DNS state:
//   { state, message, action, enabled, access, website_host, zone, scope, scope_host,
//     quota: { plan, used, limit, source, level, reserve }, settings_revision, rules, organization_rules }
// Organization owners and administrators, site members with the dns
// capability, and organization or site API keys (read only). Shares and
// Extension credentials are refused. MCP: read_site_dns.

import type { APIRoute } from 'astro';
import { readSiteDnsStatus } from '../../../../../../lib/publishing/site-dns/service';
import { apiDnsRun } from '../../../../../../lib/publishing/site-dns/routes';

export const GET: APIRoute = ({ request, params }) =>
  apiDnsRun(request, params.siteId, ({ ref, actor }) => readSiteDnsStatus(ref, actor));
