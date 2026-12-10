// GET /api/v1/sites/{siteId}/dns/audit?limit= — the site's DNS log, newest
// first: { entries: [{ id, action, result, code, actor, via, record_id, before, after, reason, at }] }.
// MCP: read_site_dns_audit.

import type { APIRoute } from 'astro';
import { listSiteDnsAudit } from '../../../../../../lib/publishing/site-dns/service';
import { apiDnsRun } from '../../../../../../lib/publishing/site-dns/routes';

export const GET: APIRoute = ({ request, params, url }) =>
  apiDnsRun(request, params.siteId, async ({ ref, actor }) => ({ entries: await listSiteDnsAudit(ref, actor, { limit: Number(url.searchParams.get('limit')) || undefined }) }));
