import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { paths } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { getStore } from '../../lib/datastore';
import { OrganizationBuildQueue, buildTasksPath } from '../../lib/builds/queue';
import { BUILD_PROTOCOL, BUILD_RUNTIME, sha256, type BuildIdentity } from '../../lib/builds/contract.mjs';
import { buildInputPath, engineConfigurationPath } from '../../lib/builds/state';
import { claimWarmVerification } from '../../lib/builds/warm-verification';
vi.mock('../../lib/builds/state', async original => ({ ...await original<object>(), assertEngineConnections: vi.fn(async () => {}) }));
let now: number;
const identity = (): BuildIdentity => ({ protocol: BUILD_PROTOCOL, node_version: BUILD_RUNTIME, org_id: 'org', site_id: 'site', version_id: 'main',
  job_id: 'job', publication_id: 'a'.repeat(64), source_sha256: 'b'.repeat(64), commit: 'c'.repeat(40), branch: 'main' });
beforeEach(async () => { makeTmpFixtures(); await resetDatastore(); now = Date.now(); vi.spyOn(Date, 'now').mockImplementation(() => now); });
afterEach(() => vi.restoreAllMocks());
async function fixture() {
  const store = getStore(), queue = new OrganizationBuildQueue();
  const parent = await queue.enqueue(identity(), 'engine');
  const claim = (await queue.claim('org', 'engine', 1))!;
  await store.setDoc(buildInputPath('org', parent.key), { kind: 'publication', provider: 'cloudflare' });
  await store.setDoc(engineConfigurationPath('org'), { revision: 'engine', status: 'ready' });
  await store.setDoc(paths.deploy('org', 'site', 'job'), { status: 'running', version_id: 'main', git_publication: {
    build_task_key: parent.key, publication_id: identity().publication_id, commit: identity().commit, branch: 'main',
  } });
  await queue.complete('org', parent.key, claim.lease_id, claim.token, { sha256: 'd'.repeat(64), key: `builds/org/tasks/${parent.key}/${claim.lease_id}/artifact.json`, keep_warm: true });
  return { store, queue, parent, claim };
}
it('keeps only a short renewable reservation and claims the exact same candidate once', async () => {
  const { store, queue, parent, claim } = await fixture();
  now += 10000;
  expect(await claimWarmVerification('org', parent.key, claim.lease_id, claim.token)).toMatchObject({ pending: true });
  const next = await queue.enqueue({ ...identity(), source_sha256: sha256('verification') }, 'engine', 2, 'static_verification');
  await store.setDoc(buildInputPath('org', next.key), { kind: 'static_verification', warm_parent: parent.key });
  await store.updateDoc(paths.deploy('org', 'site', 'job'), { git_publication: { ...(await store.getDoc<any>(paths.deploy('org', 'site', 'job')))!.git_publication, verification_task_key: next.key } });
  const acquired = await claimWarmVerification('org', parent.key, claim.lease_id, claim.token);
  expect(acquired?.claim?.key).toBe(next.key);
  expect(await store.getDoc(`${buildTasksPath('org')}/${next.key}`)).toMatchObject({ status: 'running', attempt: 1 });
  await expect(claimWarmVerification('org', parent.key, claim.lease_id, claim.token)).rejects.toMatchObject({ status: 401 });
});
it('refuses another token, another publication, and a departed runner', async () => {
  const { store, parent, claim } = await fixture();
  await expect(claimWarmVerification('org', parent.key, claim.lease_id, 'wrong')).rejects.toMatchObject({ status: 401 });
  await store.updateDoc(paths.deploy('org', 'site', 'job'), { git_publication: { ...(await store.getDoc<any>(paths.deploy('org', 'site', 'job')))!.git_publication, publication_id: 'f'.repeat(64) } });
  expect(await claimWarmVerification('org', parent.key, claim.lease_id, claim.token)).toBeNull();
  now += 15001; expect(await claimWarmVerification('org', parent.key, claim.lease_id, claim.token)).toBeNull();
});
it('never hands a warm token a different job even if its key was substituted', async () => {
  const { store, queue, parent, claim } = await fixture();
  const unrelated = await queue.enqueue({ ...identity(), job_id: 'other-job', source_sha256: sha256('other') }, 'engine', 1, 'static_verification');
  await store.setDoc(buildInputPath('org', unrelated.key), { kind: 'static_verification', warm_parent: parent.key });
  await store.updateDoc(paths.deploy('org', 'site', 'job'), { git_publication: { ...(await store.getDoc<any>(paths.deploy('org', 'site', 'job')))!.git_publication, verification_task_key: unrelated.key } });
  expect(await claimWarmVerification('org', parent.key, claim.lease_id, claim.token)).toBeNull();
  expect(await store.getDoc(`${buildTasksPath('org')}/${unrelated.key}`)).toMatchObject({ status: 'queued', attempt: 0 });
});

it('resumes the same frozen verification on a cold runner after a warm lease is lost', async () => {
  const { store, queue, parent, claim } = await fixture();
  const next = await queue.enqueue({ ...identity(), source_sha256: sha256('verification') }, 'engine', 2, 'static_verification');
  await store.setDoc(buildInputPath('org', next.key), { kind: 'static_verification', warm_parent: parent.key });
  await store.updateDoc(paths.deploy('org', 'site', 'job'), { git_publication: { ...(await store.getDoc<any>(paths.deploy('org', 'site', 'job')))!.git_publication, verification_task_key: next.key } });
  const warm = (await claimWarmVerification('org', parent.key, claim.lease_id, claim.token))!.claim!;
  now += 90001;
  const cold = (await queue.claim('org', 'engine', 1))!;
  expect(cold.key).toBe(warm.key); expect(cold.identity).toEqual(warm.identity);
  expect(cold.lease_id).not.toBe(warm.lease_id);
  expect(await store.getDoc(`${buildTasksPath('org')}/${cold.key}`)).toMatchObject({ attempt: 2, provider_dispatch_id: null });
  await expect(queue.heartbeat('org', warm.key, warm.lease_id, warm.token)).rejects.toMatchObject({ code: 'build_lease_lost' });
});

it('never lets a local build agent publication claim its verification warm', async () => {
  const { store, queue, parent, claim } = await fixture();
  const next = await queue.enqueue({ ...identity(), source_sha256: sha256('verification') }, 'engine', 2, 'static_verification');
  await store.setDoc(buildInputPath('org', next.key), { kind: 'static_verification', warm_parent: parent.key });
  await store.updateDoc(paths.deploy('org', 'site', 'job'), { git_publication: { ...(await store.getDoc<any>(paths.deploy('org', 'site', 'job')))!.git_publication, verification_task_key: next.key } });
  // A warm token from before this rule, on a step an agent built.
  await store.updateDoc(`${buildTasksPath('org')}/${parent.key}`, { runner: { type: 'agent', agent_id: 'ba' + 'a'.repeat(24), name: 'Studio Mac' } });
  expect(await claimWarmVerification('org', parent.key, claim.lease_id, claim.token)).toBeNull();
  expect(await store.getDoc(`${buildTasksPath('org')}/${next.key}`)).toMatchObject({ status: 'queued', attempt: 0 });
});
