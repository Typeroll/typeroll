// The identity provider says that a person deleted their account there.
//
// With provider-only sign-in (../identity/provider-only.ts) the account is
// the provider's: Typeroll has no page to delete it. A person who deletes
// their account at the provider must not leave a copy here that still has
// sessions, devices of the Typeroll app, tokens and a name, so the provider
// reports it:
//
//   POST /api/access-provider/account-events
//   Content-Type: application/x-www-form-urlencoded
//   request_token=<JWT>
//
// The token is signed by the OpenID Connect sign-in provider with the keys of
// its ID tokens and verified like its other request tokens
// (./organization-sites.ts): `iss`, `aud` (Typeroll's client id), `iat` (at
// most five minutes old), `jti`, the header `typ` REQUEST_TOKEN_TYPE, and
// `events` with ACCOUNT_DELETED_EVENT: `{ "sub": "<the person's subject>" }`,
// the `sub` of their ID tokens. A token acts once (`jti`).
//
// Typeroll then removes the person's account as lib/account-deletion.ts
// describes: credentials, devices and sessions end, what Core still stores
// about their memberships goes, and the account is deleted. Who belongs to an
// Organization is the provider's to decide, so nothing is refused for a last
// owner. The answer is 200 `{ "deleted": true }`, or `{ "deleted": false }`
// when no account here has that subject (also for a repeated event), 400 for a
// request that is not such a token, and 503 when it could not be completed:
// send a new token then.

import { removeAccount } from '../account-deletion';
import type { ReadWriteStore } from '../datastore';
import { claimProviderToken, oidcLogoutEndpoints, releaseProviderToken, signedFormField, verifyProviderToken } from '../identity/oidc-logout';
import type { OidcSignInConfig, PortalAuth } from '../identity/portal-auth';
import { REQUEST_TOKEN_TYPE } from './organization-sites';

export const ACCOUNT_DELETED_EVENT = 'urn:typeroll:event:account-deleted';
const MAX_SUBJECT = 512;

const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), {
  status, headers: { 'Cache-Control': 'no-store', 'Content-Type': 'application/json', ...(status === 503 ? { 'Retry-After': '5' } : {}) },
});
const invalid = (description: string) => answer(400, { error: description, code: 'invalid_request' });
const unavailable = () => answer(503, { error: 'The account cannot be removed right now.', code: 'account_event_unavailable' });

/** The subject the event names, or null. */
function readEvent(payload: Record<string, unknown>): string | null {
  const events = payload.events as Record<string, unknown> | null | undefined;
  const event = events && typeof events === 'object' && !Array.isArray(events) ? events[ACCOUNT_DELETED_EVENT] as { sub?: unknown } | null | undefined : null;
  return event && typeof event === 'object' && typeof event.sub === 'string' && event.sub && event.sub.length <= MAX_SUBJECT ? event.sub : null;
}

/** POST /api/access-provider/account-events. */
export async function receiveAccountEvent(
  request: Request,
  { auth, oidc, store, now = Date.now, remove = removeAccount }: { auth: PortalAuth; oidc: OidcSignInConfig; store: () => ReadWriteStore; now?: () => number; remove?: typeof removeAccount },
): Promise<Response> {
  const token = await signedFormField(request, 'request_token');
  if ('error' in token) return invalid(token.error);
  // Discovery runs when the instance starts (portal-auth.ts).
  const context = await auth.$context;
  const endpoints = oidcLogoutEndpoints(oidc.discoveryUrl);
  if (!endpoints) return unavailable();
  const verified = await verifyProviderToken(token.value, { issuer: oidc.issuer, clientId: oidc.clientId, endpoints, now: now() });
  if (typeof verified === 'string') return invalid(`The request token is not valid: ${verified}.`);
  if (verified.typ !== REQUEST_TOKEN_TYPE) return invalid('The request token is not valid: the token type is not a provider request.');
  const subject = readEvent(verified.payload);
  if (!subject) return invalid('The request token is not valid: the events claim names no deleted account.');
  const jti = typeof verified.payload.jti === 'string' && verified.payload.jti.length <= MAX_SUBJECT ? verified.payload.jti : null;
  if (!jti) return invalid('The request token is not valid: the jti claim is not valid.');
  let claimed: boolean;
  try { claimed = await claimProviderToken(store, oidc.issuer, jti, now()); } catch { return unavailable(); }
  if (!claimed) return invalid('The request token was used before.');
  try {
    const account = await context.internalAdapter.findAccountByKey({ providerId: oidc.providerId, accountId: subject });
    if (!account?.userId) return answer(200, { deleted: false });
    const removal = await remove({ userId: account.userId }, 'provider');
    if (removal.ok) return answer(200, { deleted: true });
    if (removal.code === 'not_found') return answer(200, { deleted: false });
  } catch (error) {
    console.error(JSON.stringify({ event: 'account_event_failed', error: error instanceof Error ? error.message.slice(0, 200) : 'unknown' }));
  }
  // Let the provider report it again.
  await releaseProviderToken(store, oidc.issuer, jti).catch(() => undefined);
  return unavailable();
}
