// GET  /api/v1/sites/{siteId}/dns/records — { records: [...], quota, zone, scope, scope_host }.
//      Each record: { id, type, name, fqdn, content, priority, data, ttl, proxied, proxiable,
//      comment, protection: { kind, reason } | null, editable, version, modified_on }.
// POST /api/v1/sites/{siteId}/dns/records — add a record:
//      { type: 'A'|'AAAA'|'CNAME'|'TXT'|'MX'|'SRV'|'CAA', name, content?, priority?, data?, ttl?, proxied?, comment? }
//      → 201 { record, previous: null }.
// Changes need a person (session or personal connection) with the dns
// capability or an owner/administrator role. MCP: list_site_dns_records,
// create_site_dns_record.

import type { APIRoute } from 'astro';
import { createSiteDnsRecord, listSiteDnsRecords } from '../../../../../../../lib/publishing/site-dns/service';
import { apiDnsRun, readJson } from '../../../../../../../lib/publishing/site-dns/routes';

export const GET: APIRoute = ({ request, params }) =>
  apiDnsRun(request, params.siteId, ({ ref, actor }) => listSiteDnsRecords(ref, actor));

export const POST: APIRoute = async ({ request, params }) => {
  const body = await readJson(request.clone());
  return apiDnsRun(request, params.siteId, ({ ref, actor }) => createSiteDnsRecord(ref, actor, body), 201);
};
