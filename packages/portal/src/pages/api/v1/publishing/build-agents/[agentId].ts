import type { APIRoute } from 'astro';
import { requireAnyApiKey, apiResponse, apiError } from '../../../../../lib/api-auth';
import { connectionFailure, publishingJsonBody } from '../../../../../lib/publishing/http';
import { readBuildAgent, revokeBuildAgent, setBuildAgentActive, isBuildAgentId } from '../../../../../lib/builds/agents';

async function handle(request: Request, agentId: string | undefined, action: 'read' | 'set' | 'revoke') {
  const guard = await requireAnyApiKey(request);
  if (!guard.ok) return guard.response;
  if (guard.value.tokenSiteId !== null) return apiError('An organization API key is required to manage build agents.', 403);
  if (!isBuildAgentId(agentId)) return apiError('Build agent not found.', 404, guard.value, { code: 'build_agent_not_found' });
  try {
    const org = guard.value.tokenOrgId, by = guard.value.personalUserId ?? `api_key:${guard.value.keyPrefix}`;
    let answer: unknown;
    if (action === 'set') {
      const { active } = await publishingJsonBody(request, 1024);
      if (typeof active !== 'boolean') return apiError('active must be true or false.', 400, guard.value, { code: 'build_agent_invalid' });
      answer = { agent: await setBuildAgentActive(org, agentId, active, by) };
    } else answer = action === 'revoke' ? { revoked: true, agent: await revokeBuildAgent(org, agentId, by) } : await readBuildAgent(org, agentId);
    const response = apiResponse(guard.value, answer);
    response.headers.set('Cache-Control', 'no-store');
    return response;
  } catch (error) { return connectionFailure(error); }
}
export const GET: APIRoute = ({ request, params }) => handle(request, params.agentId, 'read');
/** Deactivate (`active: false`) or activate the agent again; its sign-in is kept. */
export const POST: APIRoute = ({ request, params }) => handle(request, params.agentId, 'set');
/** Revoke the agent and its sign-in. It stops at its next call; a step it already claimed keeps its lease until it expires. */
export const DELETE: APIRoute = ({ request, params }) => handle(request, params.agentId, 'revoke');
