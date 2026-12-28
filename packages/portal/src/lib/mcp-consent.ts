import { parseClientId, type OAuthScope } from './mcp-tokens';
import { MOBILE_CLIENT_ID, mobileAudience, mobileConsentError, portalOrigin, usesMobileAppLinkPath, usesMobileScheme } from './mobile-app';

function publicBase(request: Request): string {
  return (process.env.PORTAL_PUBLIC_URL || new URL(request.url).origin).replace(/\/+$/, '');
}

export function publicMcpUrl(request: Request): string {
  return `${publicBase(request)}/api/mcp`;
}

/** The audience of `build_agent` tokens: only the build-agent registration endpoint accepts them. */
export function publicBuildAgentUrl(request: Request): string {
  return `${publicBase(request)}/api/build-agents`;
}

/** Whether the request names the Typeroll app, the one built-in client (lib/mobile-app.ts). */
export function isMobileClient(params: URLSearchParams): boolean {
  return params.get('client_id') === MOBILE_CLIENT_ID;
}

/**
 * The requested scope; absent means `mcp`. Null for anything else, including
 * several scopes. `mobile` belongs to the Typeroll app alone: that client gets
 * no other scope, and no other client gets it.
 */
export function requestedScope(params: URLSearchParams): OAuthScope | null {
  if (isMobileClient(params)) return params.get('scope') === 'mobile' ? 'mobile' : null;
  const scope = params.get('scope') || 'mcp';
  return scope === 'mcp' || scope === 'build_agent' ? scope : null;
}

/** The token audience for a consent request's scope. */
export function consentAudience(params: URLSearchParams, request: Request): string {
  const scope = requestedScope(params);
  return scope === 'mobile' ? mobileAudience(request) : scope === 'build_agent' ? publicBuildAgentUrl(request) : publicMcpUrl(request);
}

export function validRedirectUri(value: string, ownOrigin?: string): boolean {
  try {
    const uri = new URL(value);
    if (uri.username || uri.password || uri.hash) return false;
    // Reserved for the Typeroll app, which is not a registered client.
    if (usesMobileScheme(uri.protocol)) return false;
    // So is its https callback (an app link) on this portal's own origin.
    if (ownOrigin && usesMobileAppLinkPath(value, ownOrigin)) return false;
    if (uri.protocol === 'https:') return true;
    if (uri.protocol === 'http:') return ['localhost', '127.0.0.1', '[::1]'].includes(uri.hostname);
    // Native applications must use a reverse-domain private scheme.
    return /^[a-z][a-z0-9+-]*(?:\.[a-z0-9+-]+)+:$/.test(uri.protocol);
  } catch { return false; }
}

/**
 * A build agent receives the Organization's frozen sources and publishes what
 * it builds, so its code must come back to the computer that asked for it:
 * only a loopback HTTP callback with an explicit port (RFC 8252 §7.3).
 */
export function loopbackRedirectUri(value: string): boolean {
  try {
    const uri = new URL(value);
    return uri.protocol === 'http:' && ['127.0.0.1', '[::1]', 'localhost'].includes(uri.hostname) && !!uri.port && !uri.username && !uri.password && !uri.hash;
  } catch { return false; }
}

export function consentError(params: URLSearchParams, request: Request): string | null {
  // The Typeroll app is checked by its own exact rules and never as a registered client.
  if (isMobileClient(params)) return mobileConsentError(params, request);
  const client = parseClientId(params.get('client_id') || '');
  const redirect = params.get('redirect_uri') || '';
  const scope = requestedScope(params);
  if (!client || !validRedirectUri(redirect, portalOrigin(request)) || !client.redirectUris.includes(redirect)) return 'Invalid client or callback address. Restart the connection from your MCP client.';
  if (params.get('code_challenge_method') !== 'S256' || !/^[A-Za-z0-9_-]{43}$/.test(params.get('code_challenge') || '')) return 'This connection requires S256 PKCE. Restart it from your MCP client.';
  if (!scope) return 'Unsupported access scope.';
  if (scope === 'build_agent' && !loopbackRedirectUri(redirect)) return 'A build agent must sign in from the Typeroll Build Agent app on this computer. Restart sign-in from the app.';
  if (params.has('resource') && params.get('resource') !== consentAudience(params, request)) return scope === 'build_agent' ? 'This request targets a different Typeroll server.' : 'This request targets a different MCP server.';
  if ((params.get('state') || '').length > 2048) return 'Invalid connection state.';
  return null;
}
