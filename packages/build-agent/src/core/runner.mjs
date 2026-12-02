import { randomBytes } from 'node:crypto';
import { jobRevision } from './agent.mjs';
import { runContainerStep, stepResources, stepRunArgs } from './container.mjs';

/**
 * Runs each claimed step in a fresh container of the agent image.
 * Engine and image are read at each start, so a rebuilt image or a restarted engine applies to the next step.
 * @param {{ engine: () => { engine: string, platform: string, cpus?: number, memory?: number }, image: () => string, sandbox: () => 'bubblewrap' | 'container', origin: string, orgId: string, concurrency: () => number, spawnImpl?: any, exec?: any }} options
 */
export function containerStepRunner({ engine, image, sandbox, origin, orgId, concurrency, spawnImpl, exec }) {
  return {
    start(job, { onLine }) {
      const name = `typeroll-step-${job.key.slice(0, 12)}-${randomBytes(4).toString('hex')}`;
      const current = engine();
      const resources = stepResources({ cpus: current.cpus, memory: current.memory, concurrency: concurrency() });
      const args = stepRunArgs({ engine: current.engine, sandbox: sandbox(), platform: current.platform, image: image(), name, origin, orgId, revision: jobRevision(job), task: job.key, ...resources });
      return runContainerStep({ engine: current.engine, args, job, name, onLine, ...(spawnImpl ? { spawnImpl } : {}), ...(exec ? { exec } : {}) });
    },
  };
}
