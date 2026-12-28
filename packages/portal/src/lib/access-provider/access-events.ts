// Events from the identity provider: access changed, and an account deleted.
//
// With provider-only sign-in (../identity/provider-only.ts) the provider
// decides who may do what and owns the accounts. Typeroll keeps a person's
// access answer for a short time (./external.ts, ACCESS_CACHE_MS) and a local
// account record; the provider tells Typeroll when either is out of date:
//
//   POST /api/access-provider/access-events
//   Content-Type: application/x-www-form-urlencoded
//   event_token=<JWT>
//
// The token is signed by the OpenID Connect sign-in provider with the keys of
// its ID tokens: header `typ` ACCESS_EVENT_TOKEN_TYPE, the claims `iss`, `aud`
// (Typeroll's client id), `iat`, `exp` and `jti`, and `events` with one event.
// A token acts once (`jti`). The event names are the provider's own, so they
// are configuration, not code (accessEventNames): Core names no provider.
//
// - access changed: `{ organization_id, account_id?, kind? }`, with the
//   provider's ids. The kept access answer of that person (`account_id`, the
//   `sub` of their ID tokens) is dropped, or without `account_id` the kept
//   answer of everyone in that Organization, so the next request asks the
//   provider again. `kind` is not interpreted.
// - account deleted: `{ account_id }`. Typeroll removes the person's account
//   as ../account-deletion.ts describes. Who belongs to an Organization is the
//   provider's to decide, so nothing is refused for a last owner.
//
// Answers: 200 when the event was accepted, also when it names nobody known
// here (`{ "accepted": true, ... }`); 400 for a request that is not such a
// token; 503 when it could not be carried out right now, after which the same
// token is accepted again.
//
// A lost event is harmless for access: a kept answer expires by itself
// (ACCESS_CACHE_MS), and a deleted account's sessions and devices end with the
// provider's back-channel logout, after which the provider gives it no access.
// What a lost account-deleted event leaves is the account record itself.

import { removeAccount } from '../account-deletion';
import type { ReadWriteStore } from '../datastore';
import { claimProviderToken, oidcLogoutEndpoints, releaseProviderToken, signedFormField, verifyProviderToken } from '../identity/oidc-logout';
import type { OidcSignInConfig, PortalAuth } from '../identity/portal-auth';
import type { AccessProviderMethods } from './contract';
import { forgetCachedAccess, forgetOrganizationAccess } from './external';
import { removingProviderDeletedPerson } from './sign-in';

export const ACCESS_EVENT_TOKEN_TYPE = 'access-event+jwt';
export const ACCESS_CHANGED_EVENT_SETTING = 'ACCESS_PROVIDER_EVENT_ACCESS_CHANGED';
export const ACCOUNT_DELETED_EVENT_SETTING = 'ACCESS_PROVIDER_EVENT_ACCOUNT_DELETED';
const MAX_ID = 512;
const EVENT_NAME = /^[A-Za-z][A-Za-z0-9+.-]*:[A-Za-z0-9:._~/-]{1,180}$/;
const ID = /^[A-Za-z0-9_-]{1,128}$/;

export interface AccessEventNames { accessChanged: string | null; accountDeleted: string | null }

/**
 * The names the provider gives its two events (a URI such as `urn:example:event:access-changed`), from the
 * environment. Null for one that is not set; throws for a value that cannot be an event name, or the same name twice.
 */
export function accessEventNames(env: Record<string, string | undefined> = process.env): AccessEventNames {
  const read = (setting: string) => {
    const value = (env[setting] ?? '').trim();
    if (!value) return null;
    if (!EVENT_NAME.test(value)) throw new Error(`${setting} must be the event's name as a URI, for example urn:example:event:name`);
    return value;
  };
  const names = { accessChanged: read(ACCESS_CHANGED_EVENT_SETTING), accountDeleted: read(ACCOUNT_DELETED_EVENT_SETTING) };
  if (names.accessChanged && names.accessChanged === names.accountDeleted) throw new Error(`${ACCESS_CHANGED_EVENT_SETTING} and ${ACCOUNT_DELETED_EVENT_SETTING} must name different events`);
  return names;
}

const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), {
  status, headers: { 'Cache-Control': 'no-store', 'Content-Type': 'application/json', ...(status === 503 ? { 'Retry-After': '2' } : {}) },
});
const invalid = (description: string) => answer(400, { error: description, code: 'invalid_request' });
const unavailable = () => answer(503, { error: 'The event cannot be carried out right now.', code: 'access_event_unavailable' });
const text = (value: unknown): string | null => typeof value === 'string' && value && value.length <= MAX_ID ? value : null;

type Event =
  | { kind: 'access_changed'; organizationId: string; accountId: string | null }
  | { kind: 'account_deleted'; accountId: string };

/** The one event a token carries, or why it carries none this installation knows. */
function readEvent(payload: Record<string, unknown>, names: AccessEventNames): Event | string {
  const events = payload.events as Record<string, unknown> | null | undefined;
  if (!events || typeof events !== 'object' || Array.isArray(events)) return 'the events claim is missing';
  const known = [names.accessChanged, names.accountDeleted].filter((name): name is string => !!name && Object.hasOwn(events, name));
  if (known.length !== 1 || Object.keys(events).length !== 1) return 'the events claim does not name exactly one known event';
  const body = events[known[0]!] as Record<string, unknown> | null;
  if (!body || typeof body !== 'object' || Array.isArray(body)) return 'the event is not an object';
  if (known[0] === names.accountDeleted) {
    const accountId = text(body.account_id);
    return accountId ? { kind: 'account_deleted', accountId } : 'the event names no account_id';
  }
  const organizationId = text(body.organization_id);
  if (!organizationId) return 'the event names no organization_id';
  if (body.account_id !== undefined && body.account_id !== null && !text(body.account_id)) return 'the account_id is not valid';
  return { kind: 'access_changed', organizationId, accountId: text(body.account_id) };
}

export interface AccessEventDeps {
  auth: PortalAuth;
  oidc: OidcSignInConfig;
  names: AccessEventNames;
  /** The bound access provider, to match its Organization ids to those here (`organizationFor`). */
  service: AccessProviderMethods | null;
  store: () => ReadWriteStore;
  now?: () => number;
  remove?: typeof removeAccount;
}

/** The Organization here that the provider calls `providerOrganizationId`; null when it cannot be told. */
async function organizationHere(service: AccessProviderMethods | null, providerOrganizationId: string): Promise<string | null | 'none'> {
  if (typeof service?.organizationFor !== 'function') return null;
  const result = await service.organizationFor({ provider_organization_id: providerOrganizationId });
  if (result?.ok !== true) throw new Error('The access provider could not name the Organization');
  const organization = result.value?.organization;
  if (organization === null) return 'none';
  return organization && typeof organization.id === 'string' && ID.test(organization.id) ? organization.id : null;
}

/** POST /api/access-provider/access-events. */
export async function receiveAccessEvent(request: Request, { auth, oidc, names, service, store, now = Date.now, remove = removeAccount }: AccessEventDeps): Promise<Response> {
  const token = await signedFormField(request, 'event_token');
  if ('error' in token) return invalid(token.error);
  // Discovery runs when the instance starts (portal-auth.ts).
  const context = await auth.$context;
  const endpoints = oidcLogoutEndpoints(oidc.discoveryUrl);
  if (!endpoints) return unavailable();
  const verified = await verifyProviderToken(token.value, { issuer: oidc.issuer, clientId: oidc.clientId, endpoints, now: now() });
  if (typeof verified === 'string') return invalid(`The event token is not valid: ${verified}.`);
  if (verified.typ !== ACCESS_EVENT_TOKEN_TYPE) return invalid('The event token is not valid: the token type is not an access event.');
  if (typeof verified.payload.exp !== 'number') return invalid('The event token is not valid: the exp claim is missing.');
  const event = readEvent(verified.payload, names);
  if (typeof event === 'string') return invalid(`The event token is not valid: ${event}.`);
  const jti = text(verified.payload.jti);
  if (!jti) return invalid('The event token is not valid: the jti claim is not valid.');
  let claimed: boolean;
  try { claimed = await claimProviderToken(store, oidc.issuer, jti, now()); } catch { return unavailable(); }
  if (!claimed) return invalid('The event token was used before.');
  try {
    const userId = event.accountId ? (await context.internalAdapter.findAccountByKey({ providerId: oidc.providerId, accountId: event.accountId }))?.userId ?? null : null;
    if (event.kind === 'account_deleted') {
      if (!userId) return answer(200, { accepted: true, deleted: false });
      const removal = await removingProviderDeletedPerson(userId, () => remove({ userId }, 'provider'));
      if (removal.ok) return answer(200, { accepted: true, deleted: true });
      if (removal.code === 'not_found') return answer(200, { accepted: true, deleted: false });
    } else if (event.accountId) {
      // Someone who never signed in here has no kept answer.
      if (userId) await forgetCachedAccess(userId, 'access_changed');
      return answer(200, { accepted: true, dropped: userId ? 1 : 0 });
    } else {
      const orgId = await organizationHere(service, event.organizationId);
      return answer(200, { accepted: true, dropped: orgId === 'none' ? 0 : await forgetOrganizationAccess(orgId) });
    }
  } catch (error) {
    console.error(JSON.stringify({ event: 'access_event_failed', kind: event.kind, error: error instanceof Error ? error.message.slice(0, 200) : 'unknown' }));
  }
  // Let the provider send it again.
  await releaseProviderToken(store, oidc.issuer, jti).catch(() => undefined);
  return unavailable();
}
