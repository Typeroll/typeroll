// Which Sites one of the access provider's Organizations, or one of its
// groups, still has here.
//
// Core never deletes an Organization or its Sites because the provider did:
// the Sites would keep being published with nobody able to open them. A
// provider that lets people delete an Organization or a group therefore asks
// first, and can refuse while Sites remain (the owner moves or deletes them
// in Typeroll).
//
// The provider may be a service that Core calls but that cannot call Core
// through a binding, so this is an HTTP request:
//
//   POST /api/access-provider/sites
//   Content-Type: application/x-www-form-urlencoded
//   request_token=<JWT>
//
// The token is signed by the OpenID Connect sign-in provider with the keys of
// its ID tokens and verified like a logout token (../identity/oidc-logout.ts):
// `iss`, `aud` (Typeroll's client id), `iat`, `jti`. Its header `typ` is
// REQUEST_TOKEN_TYPE, so no other token of the provider (an ID token, a logout
// token) is one, and `events` holds ORGANIZATION_SITES_EVENT with
// `{ organization_id, group_id? }`, the provider's own ids.
//
// The answer counts every Site, archived and unpublished ones too, and names
// the first ones: `{ sites, names, default_group }`. An Organization this
// deployment does not have answers zero. The request changes nothing, so a
// token used twice only repeats the answer.

import { paths, type Site } from '@typeroll/shared';
import { getStore } from '../datastore';
import { oidcLogoutEndpoints, signedFormField, verifyProviderToken } from '../identity/oidc-logout';
import type { OidcSignInConfig, PortalAuth } from '../identity/portal-auth';
import type { AccessProviderMethods } from './contract';

export const REQUEST_TOKEN_TYPE = 'provider-request+jwt';
export const ORGANIZATION_SITES_EVENT = 'urn:typeroll:event:organization-sites';
/** At most this many Sites are named. */
export const SITES_NAMED = 20;
const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

export interface OrganizationSites {
  /** Every Site of the Organization (or group), archived ones too. */
  sites: number;
  /** The first SITES_NAMED of their names, sorted. */
  names: string[];
  /** Whether the group asked about is the one Sites without a group belong to; false without `group_id`. */
  default_group: boolean;
}

const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), {
  status, headers: { 'Cache-Control': 'no-store', 'Content-Type': 'application/json', ...(status === 503 ? { 'Retry-After': '5' } : {}) },
});
const invalid = (description: string) => answer(400, { error: description, code: 'invalid_request' });
const unavailable = () => answer(503, { error: 'The Sites cannot be listed right now.', code: 'access_provider_unavailable' });

/** The event's ids, or null when they are not ids. */
function readEvent(payload: Record<string, unknown>): { organization_id: string; group_id: string | null } | null {
  const events = payload.events as Record<string, unknown> | null | undefined;
  const event = events && typeof events === 'object' ? events[ORGANIZATION_SITES_EVENT] as { organization_id?: unknown; group_id?: unknown } | null | undefined : null;
  if (!event || typeof event.organization_id !== 'string' || !ID.test(event.organization_id)) return null;
  if (event.group_id === undefined) return { organization_id: event.organization_id, group_id: null };
  return typeof event.group_id === 'string' && ID.test(event.group_id) ? { organization_id: event.organization_id, group_id: event.group_id } : null;
}

async function organizationSites(orgId: string, defaultGroup: string | null, group: string | null): Promise<OrganizationSites> {
  const inGroup = (await getStore().listDocs<Site>(paths.sites(orgId)))
    .filter(site => group === null || (typeof site.access_group === 'string' && site.access_group ? site.access_group : defaultGroup) === group);
  return {
    sites: inGroup.length,
    names: inGroup.map(site => (typeof site.name === 'string' && site.name.trim() ? site.name.trim().slice(0, 120) : site.id)).sort((a, b) => a.localeCompare(b)).slice(0, SITES_NAMED),
    default_group: group !== null && group === defaultGroup,
  };
}

/** POST /api/access-provider/sites. 400: not such a request of the provider; 503: it cannot be answered now. */
export async function receiveOrganizationSites(
  request: Request,
  { auth, oidc, service, now = Date.now }: { auth: PortalAuth; oidc: OidcSignInConfig; service: AccessProviderMethods; now?: () => number },
): Promise<Response> {
  const token = await signedFormField(request, 'request_token');
  if ('error' in token) return invalid(token.error);
  // Discovery runs when the instance starts (portal-auth.ts).
  await auth.$context;
  const endpoints = oidcLogoutEndpoints(oidc.discoveryUrl);
  if (!endpoints) return unavailable();
  const verified = await verifyProviderToken(token.value, { issuer: oidc.issuer, clientId: oidc.clientId, endpoints, now: now() });
  if (typeof verified === 'string') return invalid(`The request token is not valid: ${verified}.`);
  if (verified.typ !== REQUEST_TOKEN_TYPE) return invalid('The request token is not valid: the token type is not a provider request.');
  const asked = readEvent(verified.payload);
  if (!asked) return invalid('The request token is not valid: the events claim names no organization.');
  try {
    const result = await service.organizationFor!({ provider_organization_id: asked.organization_id });
    if (result?.ok !== true) return unavailable();
    const organization = result.value?.organization;
    if (organization === null) return answer(200, { sites: 0, names: [], default_group: false } satisfies OrganizationSites);
    if (!organization || typeof organization.id !== 'string' || !ID.test(organization.id)) return unavailable();
    const defaultGroup = typeof organization.default_group_id === 'string' && ID.test(organization.default_group_id) ? organization.default_group_id : null;
    return answer(200, await organizationSites(organization.id, defaultGroup, asked.group_id));
  } catch (error) {
    console.error(JSON.stringify({ event: 'access_provider_sites_failed', error: error instanceof Error ? error.message.slice(0, 200) : 'unknown' }));
    return unavailable();
  }
}
