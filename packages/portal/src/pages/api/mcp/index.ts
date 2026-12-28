// Hosted MCP endpoint with Streamable HTTP transport.
// Accepts manual API keys and encrypted OAuth access tokens. Personal OAuth
// grants resolve live permissions and require a signed, explicit site context;
// legacy keys retain their fixed site or organization scope.

import type { APIRoute } from 'astro';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { buildServer, serverInfo } from '@typeroll/mcp-server/server';
import { TyperollClient } from '@typeroll/mcp-server/client';
import { verifyApiToken } from '../../../lib/api-keys';
import { rateLimit } from '../../../lib/rate-limit';
import { verifyToken } from '../../../lib/mcp-tokens';
import { resolvePersonalSite } from '../../../lib/personal-site-access';
import { personalToolAccess } from '../../../lib/personal-tool-access';
import { issueSiteContext, verifySiteContext } from '../../../lib/mcp-site-context';
import { resolveRequestedVersion } from '../../../lib/access';
import { listAllowedSites } from '../../../lib/api-auth';
import { logMcpErrors } from '../../../lib/mcp-error-log';
import { portalFetch } from '../../../lib/runtime/loopback';

export const prerender = false;

function bearer(request: Request): string | null {
  const h = request.headers.get('authorization') ?? '';
  if (!h.toLowerCase().startsWith('bearer ')) return null;
  return h.slice(7).trim() || null;
}

/**
 * Resolve "what API key does this Authorization header carry" — accepting
 * either a raw typeroll_live_ key or an encrypted OAuth access token. The two paths
 * converge on a single api_key string we feed to verifyApiToken().
 */
function resolveApiKey(rawToken: string, audience: string): string | null {
  if (rawToken.startsWith('typeroll_live_')) return rawToken;
  const verified = verifyToken(rawToken, audience);
  if (!verified) return null;
  // Only MCP access tokens; a build-agent token has another audience and scope.
  if (verified.kind !== 'access' || (verified.scope ?? 'mcp') !== 'mcp') return null;
  return verified.apiKey;
}

function publicBase(request: Request): string {
  return process.env.PORTAL_PUBLIC_URL?.replace(/\/+$/, '') || new URL(request.url).origin;
}

function publicMcpUrl(request: Request): string {
  return `${publicBase(request)}/api/mcp`;
}

function unauthorized(request: Request): Response {
  // The WWW-Authenticate header points the client at the OAuth flow; RFC 9728
  // requires an absolute metadata URL.
  const metadata = `${publicBase(request)}/.well-known/oauth-protected-resource`;
  return new Response(JSON.stringify({ error: 'unauthorized' }), {
    status: 401,
    headers: {
      'Content-Type': 'application/json',
      'WWW-Authenticate': `Bearer realm="typeroll-mcp", resource_metadata="${metadata}"`,
    },
  });
}

async function handle(request: Request): Promise<Response> {
  const token = bearer(request);
  if (!token) return unauthorized(request);
  const audience = publicMcpUrl(request);
  const apiKey = resolveApiKey(token, audience);
  if (!apiKey) return unauthorized(request);

  const verified = await verifyApiToken(apiKey);
  // A device of the Typeroll app is no MCP connection: its tokens have the REST API's audience.
  if (!verified || verified.mobileApp) return unauthorized(request);
  const limited = await rateLimit(`mcp:${verified.prefix}`, 600, 60_000);
  if (!limited.allowed) return new Response('Too many MCP requests. Try again shortly.', { status: 429, headers: { 'Retry-After': '60' } });

  const portalBase = process.env.PORTAL_PUBLIC_URL?.replace(/\/+$/, '') ?? new URL(request.url).origin;
  const client = new TyperollClient({ baseUrl: portalBase, apiKey, fetchImpl: portalFetch(portalBase) });

  const mode = new URL(request.url).searchParams.get('tools') ?? (verified.personalUserId ? 'compact' : 'full');
  if (!['full', 'compact'].includes(mode)) return new Response('Use tools=compact or tools=full', { status: 400 });
  const toolMode = mode as 'full' | 'compact';
  const personalUserId = verified.personalUserId;
  const resolveSelection = async (organizationId: string, siteId: string, version: string) => {
    // Revalidate the connection and membership on each call, including a batch request.
    const current = await verifyApiToken(apiKey);
    if (!current) throw new Error('Connection revoked. Reconnect your AI tool.');
    // A personal API token's own limits apply as on the REST API.
    if (current.allowedOrgIds && !current.allowedOrgIds.includes(organizationId)) {
      throw new Error(`This token is not allowed to use organization "${organizationId}".`);
    }
    const selected = await resolvePersonalSite(personalUserId!, organizationId, siteId, current.allowedOrgIds);
    if (!selected) throw new Error('This site is no longer accessible. Use list_sites.');
    const resolved = await resolveRequestedVersion(organizationId, siteId, version);
    if (!resolved.ok) throw new Error(`Unknown version "${version}". Select an existing version.`);
    // A read-only token reads, and of a provider's capabilities keeps only what reading allows (api-auth.ts).
    return { ...selected, readOnly: current.readOnly === true, ...(current.readOnly ? { permission: 'read' as const } : {}),
      ...(current.readOnly && 'capabilities' in selected && selected.capabilities ? { capabilities: selected.capabilities.filter(capability => capability === 'forms') } : {}),
      version: resolved.versionId };
  };
  const server = personalUserId ? buildServer({ client, toolMode, info: serverInfo(process.env.PORTAL_PUBLIC_URL || request.url), selection: {
    select: async (organizationId, siteId, version) => {
      const selected = await resolveSelection(organizationId, siteId, version);
      return { site_context: issueSiteContext({ organizationId, siteId, version: selected.version }, apiKey),
        organization_id: organizationId, site_id: siteId, name: selected.site.name,
        version: selected.version, permission: selected.permission,
        ...(selected.contentTypes ? { content_types: selected.contentTypes, content_access: selected.contentTypes.length
          ? 'You may create and change pages of these content types only, upload images for them, and read everything else.'
          : 'This person may read the site. No content types are chosen for them yet; an administrator of the site does that.' } : {}),
        ...(selected.siteMember ? { access: 'site_member', site_role: selected.siteMember.role, capabilities: selected.siteMember.capabilities } : {}),
        next: 'Read relevant skills, site settings and enabled app documentation before editing. Keep this context for this conversation only.' };
    },
    resolve: async context => {
      const decoded = verifySiteContext(context, apiKey);
      if (!decoded) throw new Error('Missing, expired or miscopied site_context. Use select_site again and send the site_context it returns exactly as it is.');
      const selected = await resolveSelection(decoded.organizationId, decoded.siteId, decoded.version);
      return { client: client.forOrganization(decoded.organizationId, decoded.siteId, decoded.version), siteId: decoded.siteId, permission: selected.permission,
        // A builder runs the design tools (DESIGN_TOOLS), and what the caller may do beyond the permission
        // ladder picks the rest; with an external access provider, from its grant. The REST routes check again.
        ...personalToolAccess(selected) };
    },
  } }) : verified.siteId !== null
    ? buildServer({ client, fixedSiteId: verified.siteId, toolMode, info: serverInfo(process.env.PORTAL_PUBLIC_URL || request.url) })
    : buildServer({
        client, toolMode, info: serverInfo(process.env.PORTAL_PUBLIC_URL || request.url),
        allowedSites: (await listAllowedSites(verified.orgId, null)).map((s) => ({
          siteId: s.siteId,
          permission: s.permission,
          name: s.site.name,
        })),
      });

  const transport = new WebStandardStreamableHTTPServerTransport({
    // Stateless mode — each request stands alone, no session pinning.
    // Matches Cloud Run's "any instance can take any request" model.
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  await server.connect(transport);
  logMcpErrors(transport, context => personalUserId ? verifySiteContext(context, apiKey) : null);
  return transport.handleRequest(request);
}

export const POST: APIRoute = async ({ request }) => handle(request);
export const GET: APIRoute = async ({ request }) => handle(request);
export const DELETE: APIRoute = async ({ request }) => handle(request);
