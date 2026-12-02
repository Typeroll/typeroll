// Register a local build agent (the Typeroll Build Agent app).
//
// Accepts only an OAuth access token with scope `build_agent`, issued for
// this endpoint's audience after an Organization owner/admin (or a Site
// administrator) approved the agent. MCP tokens, API keys and cookies are
// refused; build_agent tokens are refused everywhere else.

import type { APIRoute } from 'astro';
import { verifyToken } from '../../../lib/mcp-tokens';
import { verifyApiToken } from '../../../lib/api-keys';
import { publicBuildAgentUrl } from '../../../lib/mcp-consent';
import { organizationRequestRefusal } from '../../../lib/organization-access';
import { privateJson, publishingJsonBody, connectionFailure } from '../../../lib/publishing/http';
import { registerBuildAgent } from '../../../lib/builds/agents';

export const prerender = false;

const unauthorized = () => privateJson({ error: 'Sign in from the Typeroll Build Agent app to register this computer.', code: 'build_agent_grant_required' }, 401);

export const POST: APIRoute = async ({ request }) => {
  const raw = request.headers.get('authorization')?.match(/^Bearer (trm1_[A-Za-z0-9_-]{1,8192})$/)?.[1];
  if (!raw) return unauthorized();
  const verified = verifyToken(raw, publicBuildAgentUrl(request));
  if (!verified || verified.kind !== 'access' || verified.scope !== 'build_agent' || !verified.target) return unauthorized();
  const live = await verifyApiToken(verified.apiKey);
  if (!live?.personalUserId || (live.allowedOrgIds && !live.allowedOrgIds.includes(verified.target.org_id))) return unauthorized();
  const refusal = await organizationRequestRefusal(verified.target.org_id, request);
  if (refusal) return refusal;
  try {
    const body = await publishingJsonBody(request, 4096);
    return privateJson(await registerBuildAgent({ userId: live.personalUserId, prefix: live.prefix, target: verified.target }, body), 201);
  } catch (error) { return connectionFailure(error, { route: 'build_agent_register', org_id: verified.target.org_id }); }
};
