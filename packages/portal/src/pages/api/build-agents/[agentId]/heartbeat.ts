import type { APIRoute } from 'astro';
import { privateJson, publishingJsonBody, connectionFailure } from '../../../../lib/publishing/http';
import { authenticateBuildAgent, agentHeartbeat, isBuildAgentId } from '../../../../lib/builds/agents';
import { agentVersion } from '../../../../lib/builds/agent-version';

export const prerender = false;

/** An agent reports its state; the answer says which Sites it builds and whether it was revoked. */
export const POST: APIRoute = async ({ request, params }) => {
  if (!isBuildAgentId(params.agentId)) return privateJson({ error: 'Not found' }, 404);
  try {
    // A revoked OAuth grant, or an approver who lost the required role, revokes the agent here.
    const auth = await authenticateBuildAgent(request.headers.get('authorization'), { agentId: params.agentId, checkGrant: true });
    const body = await publishingJsonBody(request, 8192);
    return privateJson(await agentHeartbeat(auth, body, Date.now(), agentVersion(request.headers)));
  } catch (error) { return connectionFailure(error, { route: 'build_agent_heartbeat' }); }
};
