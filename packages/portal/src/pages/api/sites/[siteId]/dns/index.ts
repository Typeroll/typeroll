// GET /api/sites/{siteId}/dns — the site's DNS state: whether it is enabled,
// the zone and its record quota, the caller's access and the protection
// rules. Same answer as GET /api/v1/sites/{siteId}/dns (lib/publishing/site-dns).

import type { APIRoute } from 'astro';
import { readSiteDnsStatus } from '../../../../../lib/publishing/site-dns/service';
import { sessionDnsRun } from '../../../../../lib/publishing/site-dns/routes';

export const GET: APIRoute = ({ cookies, params, locals }) =>
  sessionDnsRun(cookies, params.siteId, locals, ({ ref, actor }) => readSiteDnsStatus(ref, actor));
