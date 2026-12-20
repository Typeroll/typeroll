import { logSkipped } from '../runtime/error-log';
import { paths, type BuildRunner, type DeployJob } from '@typeroll/shared';
import { getStore } from '../datastore';
import { ConnectionError } from '../publishing/connections';
import { OrganizationBuildQueue } from './queue';
import { readEngineConfiguration, assertEngineConnections, selectionPath, type BuildSelection } from './state';
import { authenticateBuildAgent, agentClaimFilter, agentRevokedReason, limitAgent } from './agents';
import { agentUpdateRequired, agentVersionReport } from './agent-version';
import type { BuildIdentity } from './contract.mjs';

/**
 * Authorize a local build agent's claim (`provider: "agent"` with
 * `Authorization: Agent <id>.<secret>`). The agent builds with the
 * Organization's current ready engine configuration, so storage and upload
 * grants keep using that engine's account, and claims only queued steps of
 * the Sites it may build. `claim` is null when there is nothing for it.
 */
export async function authorizeAgentClaim(org: string, credential: string, input: Record<string, unknown>, version: string | null = null) {
  const auth = await authenticateBuildAgent(credential, { org, checkGrant: true });
  if (auth.revoked) throw new ConnectionError('This build agent was revoked. Sign in again from the app to register it.', 401, 'build_agent_revoked', { reason: agentRevokedReason(auth.agent) });
  // An outdated agent builds nothing; the cloud engine takes its steps after the fallback.
  if (agentUpdateRequired(version)) throw new ConnectionError('Update the Typeroll Build Agent app before it builds again.', 426, 'build_agent_update_required', agentVersionReport(version));
  await limitAgent(org, auth.id, 'claim');
  const selection = await getStore().getDoc<BuildSelection>(selectionPath(org));
  const engine = await readEngineConfiguration(org, selection?.provider ?? 'cloudflare');
  if (!engine || engine.status !== 'ready') throw new ConnectionError('The Organization has no ready build engine. Finish build setup in Publishing → Builds.', 409, 'build_engine_not_ready');
  await assertEngineConnections(org, engine);
  const filter = await agentClaimFilter(auth);
  const claim = filter ? await new OrganizationBuildQueue().claim(org, engine.revision, Number(input.protocol), undefined, filter) : null;
  const runner: BuildRunner = { type: 'agent', agent_id: auth.id, name: auth.agent.name };
  return { engine, claim, runner };
}

/**
 * Record on the publication's job that a local agent builds it, or (null)
 * that the cloud engine builds a retry an agent held before. Best effort: the
 * step itself records its runner.
 */
export async function recordJobRunner(identity: BuildIdentity, runner: BuildRunner | null) {
  try {
    await getStore().compareAndUpdateDoc<DeployJob>(paths.deploy(identity.org_id, identity.site_id, identity.job_id),
      job => ['queued', 'running'].includes(job.status) && job.version_id === identity.version_id && (runner !== null || !!job.runner),
      { runner });
  } catch (error) { logSkipped('agent-claim/recordJobRunner/compareAndUpdateDoc', error); /* The deployment history falls back to the engine that published it. */ }
}
