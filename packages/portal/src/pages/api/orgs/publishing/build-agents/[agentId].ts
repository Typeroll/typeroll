import type { APIRoute } from 'astro';
import { publishingAdmin, privateJson, connectionFailure } from '../../../../../lib/publishing/http';
import { revokeBuildAgent, isBuildAgentId } from '../../../../../lib/builds/agents';
/** Revoke a build agent from Publishing → Builds. Same-origin cookie requests only (CSRF middleware). */
export const DELETE: APIRoute = async context => {
  const guard = await publishingAdmin(context);
  if (!guard.ok) return guard.response;
  if (!isBuildAgentId(context.params.agentId)) return privateJson({ error: 'Build agent not found.' }, 404);
  try { return privateJson({ revoked: true, agent: await revokeBuildAgent(guard.value.orgId, context.params.agentId, guard.value.userId) }); }
  catch (error) { return connectionFailure(error); }
};
