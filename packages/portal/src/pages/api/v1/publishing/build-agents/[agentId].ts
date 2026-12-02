import type { APIRoute } from 'astro';
import { requireAnyApiKey, apiResponse, apiError } from '../../../../../lib/api-auth';
import { connectionFailure } from '../../../../../lib/publishing/http';
import { readBuildAgent, revokeBuildAgent, isBuildAgentId } from '../../../../../lib/builds/agents';

async function handle(request: Request, agentId: string | undefined, revoke: boolean) {
  const guard = await requireAnyApiKey(request);
  if (!guard.ok) return guard.response;
  if (guard.value.tokenSiteId !== null) return apiError('An organization API key is required to manage build agents.', 403);
  if (!isBuildAgentId(agentId)) return apiError('Build agent not found.', 404, guard.value, { code: 'build_agent_not_found' });
  try {
    const org = guard.value.tokenOrgId;
    const agent = revoke ? await revokeBuildAgent(org, agentId, guard.value.personalUserId ?? `api_key:${guard.value.keyPrefix}`) : await readBuildAgent(org, agentId);
    const response = apiResponse(guard.value, revoke ? { revoked: true, agent } : agent);
    response.headers.set('Cache-Control', 'no-store');
    return response;
  } catch (error) { return connectionFailure(error); }
}
export const GET: APIRoute = ({ request, params }) => handle(request, params.agentId, false);
/** Revoke the agent and its sign-in. It stops at its next call; a step it already claimed keeps its lease until it expires. */
export const DELETE: APIRoute = ({ request, params }) => handle(request, params.agentId, true);
