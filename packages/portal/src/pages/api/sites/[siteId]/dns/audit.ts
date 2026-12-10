// GET /api/sites/{siteId}/dns/audit — the site's DNS log, newest first.
// Organization owners and administrators see every entry; others see the
// applied changes and their own refused or failed attempts.

import type { APIRoute } from 'astro';
import { listSiteDnsAudit } from '../../../../../lib/publishing/site-dns/service';
import { sessionDnsRun } from '../../../../../lib/publishing/site-dns/routes';

export const GET: APIRoute = ({ cookies, params, locals, url }) =>
  sessionDnsRun(cookies, params.siteId, locals, async ({ ref, actor }) => ({ entries: await listSiteDnsAudit(ref, actor, { limit: Number(url.searchParams.get('limit')) || undefined }) }));
