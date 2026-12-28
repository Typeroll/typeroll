// Signing out with the OpenID Connect sign-in provider.
//
// Two standard flows, both only for the provider configured by OIDC_SIGNIN_*
// (portal-auth.ts), in every sign-in mode:
//
// - RP-Initiated Logout 1.0: when a session that began at the provider signs
//   out of Typeroll, the browser continues to the provider's
//   `end_session_endpoint` (from its discovery document) with `id_token_hint`
//   (the session's ID token), `client_id`, `post_logout_redirect_uri`
//   (`<portal>/login?signed_out=1`) and a `state`, so the person is signed out
//   there, and so of every application that signs in through it. Without that
//   endpoint, sign-out stays local.
// - Back-Channel Logout 1.0: the provider posts a signed `logout_token` to
//   POST /api/auth/backchannel-logout when the person signs out elsewhere.
//   Typeroll ends the matching sessions. A token that names the person and no
//   provider session (`sub` without `sid`: signed out everywhere, password
//   reset, account disabled or deleted there) also signs out the person's
//   devices of the Typeroll app; a token with `sid` ends that one browser
//   session and leaves devices alone. API keys, personal tokens and MCP/OAuth
//   connections stay.
//
// Sessions that begin at the provider record it (`signInProvider`), the ID
// token's `sid`, when it has one (`oidcSid`), so a logout token naming that
// provider session ends exactly those sessions, and the ID token itself,
// encrypted with the auth secret (`oidcIdToken`), for `id_token_hint`. None of
// them is returned to the browser; the ID token leaves the server only in the
// sign-out redirect to the provider that issued it.
//
// Imports no runtime code of portal-auth.ts, which uses this module.

import { readAuthBody } from '../auth-request';
import { fallBack, ignoreError, logSkipped } from '../runtime/error-log';
import { createHash, randomBytes } from 'node:crypto';
import { symmetricDecrypt, symmetricEncrypt, type SecretConfig } from 'better-auth/crypto';
import { decodeJwt, errors as joseErrors, jwtVerify, type JWTVerifyGetKey } from 'jose';
import { TTL_FIELD, type ReadWriteStore } from '../datastore';
import { PORTAL_AUTH_PREFIX } from './constants';
import type { OidcSignInConfig, PortalAuth } from './portal-auth';

export const BACKCHANNEL_LOGOUT_PATH = '/api/auth/backchannel-logout';
export const BACKCHANNEL_LOGOUT_EVENT = 'http://schemas.openid.net/event/backchannel-logout';
/** Where the provider returns the browser after signing out (register it as a post-logout redirect URI). */
export const SIGNED_OUT_PATH = '/login?signed_out=1';
/** A logout token older than this (by `iat`) is refused. */
export const LOGOUT_TOKEN_MAX_AGE_S = 300;
const CLOCK_TOLERANCE_S = 60;
const MAX_LOGOUT_REQUEST_BYTES = 16 * 1024;
const MAX_CLAIM_LENGTH = 512;
/** A longer ID token is not kept: sign-out then sends no id_token_hint. */
export const MAX_ID_TOKEN_HINT_LENGTH = 8 * 1024;

/** What the provider's discovery document says about signing out, kept by the sign-in plugin. */
export interface OidcLogoutEndpoints {
  /** `end_session_endpoint`, or null when the provider has none (sign-out stays local). */
  endSessionUrl: string | null;
  /** The provider's keys (`jwks_uri`) and signature algorithms, as for its ID tokens. */
  jwks: JWTVerifyGetKey;
  algorithms: string[];
}

const discovered = new Map<string, OidcLogoutEndpoints>();

/** Kept from every discovery document that passed checkOidcDiscovery (portal-auth.ts). */
export function rememberOidcLogoutEndpoints(discoveryUrl: string, endpoints: OidcLogoutEndpoints): void {
  discovered.set(discoveryUrl, endpoints);
}

export function oidcLogoutEndpoints(discoveryUrl: string): OidcLogoutEndpoints | null {
  return discovered.get(discoveryUrl) ?? null;
}

/** The provider's `end_session_endpoint` with the RP-Initiated Logout parameters. */
export function endSessionUrl(
  endpoint: string,
  { clientId, origin, state, idTokenHint = null }: { clientId: string; origin: string; state: string; idTokenHint?: string | null },
): string {
  const url = new URL(endpoint);
  if (idTokenHint) url.searchParams.set('id_token_hint', idTokenHint);
  url.searchParams.set('client_id', clientId);
  url.searchParams.set('post_logout_redirect_uri', new URL(SIGNED_OUT_PATH, origin).toString());
  url.searchParams.set('state', state);
  return url.toString();
}

/** The session that has just signed out: the provider it began at and its sealed ID token (sealIdToken). */
export interface EndedSession {
  signInProvider: string | null;
  oidcIdToken?: string | null;
}

/**
 * Where sign-out continues for a session that began at the configured provider: its
 * `end_session_endpoint` with id_token_hint (when the session kept an ID token that provider issued to
 * this client), client_id, post_logout_redirect_uri and a fresh state; null for another session, without
 * that endpoint, or before the provider could be discovered (sign-out stays local). The `state` comes back
 * to /login?signed_out=1, which acts on nothing, so it is not kept.
 */
export async function providerSignOutUrl(
  ended: EndedSession | null | undefined,
  { auth, oidc, state = randomBytes(16).toString('base64url') }: { auth: PortalAuth | null; oidc: OidcSignInConfig | null; state?: string },
): Promise<string | null> {
  if (!auth || !oidc || !ended?.signInProvider || ended.signInProvider !== oidc.providerId) return null;
  // Discovery runs when the instance starts (portal-auth.ts).
  const context = await auth.$context;
  const endpoint = oidcLogoutEndpoints(oidc.discoveryUrl)?.endSessionUrl;
  if (!endpoint) return null;
  const idToken = await openIdToken(context.secretConfig, ended.oidcIdToken);
  return endSessionUrl(endpoint, {
    clientId: oidc.clientId,
    origin: String(auth.options.baseURL),
    state,
    idTokenHint: idToken && issuedTo(idToken, oidc) ? idToken : null,
  });
}

/** The ID token of a sign-in, encrypted with the auth secret for the session row; null when there is none or it is too long. */
export async function sealIdToken(secret: string | SecretConfig, idToken: unknown): Promise<string | null> {
  if (typeof idToken !== 'string' || !idToken || idToken.length > MAX_ID_TOKEN_HINT_LENGTH) return null;
  return symmetricEncrypt({ key: secret, data: idToken });
}

/** A sealed ID token back in the clear; null without one, or when it cannot be decrypted (a replaced secret). */
export async function openIdToken(secret: string | SecretConfig, sealed: unknown): Promise<string | null> {
  if (typeof sealed !== 'string' || !sealed) return null;
  try {
    const idToken = await symmetricDecrypt({ key: secret, data: sealed });
    return idToken && idToken.length <= MAX_ID_TOKEN_HINT_LENGTH ? idToken : null;
  } catch (error) {
    logSkipped('oidc-logout/openIdToken/symmetricDecrypt', error);
    return null;
  }
}

/** Whether an ID token names the configured provider as issuer and this client as audience, so it may go back to it. */
function issuedTo(idToken: string, oidc: Pick<OidcSignInConfig, 'issuer' | 'clientId'>): boolean {
  try {
    const { iss, aud } = decodeJwt(idToken);
    return iss === oidc.issuer && (aud === oidc.clientId || (Array.isArray(aud) && aud.includes(oidc.clientId)));
  } catch {
    return false;
  }
}

/**
 * The provider's session id (`sid`) of a sign-in, read from the ID token the sign-in plugin has just
 * verified; null without one.
 */
export function idTokenSessionId(idToken: unknown): string | null {
  if (typeof idToken !== 'string') return null;
  try {
    const sid = decodeJwt(idToken).sid;
    return typeof sid === 'string' && sid && sid.length <= MAX_CLAIM_LENGTH ? sid : null;
  } catch {
    return null;
  }
}

export interface LogoutClaims {
  sub: string | null;
  sid: string | null;
  jti: string;
  /**
   * The token carries the installation's app parameter (OIDC_SIGNIN_APP_PARAM) as a top-level claim with
   * exactly the configured value: the provider ended a session it had labelled as the Typeroll app's.
   * Always false without the setting.
   */
  appSession: boolean;
}

/**
 * A token the provider signed for this client, with its type, or why it is refused: a signature by the provider's
 * keys with one of its ID token algorithms, `iss`, `aud`, `iat` (at most LOGOUT_TOKEN_MAX_AGE_S old) and `jti`;
 * `exp` when present. The caller checks the type and the event: an ID token passes this check too.
 */
export async function verifyProviderToken(
  token: string,
  { issuer, clientId, endpoints, now = Date.now() }: { issuer: string; clientId: string; endpoints: OidcLogoutEndpoints; now?: number },
): Promise<{ payload: Record<string, unknown>; typ: unknown } | string> {
  try {
    const verified = await jwtVerify(token, endpoints.jwks, {
      issuer,
      audience: clientId,
      algorithms: endpoints.algorithms,
      maxTokenAge: LOGOUT_TOKEN_MAX_AGE_S,
      clockTolerance: CLOCK_TOLERANCE_S,
      requiredClaims: ['iat', 'jti'],
      currentDate: new Date(now),
    });
    return { payload: verified.payload, typ: verified.protectedHeader.typ };
  } catch (error) {
    if (error instanceof joseErrors.JWTExpired) return 'the token has expired';
    if (error instanceof joseErrors.JWTClaimValidationFailed) return `the ${error.claim} claim is not valid`;
    return 'the token is not signed by the provider';
  }
}

/** The one value of `field` in a small urlencoded POST, or why it cannot be read. */
export async function signedFormField(request: Request, field: string): Promise<{ value: string } | { error: string }> {
  if (!/^application\/x-www-form-urlencoded\b/i.test(request.headers.get('content-type') ?? '')) return { error: `Send ${field} as application/x-www-form-urlencoded.` };
  if (Number(request.headers.get('content-length') ?? 0) > MAX_LOGOUT_REQUEST_BYTES) return { error: 'The request is too large.' };
  let values: string[];
  try {
    // Read with a byte cap: a body without Content-Length is never taken in whole first.
    values = new URLSearchParams(await readAuthBody(request, MAX_LOGOUT_REQUEST_BYTES)).getAll(field);
  } catch (error) {
    return { error: error instanceof Error && /too large/i.test(error.message) ? 'The request is too large.' : 'The request could not be read.' };
  }
  return values.length === 1 && values[0] ? { value: values[0] } : { error: `Send exactly one ${field}.` };
}

/**
 * A verified logout token's claims, or why it is refused. Required: a signature by the provider's keys with
 * one of its ID token algorithms, `iss` (the configured issuer), `aud` (the client id), `iat` (at most
 * LOGOUT_TOKEN_MAX_AGE_S old), `jti`, `events` with the back-channel logout event, and `sub` or `sid` (or
 * both). `exp` is checked when present. A `nonce` is refused, so an ID token is never one.
 */
export async function verifyLogoutToken(
  token: string,
  { issuer, clientId, endpoints, now = Date.now(), appParam }: { issuer: string; clientId: string; endpoints: OidcLogoutEndpoints; now?: number; appParam?: { name: string; value: string } },
): Promise<LogoutClaims | string> {
  const verified = await verifyProviderToken(token, { issuer, clientId, endpoints, now });
  if (typeof verified === 'string') return verified;
  const { payload, typ } = verified;
  // Explicit typing (Back-Channel Logout 1.0, 2.4) when the provider sets one.
  if (typ !== undefined && !['jwt', 'logout+jwt', 'application/logout+jwt'].includes(String(typ).toLowerCase())) return 'the token type is not a logout token';
  const events = payload.events as Record<string, unknown> | undefined;
  const event = events && typeof events === 'object' && !Array.isArray(events) ? events[BACKCHANNEL_LOGOUT_EVENT] : undefined;
  if (!event || typeof event !== 'object' || Array.isArray(event)) return 'the events claim has no back-channel logout event';
  if ('nonce' in payload) return 'a logout token has no nonce';
  const text = (value: unknown) => typeof value === 'string' && value && value.length <= MAX_CLAIM_LENGTH ? value : null;
  const jti = text(payload.jti);
  if (!jti) return 'the jti claim is not valid';
  const sub = text(payload.sub);
  const sid = text(payload.sid);
  if (('sub' in payload && !sub) || ('sid' in payload && !sid)) return 'the sub or sid claim is not valid';
  if (!sub && !sid) return 'the token names neither sub nor sid';
  // Read from the verified payload only, own property, a string equal to the configured value.
  const appSession = !!appParam && Object.hasOwn(payload, appParam.name) && payload[appParam.name] === appParam.value;
  return { sub, sid, jti, appSession };
}

/**
 * Signs out every device of the Typeroll app of a person (lib/api-keys.ts revokeMobileDevices).
 * Passed in by the route, since this module imports nothing that imports portal-auth.ts.
 */
export type RevokeProviderDevices = (userId: string, only?: { oidcSid: string }) => Promise<unknown>;

type BackchannelDeps = {
  auth: PortalAuth;
  oidc: OidcSignInConfig;
  store: () => ReadWriteStore;
  now?: () => number;
  revokeDevices?: RevokeProviderDevices;
};

const answer = (status: 200 | 400, body?: { error: string; error_description: string }) =>
  new Response(body ? JSON.stringify(body) : null, {
    status,
    headers: { 'Cache-Control': 'no-store', ...(body ? { 'Content-Type': 'application/json' } : {}) },
  });
const invalid = (description: string) => answer(400, { error: 'invalid_request', error_description: description });

/**
 * POST /api/auth/backchannel-logout (Back-Channel Logout 1.0): verify the provider's logout token, refuse a
 * token seen before (`jti`), and end the sessions it names, with the devices of the Typeroll app signed in
 * through them. 200 when done (also when nothing matched), 400 otherwise; nothing else ends.
 */
export async function receiveBackchannelLogout(request: Request, { auth, oidc, store, now = Date.now, revokeDevices }: BackchannelDeps): Promise<Response> {
  const token = await signedFormField(request, 'logout_token');
  if ('error' in token) return invalid(token.error);
  // Discovery runs when the instance starts (portal-auth.ts).
  const context = await auth.$context;
  const endpoints = oidcLogoutEndpoints(oidc.discoveryUrl);
  if (!endpoints) return invalid('The provider\'s keys are not available right now.');
  const claims = await verifyLogoutToken(token.value, { issuer: oidc.issuer, clientId: oidc.clientId, endpoints, now: now(), appParam: oidc.appParam });
  if (typeof claims === 'string') return invalid(`The logout token is not valid: ${claims}.`);
  const seen = await claimLogoutToken(store, oidc.issuer, claims.jti, now()).catch(fallBack('oidc-logout/receiveBackchannelLogout/claimLogoutToken', null));
  if (seen === null) return invalid('The logout token cannot be recorded right now.');
  if (!seen) return invalid('The logout token was used before.');
  try {
    await endProviderSessions(context, oidc.providerId, claims, revokeDevices);
  } catch (error) {
    // Let the provider send it again.
    await store().deleteDoc(logoutTokenPath(oidc.issuer, claims.jti)).catch(ignoreError('oidc-logout/receiveBackchannelLogout/deleteDoc'));
    console.error(JSON.stringify({ event: 'backchannel_logout_failed', error: error instanceof Error ? error.message.slice(0, 200) : 'unknown' }));
    return invalid('The sessions could not be ended right now.');
  }
  return answer(200);
}

const logoutTokenPath = (issuer: string, jti: string) =>
  `${PORTAL_AUTH_PREFIX}_logout_token/${createHash('sha256').update(`${issuer}\u0000${jti}`).digest('hex')}`;

/**
 * A token of the provider that may act once (a logout token, an account event): true when its `jti` is new
 * (and is now recorded until any token carrying it is too old), false for a replay.
 */
export const claimProviderToken = (store: () => ReadWriteStore, issuer: string, jti: string, now: number): Promise<boolean> => claimLogoutToken(store, issuer, jti, now);
/** Forget a claimed `jti`, so the provider can send the token again after a failure. */
export const releaseProviderToken = (store: () => ReadWriteStore, issuer: string, jti: string): Promise<unknown> => store().deleteDoc(logoutTokenPath(issuer, jti));

/** True when this `jti` is new (and is now recorded until any token carrying it is too old), false for a replay. */
async function claimLogoutToken(store: () => ReadWriteStore, issuer: string, jti: string, now: number): Promise<boolean> {
  const expires = now + (LOGOUT_TOKEN_MAX_AGE_S + 2 * CLOCK_TOLERANCE_S) * 1000;
  return store().compareAndReplaceDoc(logoutTokenPath(issuer, jti), null, { received_at: new Date(now).toISOString(), [TTL_FIELD]: expires });
}

type AuthContext = Awaited<PortalAuth['$context']>;
type SessionRow = { token: string; userId: string; signInProvider?: string | null; oidcSid?: string | null };

/**
 * End the sessions a logout token names. With `sid`: the sessions that began in that provider session (and
 * belong to `sub`'s person, when it names one). With `sub` alone: every session of the person whose provider
 * account is `sub`. With a `sid` no session recorded and `sub`: only that person's sessions that recorded no
 * provider session, since any of them may have begun in it. A session that recorded another provider session
 * stays: signing out in one browser starts at Typeroll, which deletes that browser's session before the
 * provider's logout token names it, so the person's other devices are not signed out.
 *
 * Devices of the Typeroll app (`revokeDevices`) stay signed in until they are revoked:
 * - a token with `sub` and no `sid`, which a provider sends when the person is signed out everywhere, signs
 *   out every device of the person;
 * - a token with `sid` that the provider marked as an app session (`appSession`, the installation's
 *   OIDC_SIGNIN_APP_PARAM as a claim) and `sub` signs out the person's devices that were approved in that
 *   provider session. The `sid` is on the device itself, so this works when the approving browser session is
 *   already gone. `sub` is required: without it no device is touched;
 * - any other token with `sid` is one browser signing out and never touches a device.
 * Devices go first: a failure then leaves sessions the provider's retry still finds.
 */
export async function endProviderSessions(context: AuthContext, providerId: string, { sub, sid, appSession }: Pick<LogoutClaims, 'sub' | 'sid'> & { appSession?: boolean }, revokeDevices?: RevokeProviderDevices): Promise<void> {
  const userId = sub ? (await context.internalAdapter.findAccountByKey({ providerId, accountId: sub }))?.userId ?? null : null;
  if (sid) {
    if (appSession && userId && revokeDevices) await revokeDevices(userId, { oidcSid: sid });
    const rows = (await context.adapter.findMany<SessionRow>({ model: 'session', where: [{ field: 'oidcSid', value: sid }] }))
      .filter(row => row.signInProvider === providerId && (!sub || row.userId === userId));
    const tokens = rows.map(row => row.token);
    if (tokens.length) return context.internalAdapter.deleteSessions(tokens);
    if (!userId) return;
    const unrecorded = (await context.adapter.findMany<SessionRow>({ model: 'session', where: [{ field: 'userId', value: userId }] }))
      .filter(row => !row.oidcSid && (!row.signInProvider || row.signInProvider === providerId)).map(row => row.token);
    if (unrecorded.length) await context.internalAdapter.deleteSessions(unrecorded);
    return;
  }
  if (!userId) return;
  if (revokeDevices) await revokeDevices(userId);
  await context.internalAdapter.deleteUserSessions(userId);
}
