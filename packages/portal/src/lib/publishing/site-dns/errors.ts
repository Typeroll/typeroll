// Refusals of the site DNS service and the mapping of Cloudflare's numeric
// error codes to messages a site owner can act on. Provider response bodies
// are never read here: ProviderError carries only the status and the codes.

import { ProviderError } from '../providers.mjs';
import { ConnectionError } from '../connections';

export class SiteDnsError extends Error {
  constructor(message: string, readonly status: number, readonly code: string, readonly details?: Record<string, unknown>) {
    super(message);
    this.name = 'SiteDnsError';
  }
}

export function siteDnsFailure(error: unknown): { status: number; body: { error: string; code: string; details?: Record<string, unknown> } } | null {
  if (!(error instanceof SiteDnsError)) return null;
  return { status: error.status, body: { error: error.message, code: error.code, ...(error.details ? { details: error.details } : {}) } };
}

const has = (codes: readonly number[], ...wanted: number[]) => wanted.some(code => codes.includes(code));

/**
 * A Cloudflare refusal as a SiteDnsError. Codes verified against the API
 * (scripts/qualify-site-dns.mjs): 81053/81054 an address record or CNAME
 * already uses the name, 81057/81058 an identical record exists, 81044 and
 * 1032 the record does not exist, 9000–9999 and 1004 invalid record input,
 * 10000 and 9109 missing access.
 */
export function mapCloudflareDnsError(error: unknown): never {
  if (error instanceof SiteDnsError) throw error;
  if (error instanceof ConnectionError) {
    throw new SiteDnsError(error.message || 'The Cloudflare connection is not available. An organization administrator can reconnect it under Publishing.', error.status >= 400 && error.status < 600 ? error.status : 409, 'dns_connection_unavailable');
  }
  if (!(error instanceof ProviderError) || error.provider !== 'Cloudflare') {
    throw new SiteDnsError('Cloudflare could not be reached. Try again in a moment.', 502, 'dns_provider_unreachable');
  }
  const codes = error.codes as number[];
  if (error.status === 429 || has(codes, 971, 10429)) {
    throw new SiteDnsError('Cloudflare is limiting requests right now. Try again in a minute.', 429, 'dns_provider_rate_limited', error.retryAfter ? { retry_after: error.retryAfter } : undefined);
  }
  if (error.status === 401 || error.status === 403 || has(codes, 10000, 9109, 9103)) {
    throw new SiteDnsError('Typeroll does not have permission to change DNS records in this zone. An organization administrator can grant DNS access under Publishing → Cloudflare.', 403, 'dns_access_not_granted');
  }
  if (has(codes, 81053, 81054, 81055)) {
    throw new SiteDnsError('This name already has an address record (A, AAAA or CNAME). A CNAME cannot share its name with any other record. Change or delete the existing record first.', 409, 'dns_record_conflict');
  }
  if (has(codes, 81057, 81058)) {
    throw new SiteDnsError('An identical record already exists.', 409, 'dns_record_duplicate');
  }
  if (has(codes, 81045, 81046)) {
    throw new SiteDnsError('The zone has reached its record limit in Cloudflare. Delete records you no longer use, or ask your organization to upgrade the zone’s plan.', 409, 'dns_quota_exceeded');
  }
  if (error.status === 404 || has(codes, 81044, 1032, 7003)) {
    throw new SiteDnsError('The record no longer exists. Reload the list.', 404, 'dns_record_not_found');
  }
  if (error.status === 400 || has(codes, 1004) || codes.some(code => code >= 9000 && code < 10000) || codes.some(code => code >= 81000 && code < 82000)) {
    throw new SiteDnsError('Cloudflare refused the record. Check the name, the value and the type-specific fields.', 400, 'dns_record_invalid', codes.length ? { provider_codes: codes.slice(0, 5) } : undefined);
  }
  throw new SiteDnsError('Cloudflare could not save the change. Try again; if it keeps failing, contact your organization.', 502, 'dns_provider_error', codes.length ? { provider_codes: codes.slice(0, 5) } : undefined);
}
