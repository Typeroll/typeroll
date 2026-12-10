// PATCH  /api/sites/{siteId}/dns/records/{recordId} — change a record:
//        { record_version, type, name, content?, priority?, data?, ttl?, proxied?, comment? }
// DELETE /api/sites/{siteId}/dns/records/{recordId}?record_version=… — delete it.
// The record_version is the one the list returned; a stale version is refused (409).
// Both answer with the previous value, for an undo.

import type { APIRoute } from 'astro';
import { deleteSiteDnsRecord, updateSiteDnsRecord } from '../../../../../../lib/publishing/site-dns/service';
import { readJson, sessionDnsRun } from '../../../../../../lib/publishing/site-dns/routes';

export const PATCH: APIRoute = async ({ cookies, params, locals, request }) => {
  const body = await readJson(request);
  return sessionDnsRun(cookies, params.siteId, locals, ({ ref, actor }) => updateSiteDnsRecord(ref, actor, params.recordId, body));
};

export const DELETE: APIRoute = ({ cookies, params, locals, url }) =>
  sessionDnsRun(cookies, params.siteId, locals, ({ ref, actor }) => deleteSiteDnsRecord(ref, actor, params.recordId, url.searchParams.get('record_version')));
