// PATCH  /api/v1/sites/{siteId}/dns/records/{recordId} — { record_version, type, name, content?, … }
// DELETE /api/v1/sites/{siteId}/dns/records/{recordId}?record_version=…
// → { record, previous }: the previous value, for an undo. A record_version other
// than the one the list returned is refused with 409 dns_record_version_conflict.
// MCP: update_site_dns_record, delete_site_dns_record.

import type { APIRoute } from 'astro';
import { deleteSiteDnsRecord, updateSiteDnsRecord } from '../../../../../../../lib/publishing/site-dns/service';
import { apiDnsRun, readJson } from '../../../../../../../lib/publishing/site-dns/routes';

export const PATCH: APIRoute = async ({ request, params }) => {
  const body = await readJson(request.clone());
  return apiDnsRun(request, params.siteId, ({ ref, actor }) => updateSiteDnsRecord(ref, actor, params.recordId, body));
};

export const DELETE: APIRoute = ({ request, params, url }) =>
  apiDnsRun(request, params.siteId, ({ ref, actor }) => deleteSiteDnsRecord(ref, actor, params.recordId, url.searchParams.get('record_version')));
