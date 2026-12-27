// OAuth 2.0 token revocation (RFC 7009).
//
//   POST /api/mcp/oauth/revoke
//   Content-Type: application/x-www-form-urlencoded
//   token=<access or refresh token>&client_id=<the client it was issued to>
//
// Revoking a token ends the whole connection it belongs to, as RFC 7009 allows:
// its access token and its refresh tokens stop working at once. The Typeroll
// app signs out this way, which ends that device and no other; the person's
// other devices, connections and API tokens stay.
//
// The token is the authorization: only its holder can present it, and only
// together with the client id it was issued to. As the RFC asks, a token that
// is unknown, expired or already revoked answers 200 too, so the answer says
// nothing about a token. An access token lasts an hour; a client that may
// hold an expired one sends its refresh token.

import type { APIRoute } from 'astro';
import { authClientAddress, limitAuthRequest, readAuthBody } from '../../../../lib/auth-request';
import { verifyApiToken, revokeVerifiedConnection } from '../../../../lib/api-keys';
import { verifyToken } from '../../../../lib/mcp-tokens';

export const prerender = false;

const answer = (status: number, body?: unknown) => new Response(body === undefined ? null : JSON.stringify(body), {
  status, headers: { 'Cache-Control': 'no-store', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
});

export const POST: APIRoute = async ({ request, clientAddress }) => {
  const limited = await limitAuthRequest(`mcp-revoke:${authClientAddress(request, clientAddress || 'unknown')}`, 120);
  if (limited) return limited;
  let body: Record<string, unknown>;
  try {
    const raw = await readAuthBody(request);
    body = (request.headers.get('content-type') ?? '').includes('application/json')
      ? JSON.parse(raw) as Record<string, unknown>
      : Object.fromEntries(new URLSearchParams(raw));
  } catch {
    return answer(400, { error: 'invalid_request', error_description: 'Body must be JSON or x-www-form-urlencoded' });
  }
  const token = body?.token, clientId = body?.client_id;
  if (typeof token !== 'string' || !token || typeof clientId !== 'string' || !clientId) {
    return answer(400, { error: 'invalid_request', error_description: 'token and client_id required' });
  }
  // Any audience: the token names its own, and only its connection ends.
  const verified = verifyToken(token);
  if (!verified || verified.clientId !== clientId) return answer(200);
  const live = await verifyApiToken(verified.apiKey);
  if (live) await revokeVerifiedConnection(live);
  return answer(200);
};
