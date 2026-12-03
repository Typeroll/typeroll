import { paths } from '@typeroll/shared';
import { getStore } from '../datastore';
import { ConnectionError } from '../publishing/connections';
import { buildTasksPath, equalToken, OrganizationBuildQueue, type BuildTask } from './queue';
import { buildInputPath, readEngineConfiguration, assertEngineConnections, type BuildInput } from './state';

export const WARM_VERIFICATION_LEASE_MS = 15_000;
export const WARM_VERIFICATION_LIMIT_MS = 180_000;

/** A finished attempt can claim only its own still-current candidate verification. */
export async function claimWarmVerification(org: string, key: string, lease: string, token: string, now = Date.now()) {
  const store = getStore();
  if (!/^[a-f0-9]{64}$/.test(key) || !/^[a-f0-9-]{36}$/.test(lease)) throw new ConnectionError('Invalid warm build scope.', 401);
  const parent = await store.getDoc<BuildTask>(`${buildTasksPath(org)}/${key}`);
  if (!parent || parent.identity.org_id !== org || parent.status !== 'completed' || parent.lease_id !== lease ||
      !equalToken(token, parent.warm_token_hash ?? null)) throw new ConnectionError('Warm build authentication failed.', 401);
  // A local build agent's publication never keeps its runner warm: the verification
  // step it would claim is not subject to the agent's Site, kind and slot controls.
  if (parent.runner?.type === 'agent') return null;
  if ((parent.warm_until ?? 0) <= now || (parent.warm_deadline ?? 0) <= now) return null;
  const metadata = await store.getDoc<BuildInput>(buildInputPath(org, key));
  const engine = await readEngineConfiguration(org, metadata?.provider);
  if (metadata?.kind !== 'publication' || !engine || engine.status !== 'ready' || engine.revision !== parent.engine_revision) return null;
  await assertEngineConnections(org, engine);
  const job = await store.getDoc<any>(paths.deploy(org, parent.identity.site_id, parent.identity.job_id));
  const publication = job?.git_publication;
  if (!['running', 'queued'].includes(job?.status) || job.dry_run || job.version_id !== parent.identity.version_id ||
      publication?.build_task_key !== key || publication.publication_id !== parent.identity.publication_id ||
      publication.commit !== parent.identity.commit || publication.branch !== parent.identity.branch) return null;
  const next = publication.verification_task_key;
  await store.compareAndUpdateDoc<BuildTask>(`${buildTasksPath(org)}/${key}`, current => current.warm_token_hash === parent.warm_token_hash &&
    current.warm_until! > now, { warm_until: Math.min(now + WARM_VERIFICATION_LEASE_MS, parent.warm_deadline!) });
  if (!next) return { engine, claim: null, pending: true };
  const task = await store.getDoc<BuildTask>(`${buildTasksPath(org)}/${next}`);
  const input = await store.getDoc<BuildInput>(buildInputPath(org, next));
  if (!task || input?.kind !== 'static_verification' || input.warm_parent !== key || task.engine_revision !== engine.revision ||
      !['org_id', 'site_id', 'version_id', 'job_id', 'publication_id', 'commit', 'branch'].every(field =>
        task.identity[field as keyof typeof task.identity] === parent.identity[field as keyof typeof parent.identity])) return null;
  const claim = await new OrganizationBuildQueue().claim(org, engine.revision, 1, { key: next, dispatch_id: `warm:${lease}` });
  if (!claim) return null;
  await store.updateDoc(`${buildTasksPath(org)}/${key}`, { warm_until: 0, warm_token_hash: null });
  return { engine, claim, pending: false };
}
