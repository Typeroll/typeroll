// RFC 8414 — Authorization Server Metadata. Tells Claude where to send the
// user for /authorize, where to exchange codes at /token, and that we
// support PKCE + Dynamic Client Registration (RFC 7591) per the MCP auth
// spec (2025-06-18).

import type { APIRoute } from 'astro';

export const prerender = false;

function publicBase(request: Request): string {
  const fromEnv = process.env.PORTAL_PUBLIC_URL?.replace(/\/+$/, '');
  if (fromEnv) return fromEnv;
  return new URL(request.url).origin;
}

export const GET: APIRoute = async ({ request }) => {
  const base = publicBase(request);
  return new Response(
    JSON.stringify({
      issuer: base,
      authorization_endpoint: `${base}/api/mcp/oauth/authorize`,
      token_endpoint: `${base}/api/mcp/oauth/token`,
      registration_endpoint: `${base}/api/mcp/oauth/register`,
      // RFC 7009: revoking a token ends its connection (a device of the Typeroll app signs out this way).
      revocation_endpoint: `${base}/api/mcp/oauth/revoke`,
      revocation_endpoint_auth_methods_supported: ['none'],
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      // build_agent: the Typeroll Build Agent app; its tokens are accepted only by POST /api/build-agents.
      // mobile: the Typeroll app, a built-in client (lib/mobile-app.ts); its tokens are accepted only by /api/v1.
      scopes_supported: ['mcp', 'build_agent', 'mobile'],
      // Public clients use PKCE. DCR validates and signs exact callbacks.
    }),
    {
      status: 200,
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'public, max-age=300',
      },
    },
  );
};
