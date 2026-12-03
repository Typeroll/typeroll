import { randomBytes } from 'node:crypto';
import { jobRevision } from './agent.mjs';
import { engineCommand, ensureNetwork, runContainerStep, stepResources, stepRunArgs } from './container.mjs';

/**
 * Runs each claimed step in a fresh container of the agent image.
 * Engine, image, sandbox and seccomp profile are read at each start, so a
 * rebuilt image or a restarted engine applies to the next step. A step never
 * starts while the sandbox is unknown (still probing, or the probe failed).
 * Docker steps share the agent's network, whose bridge keeps containers from
 * reaching each other; Podman cannot turn that off, so each Podman step gets
 * a network of its own, removed when the step ends.
 * @param {{ engine: () => { engine: string, platform: string, cpus?: number, memory?: number }, image: () => string | undefined, sandbox: () => string | undefined, seccompProfile: () => string | undefined,
 *   network: string, origin: string, orgId: string, concurrency: () => number, spawnImpl?: any, exec?: any }} options
 */
export function containerStepRunner({ engine, image, sandbox, seccompProfile, network, origin, orgId, concurrency, spawnImpl, exec }) {
  return {
    start(job, { onLine }) {
      const mode = sandbox();
      if (mode !== 'bubblewrap' && mode !== 'container') throw Error('The build sandbox is not known yet; no step starts.');
      const suffix = randomBytes(4).toString('hex');
      const name = `typeroll-step-${job.key.slice(0, 12)}-${suffix}`;
      const current = engine();
      const stepNetwork = current.engine === 'podman' ? `${network}-${suffix}` : network;
      const resources = stepResources({ cpus: current.cpus, memory: current.memory, concurrency: concurrency() });
      const args = stepRunArgs({ engine: current.engine, sandbox: mode, platform: current.platform, image: image(), name, network: stepNetwork, seccompProfile: mode === 'bubblewrap' ? seccompProfile() : undefined,
        origin, orgId, revision: jobRevision(job), task: job.key, ...resources });
      const execOption = exec ? { exec } : {};
      return runContainerStep({ engine: current.engine, args, job, name, onLine,
        prepare: () => ensureNetwork({ engine: current.engine, name: stepNetwork, ...execOption }).then(() => {}),
        cleanup: async () => { if (stepNetwork !== network) await (exec ?? engineCommand)(current.engine, ['network', 'rm', stepNetwork], { timeout: 30_000 }); },
        ...(spawnImpl ? { spawnImpl } : {}), ...execOption });
    },
  };
}
