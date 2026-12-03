import type { APIRoute } from 'astro';
import { privateJson, connectionFailure } from '../../../../lib/publishing/http';
import { authenticateBuildAgent, isBuildAgentId, limitAgent, revokeBuildAgent } from '../../../../lib/builds/agents';

export const prerender = false;

/** The app's sign-out: the agent revokes itself and the sign-in it was registered with. */
export const POST: APIRoute = async ({ request, params }) => {
  if (!isBuildAgentId(params.agentId)) return privateJson({ error: 'Not found' }, 404);
  try {
    const auth = await authenticateBuildAgent(request.headers.get('authorization'), { agentId: params.agentId });
    if (!auth.revoked) {
      await limitAgent(auth.org, auth.id, 'heartbeat');
      await revokeBuildAgent(auth.org, auth.id, auth.agent.created_by);
    }
    return privateJson({ ok: true });
  } catch (error) { return connectionFailure(error, { route: 'build_agent_sign_out' }); }
};
