import type { APIRoute } from 'astro';
import { privateJson, connectionFailure } from '../../../../lib/publishing/http';
import { ConnectionError } from '../../../../lib/publishing/connections';
import { authenticateBuildAgent, agentQueue, agentRevokedReason, isBuildAgentId, limitAgent } from '../../../../lib/builds/agents';

export const prerender = false;

/** The Organization's queued and running steps of the Sites this agent builds. */
export const GET: APIRoute = async ({ request, params }) => {
  if (!isBuildAgentId(params.agentId)) return privateJson({ error: 'Not found' }, 404);
  try {
    const auth = await authenticateBuildAgent(request.headers.get('authorization'), { agentId: params.agentId });
    if (auth.revoked) throw new ConnectionError('This build agent was revoked. Sign in again from the app to register it.', 401, 'build_agent_revoked', { reason: agentRevokedReason(auth.agent) });
    await limitAgent(auth.org, auth.id, 'queue');
    return privateJson(await agentQueue(auth));
  } catch (error) { return connectionFailure(error, { route: 'build_agent_queue' }); }
};
