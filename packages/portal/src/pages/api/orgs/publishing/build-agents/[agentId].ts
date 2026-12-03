import type { APIRoute } from 'astro';
import { publishingAdmin, publishingJsonBody, privateJson, connectionFailure } from '../../../../../lib/publishing/http';
import { revokeBuildAgent, setBuildAgentActive, isBuildAgentId } from '../../../../../lib/builds/agents';
/** Deactivate a build agent, or activate it again. Same-origin cookie requests only (CSRF middleware). */
export const POST: APIRoute = async context => {
  const guard = await publishingAdmin(context);
  if (!guard.ok) return guard.response;
  if (!isBuildAgentId(context.params.agentId)) return privateJson({ error: 'Build agent not found.' }, 404);
  try {
    const { active } = await publishingJsonBody(context.request, 1024);
    if (typeof active !== 'boolean') return privateJson({ error: 'active must be true or false.' }, 400);
    return privateJson({ agent: await setBuildAgentActive(guard.value.orgId, context.params.agentId, active, guard.value.userId) });
  } catch (error) { return connectionFailure(error); }
};
/** Revoke a build agent from Publishing → Builds. Same-origin cookie requests only (CSRF middleware). */
export const DELETE: APIRoute = async context => {
  const guard = await publishingAdmin(context);
  if (!guard.ok) return guard.response;
  if (!isBuildAgentId(context.params.agentId)) return privateJson({ error: 'Build agent not found.' }, 404);
  try { return privateJson({ revoked: true, agent: await revokeBuildAgent(guard.value.orgId, context.params.agentId, guard.value.userId) }); }
  catch (error) { return connectionFailure(error); }
};
