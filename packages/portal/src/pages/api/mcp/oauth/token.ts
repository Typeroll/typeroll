import { authClientAddress, limitAuthRequest, readAuthBody } from '../../../../lib/auth-request';
// OAuth 2.1 /token endpoint for the MCP shim.
//
// Two grant types supported:
//   - authorization_code: exchange a code (from /authorize → /complete) for
//     an access_token + refresh_token. Verifies PKCE code_verifier matches
//     the original code_challenge, and that redirect_uri matches what was
//     used at /authorize.
//   - refresh_token: re-issue an access_token from a still-valid refresh
//     token. Re-runs verifyApiToken on the embedded api_key so a revoked
//     key invalidates the refresh chain. Each refresh token is single-use;
//     the one just rotated is accepted again for a short time and returns
//     the same successor (lib/mcp-tokens.ts).
//
// Every token is bound to the registered client_id.
//
// The Typeroll app (lib/mobile-app.ts) uses the same two grants with its own
// client id, scope and audience: its tokens are accepted by the REST API and
// never by the MCP endpoint, and an MCP token is never refreshed into one.

import crypto from 'node:crypto';
import type { APIRoute } from 'astro';
import { verifyApiToken, revokeVerifiedConnection, activateMobileDevice } from '../../../../lib/api-keys';
import { MAX_ACTIVE_DEVICES, MOBILE_CLIENT_ID, MOBILE_SCOPE, mobileAudience } from '../../../../lib/mobile-app';
import { issueToken, verifyToken, exchangeAuthorizationGrant, newTokenId, startRefreshChain, advanceRefreshChain } from '../../../../lib/mcp-tokens';
import { publicBuildAgentUrl } from '../../../../lib/mcp-consent';

export const prerender = false;

function publicMcpUrl(request: Request): string {
  const fromEnv = process.env.PORTAL_PUBLIC_URL?.replace(/\/+$/, '');
  if (fromEnv) return `${fromEnv}/api/mcp`;
  return `${new URL(request.url).origin}/api/mcp`;
}

function err(code: string, description: string, status = 400): Response {
  return new Response(JSON.stringify({ error: code, error_description: description }), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

const MOBILE_SIGNED_OUT = 'This device is signed out, or its account no longer has access. Sign in again in the Typeroll app.';

/** An access token and the next refresh token of a device; `device` names it after the first exchange. */
function mobileTokens(apiKey: string, audience: string, refreshJti: string, device?: { id: string; name: string }): Response {
  const access = issueToken({ apiKey, audience, kind: 'access', clientId: MOBILE_CLIENT_ID, scope: MOBILE_SCOPE });
  const refresh = issueToken({ apiKey, audience, kind: 'refresh', clientId: MOBILE_CLIENT_ID, scope: MOBILE_SCOPE, jti: refreshJti });
  return new Response(JSON.stringify({ token_type: 'Bearer', access_token: access.token, expires_in: access.expiresIn, refresh_token: refresh.token, scope: MOBILE_SCOPE,
    ...(device ? { device } : {}) }), { status: 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
}

// Rate limits, per minute.
//
// A refresh token that this server signed is counted per connection, so the people who share an address (a
// phone carrier's or an office's) cannot use up each other's budget. An app refreshes about once an hour and
// repeats a refresh whose answer it lost; REFRESH_PER_CONNECTION leaves room for that and for several
// processes of one app starting together, while a loop on one device stops after ten.
//
// REFRESH_PER_ADDRESS is only a ceiling on work per address: at one refresh an hour per device, twenty a
// second is far more than the devices behind one address need, and still bounds what one sender can ask for.
//
// Everything else (a code exchange, an unknown grant, a body that cannot be read, a refresh token this
// server did not sign) is guessing or a new sign-in, and keeps the earlier limit per address.
const OTHER_PER_ADDRESS = 120;
const REFRESH_PER_ADDRESS = 1200;
const REFRESH_PER_CONNECTION = 10;

/** The connection of a refresh token this server signed, as a hash; null for anything else. */
function refreshConnection(body: Record<string, string> | null): string | null {
  if (body?.grant_type !== 'refresh_token' || typeof body.refresh_token !== 'string') return null;
  const signed = verifyToken(body.refresh_token);
  return signed?.kind === 'refresh' ? crypto.createHash('sha256').update(signed.apiKey).digest('hex') : null;
}

async function readBody(request: Request): Promise<Record<string, string> | null> {
  // RFC 6749 §3.2: token endpoint accepts application/x-www-form-urlencoded.
  // We tolerate JSON too because some MCP clients send that even though
  // the spec calls for form-encoded.
  const ctype = request.headers.get('content-type') ?? '';
  try {
    if (ctype.includes('application/json')) return JSON.parse(await readAuthBody(request)) as Record<string, string>;
    const body: Record<string, string> = {};
    new URLSearchParams(await readAuthBody(request)).forEach((v, k) => { body[k] = String(v); });
    return body;
  } catch { return null; }
}

export const POST: APIRoute = async ({ request, clientAddress }) => {
  // The body (at most 64 KB) is read first, because the grant decides which budget the request spends.
  const read = await readBody(request);
  const body = read && typeof read === 'object' && Object.values(read).every(v => typeof v === 'string') ? read : null;
  const address = authClientAddress(request, clientAddress || 'unknown');
  const connection = refreshConnection(body);
  const limited = connection
    ? await limitAuthRequest(`mcp-token-refresh:${address}`, REFRESH_PER_ADDRESS) ?? await limitAuthRequest(`mcp-token-connection:${connection}`, REFRESH_PER_CONNECTION)
    : await limitAuthRequest(`mcp-token:${address}`, OTHER_PER_ADDRESS);
  if (limited) return limited;
  if (!read) return err('invalid_request', 'Body must be JSON or x-www-form-urlencoded');

  if (!body) return err('invalid_request', 'Expected string form fields');
  const grant = body.grant_type;
  const audience = publicMcpUrl(request);
  // A build-agent grant has its own audience; refresh tokens exist only for MCP.
  const agentAudience = publicBuildAgentUrl(request);
  // The Typeroll app's tokens are for the REST API.
  const appAudience = mobileAudience(request);
  const mobileClient = body.client_id === MOBILE_CLIENT_ID;
  if (body.resource && body.resource !== (mobileClient ? appAudience : audience) && !(grant === 'authorization_code' && !mobileClient && body.resource === agentAudience)) return err('invalid_target', 'Resource does not match this server');

  if (grant === 'authorization_code') {
    const code = body.code;
    const codeVerifier = body.code_verifier;
    const redirectUri = body.redirect_uri;
    const clientId = body.client_id;
    if (!code || !codeVerifier || !redirectUri || !clientId) {
      return err('invalid_request', 'code, code_verifier, redirect_uri, client_id required');
    }
    const exchanged = await exchangeAuthorizationGrant({ code, audiences: mobileClient ? [appAudience] : [audience, agentAudience], resource: body.resource || undefined, codeVerifier, redirectUri, clientId });
    if (!exchanged) return err('invalid_grant', 'Code is invalid, expired, already used, or does not match the request');
    const apiKey = exchanged.apiKey;
    // The app's client gets the app's scope and nothing else gets it.
    if (mobileClient !== (exchanged.scope === MOBILE_SCOPE)) return err('invalid_grant', 'Code is invalid, expired, already used, or does not match the request');
    if (exchanged.scope === MOBILE_SCOPE) {
      const live = await verifyApiToken(apiKey);
      // The approval made a device of this person; the exchange signs it in and ends its earlier sign-in.
      const device = live?.personalUserId && live.mobileApp ? await activateMobileDevice(live.personalUserId, live.prefix, MAX_ACTIVE_DEVICES) : null;
      if (!live || !device) {
        if (live) await revokeVerifiedConnection(live);
        return err('invalid_grant', MOBILE_SIGNED_OUT);
      }
      const jti = newTokenId();
      await startRefreshChain(live.prefix, clientId, jti);
      return mobileTokens(apiKey, appAudience, jti, { id: live.prefix, name: device.name });
    }
    if (exchanged.scope === 'build_agent') {
      // One short access token, accepted only by POST /api/build-agents to register the agent.
      const live = await verifyApiToken(apiKey);
      if (!live?.personalUserId) return err('invalid_grant', 'This sign-in was revoked, or its account no longer has access. Sign in again from the Typeroll Build Agent app.');
      const access = issueToken({ apiKey, audience: agentAudience, kind: 'access', clientId, scope: 'build_agent', target: exchanged.target });
      // The approved target tells the app what it registers; it is not a credential.
      return new Response(JSON.stringify({ token_type: 'Bearer', access_token: access.token, expires_in: access.expiresIn, scope: 'build_agent',
        org_id: exchanged.target!.org_id, site_id: exchanged.target!.site_id }),
        { status: 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
    }
    // Re-validate the api_key so a key revoked between consent and token
    // exchange can't slip through.
    const live = await verifyApiToken(apiKey);
    if (!live) {
      return err('invalid_grant', 'This Typeroll connection was revoked, or its account no longer has access. Reconnect Typeroll in your assistant’s connector settings.');
    }
    const access = issueToken({ apiKey, audience, kind: 'access', clientId });
    const jti = newTokenId();
    const refresh = issueToken({ apiKey, audience, kind: 'refresh', clientId, jti });
    await startRefreshChain(live.prefix, clientId, jti);
    return new Response(
      JSON.stringify({
        token_type: 'Bearer',
        access_token: access.token,
        expires_in: access.expiresIn,
        refresh_token: refresh.token,
        scope: 'mcp',
      }),
      { status: 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } },
    );
  }

  if (grant === 'refresh_token') {
    const refreshToken = body.refresh_token;
    if (!refreshToken) return err('invalid_request', 'refresh_token required');
    if (mobileClient) {
      const verified = verifyToken(refreshToken, appAudience);
      if (!verified || verified.kind !== 'refresh' || verified.scope !== MOBILE_SCOPE || verified.clientId !== MOBILE_CLIENT_ID) return err('invalid_grant', MOBILE_SIGNED_OUT);
      const live = await verifyApiToken(verified.apiKey);
      if (!live?.personalUserId || !live.mobileApp) return err('invalid_grant', MOBILE_SIGNED_OUT);
      const successor = await advanceRefreshChain(verified, live.prefix, newTokenId());
      if (!successor) {
        await revokeVerifiedConnection(live);
        return err('invalid_grant', 'This refresh token was used twice, so Typeroll signed this device out to protect it. Sign in again in the Typeroll app.');
      }
      return mobileTokens(verified.apiKey, appAudience, successor);
    }
    const verified = verifyToken(refreshToken, audience);
    if (!verified || verified.kind !== 'refresh' || (verified.scope ?? 'mcp') !== 'mcp') {
      return err('invalid_grant', 'This Typeroll connection has expired or its refresh token is invalid. Reconnect Typeroll in your assistant’s connector settings.');
    }
    if (body.client_id !== verified.clientId) return err('invalid_grant', 'Client does not match this connection');
    const live = await verifyApiToken(verified.apiKey);
    // A device of the Typeroll app is refreshed only as the app's client, above.
    if (live?.mobileApp) return err('invalid_grant', 'This Typeroll connection has expired or its refresh token is invalid. Reconnect Typeroll in your assistant’s connector settings.');
    if (!live) {
      return err('invalid_grant', 'This Typeroll connection was revoked, or its account no longer has access. Reconnect Typeroll in your assistant’s connector settings.');
    }
    const successor = await advanceRefreshChain(verified, live.prefix, newTokenId());
    if (!successor) {
      await revokeVerifiedConnection(live);
      return err('invalid_grant', 'This refresh token was used twice, so Typeroll revoked the connection to protect it. Reconnect Typeroll in your assistant’s connector settings.');
    }
    const access = issueToken({ apiKey: verified.apiKey, audience, kind: 'access', clientId: verified.clientId });
    const refresh = issueToken({ apiKey: verified.apiKey, audience, kind: 'refresh', clientId: verified.clientId, jti: successor });
    return new Response(
      JSON.stringify({
        token_type: 'Bearer',
        access_token: access.token,
        expires_in: access.expiresIn,
        refresh_token: refresh.token,
        scope: 'mcp',
      }),
      { status: 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } },
    );
  }

  return err('unsupported_grant_type', `Unsupported grant_type: ${grant ?? '(missing)'}`);
};
