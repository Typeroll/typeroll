// GET  /api/sites/{siteId}/dns/records — the records of the site's zone the
//      site reaches, each with its protection, and the zone's quota.
// POST /api/sites/{siteId}/dns/records — add a record:
//      { type, name, content?, priority?, data?, ttl?, proxied?, comment? }
// Same rules as /api/v1/sites/{siteId}/dns/records.

import type { APIRoute } from 'astro';
import { createSiteDnsRecord, listSiteDnsRecords } from '../../../../../../lib/publishing/site-dns/service';
import { readJson, sessionDnsRun } from '../../../../../../lib/publishing/site-dns/routes';

export const GET: APIRoute = ({ cookies, params, locals }) =>
  sessionDnsRun(cookies, params.siteId, locals, ({ ref, actor }) => listSiteDnsRecords(ref, actor));

export const POST: APIRoute = async ({ cookies, params, locals, request }) => {
  const body = await readJson(request);
  return sessionDnsRun(cookies, params.siteId, locals, ({ ref, actor }) => createSiteDnsRecord(ref, actor, body), 201);
};
