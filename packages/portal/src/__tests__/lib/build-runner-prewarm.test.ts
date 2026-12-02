import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { paths } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { getStore } from '../../lib/datastore';
import { OrganizationBuildQueue, buildTasksPath } from '../../lib/builds/queue';
import { buildInputPath, buildRunnerPrewarmPath, engineConfigurationPath, type BuildInput, type BuildRunnerPrewarm, type EngineConfiguration } from '../../lib/builds/state';
import { BUILD_PROTOCOL, BUILD_RUNTIME, CLAIM_WAIT_MS, sha256, type BuildIdentity } from '../../lib/builds/contract.mjs';
import { connectionPath } from '../../lib/publishing/connections';

// A fake provider: the Cloudflare build status the coordinator reads, and the runner starts it makes.
const provider = vi.hoisted(() => ({ status: 'running', dispatch: vi.fn(async () => 'd'.repeat(8) + '-0000-0000-0000-' + '0'.repeat(12)) }));
vi.mock('../../lib/publishing/cloudflare-oauth', () => ({ cloudflareClient: async () => async () => ({ status: provider.status }) }));
vi.mock('../../lib/builds/cloudflare', async original => ({ ...await original<typeof import('../../lib/builds/cloudflare')>(), dispatchCloudflareBuild: provider.dispatch }));
vi.mock('../../lib/rate-limit', () => ({ rateLimit: async () => ({ allowed: true, remaining: 1, resetAt: 0 }) }));

const { prewarmBuildRunner, dispatchPendingBuild, buildRunnerAwaitingStep, PREWARM_ADOPT_MS, PREWARM_RETAIN_MS } = await import('../../lib/builds/jobs');
const { runnerRequest } = await import('../../lib/builds/runner-http');

const PREWARMED = 'a'.repeat(8) + '-1111-1111-1111-' + 'a'.repeat(12), DISPATCHED = 'b'.repeat(8) + '-2222-2222-2222-' + 'b'.repeat(12);
const start = Date.parse('2026-12-02T10:00:00.000Z');
let now = start;
const advance = (ms: number) => { now += ms; vi.setSystemTime(now); };
const runnerToken = 'r'.repeat(43);
const engine = (overrides: Partial<EngineConfiguration> = {}) => ({ revision: 'engine-1', account_id: 'a'.repeat(32), worker_tag: 'worker', trigger_uuid: 't'.repeat(36), runner_commit: 'c'.repeat(40),
  status: 'ready', provider: 'cloudflare', claim_wait: true, installation_id: 'installation', owner: 'owner', token_hash: sha256(runnerToken), encrypted_token: '', setup_lease_until: 0, ...overrides } as EngineConfiguration);
const identity = (job: string, org = 'org'): BuildIdentity => ({ protocol: BUILD_PROTOCOL, org_id: org, site_id: 'site', version_id: 'main', job_id: job,
  publication_id: 'a'.repeat(64), source_sha256: 'b'.repeat(64), commit: 'c'.repeat(40), branch: 'main', node_version: BUILD_RUNTIME });
async function enqueue(job: string, org = 'org') {
  const { key } = await new OrganizationBuildQueue(getStore(), () => now).enqueue(identity(job, org), 'engine-1');
  await getStore().setDoc(buildInputPath(org, key), { kind: 'publication', provider: 'cloudflare', source_key: 'source', storage_account_id: 'a'.repeat(32) } satisfies BuildInput);
  await getStore().setDoc(paths.deploy(org, 'site', job), { id: job, status: 'running', version_id: 'main', git_publication: { build_task_key: key } });
  return key;
}
const input = async (key: string, org = 'org') => (await getStore().getDoc<BuildInput>(buildInputPath(org, key)))!;
const prewarm = async (org = 'org') => getStore().getDoc<BuildRunnerPrewarm>(buildRunnerPrewarmPath(org));

beforeEach(async () => {
  makeTmpFixtures(); await resetDatastore(); vi.clearAllMocks();
  provider.status = 'running'; provider.dispatch.mockResolvedValue(PREWARMED);
  now = start; vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(start);
});
afterEach(() => { vi.useRealTimers(); });

it('starts one runner ahead of a publication and records it before and after the provider call', async () => {
  let during: BuildRunnerPrewarm | null = null;
  provider.dispatch.mockImplementationOnce(async () => { during = await prewarm(); return PREWARMED; });
  expect(await prewarmBuildRunner('org', engine())).toEqual({ started: true, build_uuid: PREWARMED });
  expect(during).toMatchObject({ status: 'dispatching', build_uuid: null, engine_revision: 'engine-1', started_at: start });
  expect(provider.dispatch).toHaveBeenCalledWith(expect.any(Function), { account_id: 'a'.repeat(32), trigger_uuid: 't'.repeat(36), runner_commit: 'c'.repeat(40) });
  expect(await prewarm()).toMatchObject({ status: 'dispatched', build_uuid: PREWARMED });
  // An unconsumed prewarm is never started again, whoever asks.
  expect(await Promise.all([prewarmBuildRunner('org', engine()), prewarmBuildRunner('org', engine())])).toEqual([{ started: false, reason: 'prewarm_pending' }, { started: false, reason: 'prewarm_pending' }]);
  expect(provider.dispatch).toHaveBeenCalledTimes(1);
});

it('starts only one runner when two invocations race', async () => {
  const results = await Promise.all([prewarmBuildRunner('org', engine()), prewarmBuildRunner('org', engine()), prewarmBuildRunner('org', engine())]);
  expect(results.filter(result => result.started)).toHaveLength(1);
  expect(provider.dispatch).toHaveBeenCalledTimes(1);
});

it.each([
  ['an engine without the waiting runner', { claim_wait: undefined }],
  ['an engine that explicitly lacks it', { claim_wait: false }],
  ['a GitHub engine', { provider: 'github' as const }],
  ['an engine that is not ready', { status: 'qualifying' as const }],
])('never starts a runner early for %s', async (_name, overrides) => {
  expect(await prewarmBuildRunner('org', engine(overrides))).toEqual({ started: false, reason: 'engine_unsupported' });
  expect(await prewarmBuildRunner('other', null)).toEqual({ started: false, reason: 'engine_unsupported' });
  expect(provider.dispatch).not.toHaveBeenCalled();
  expect(await prewarm()).toBeNull();
});

it('reads the stored engine configuration when none is given', async () => {
  await getStore().setDoc(engineConfigurationPath('org'), engine({ claim_wait: undefined }));
  expect(await prewarmBuildRunner('org')).toMatchObject({ started: false, reason: 'engine_unsupported' });
  await getStore().setDoc(engineConfigurationPath('org'), engine());
  expect(await prewarmBuildRunner('org')).toMatchObject({ started: true });
});

it('does not start a runner while the organization already has a queued or running step', async () => {
  await enqueue('earlier');
  expect(await prewarmBuildRunner('org', engine())).toEqual({ started: false, reason: 'runner_busy' });
  expect(provider.dispatch).not.toHaveBeenCalled();
});

it('never repeats a start whose response was lost, and the step then dispatches normally', async () => {
  provider.dispatch.mockRejectedValueOnce(new Error('socket hang up'));
  expect(await prewarmBuildRunner('org', engine())).toEqual({ started: false, reason: 'dispatch_uncertain' });
  expect(await prewarm()).toMatchObject({ status: 'dispatching', build_uuid: null });
  advance(PREWARM_RETAIN_MS - 1000);
  expect(await prewarmBuildRunner('org', engine())).toEqual({ started: false, reason: 'prewarm_pending' });
  expect(provider.dispatch).toHaveBeenCalledTimes(1);
  // An uncertain prewarm has no identity to adopt: the step starts its own runner.
  provider.dispatch.mockResolvedValueOnce(DISPATCHED);
  const key = await enqueue('job');
  await dispatchPendingBuild('org', key, engine());
  expect(await input(key)).toMatchObject({ dispatch_id: DISPATCHED, dispatch_attempt: 1 });
  expect((await input(key)).dispatch_prewarmed_at).toBeUndefined();
  expect(await prewarm()).toMatchObject({ status: 'dispatching' });
  // Once its runner can no longer be waiting, a later publication may start another.
  await getStore().updateDoc(`${buildTasksPath('org')}/${key}`, { status: 'completed' });
  advance(1000);
  expect(await prewarmBuildRunner('org', engine())).toMatchObject({ started: true });
});

it('adopts a fresh prewarm as the first dispatch, exactly once and without counting an attempt', async () => {
  await prewarmBuildRunner('org', engine());
  advance(22_000);
  const [first, second] = [await enqueue('job'), await enqueue('other-job')];
  await dispatchPendingBuild('org', first, engine());
  expect(provider.dispatch).toHaveBeenCalledTimes(1);
  expect(await input(first)).toMatchObject({ dispatch_id: PREWARMED, dispatch_uncertain: false, dispatch_attempt: 0, dispatch_started_at: start, dispatch_prewarmed_at: start });
  expect(await prewarm()).toMatchObject({ status: 'consumed', consumed_by: first, consumed_at: now });
  // Provider status polling continues on the adopted dispatch.
  await dispatchPendingBuild('org', first, engine());
  expect(await input(first)).toMatchObject({ dispatch_id: PREWARMED, provider_status: 'running' });
  expect(provider.dispatch).toHaveBeenCalledTimes(1);
  // A consumed prewarm is never adopted again: the next step waits its turn, then starts its own runner.
  await getStore().updateDoc(`${buildTasksPath('org')}/${first}`, { status: 'completed' });
  provider.dispatch.mockResolvedValueOnce(DISPATCHED);
  await dispatchPendingBuild('org', second, engine());
  expect(await input(second)).toMatchObject({ dispatch_id: DISPATCHED, dispatch_attempt: 1 });
});

it('lets only one of two concurrently dispatched steps adopt the prewarm', async () => {
  await prewarmBuildRunner('org', engine());
  const keys = [await enqueue('job'), await enqueue('other-job')];
  provider.dispatch.mockResolvedValue(DISPATCHED);
  // Bypass queue order so both steps race for the one prewarm.
  await Promise.all(keys.map(key => getStore().updateDoc(buildInputPath('org', key), { kind: 'media_preparation' })));
  await Promise.all(keys.map(key => dispatchPendingBuild('org', key, engine())));
  const inputs = await Promise.all(keys.map(key => input(key)));
  expect(inputs.map(value => value.dispatch_id).sort()).toEqual([PREWARMED, DISPATCHED].sort());
  expect(inputs.find(value => value.dispatch_id === PREWARMED)).toMatchObject({ dispatch_attempt: 0 });
  expect(inputs.find(value => value.dispatch_id === DISPATCHED)).toMatchObject({ dispatch_attempt: 1 });
  expect(await prewarm()).toMatchObject({ status: 'consumed', consumed_by: keys[inputs.findIndex(value => value.dispatch_id === PREWARMED)] });
});

it.each([
  ['too old for its runner to still be waiting', () => advance(PREWARM_ADOPT_MS), engine()],
  ['started for another engine revision', () => {}, engine({ revision: 'engine-2' })],
  ['for an engine without the waiting runner', () => {}, engine({ claim_wait: undefined })],
])('dispatches normally when the prewarm is %s', async (_name, wait, config) => {
  await prewarmBuildRunner('org', engine());
  wait();
  provider.dispatch.mockResolvedValueOnce(DISPATCHED);
  const { key } = await new OrganizationBuildQueue(getStore(), () => now).enqueue(identity('job'), config.revision);
  await getStore().setDoc(buildInputPath('org', key), { kind: 'publication', provider: 'cloudflare', source_key: 'source', storage_account_id: 'a'.repeat(32) });
  await dispatchPendingBuild('org', key, config);
  expect(await input(key)).toMatchObject({ dispatch_id: DISPATCHED, dispatch_attempt: 1 });
  expect(await prewarm()).toMatchObject({ status: 'dispatched' });
});

it('redispatches an adopted runner that stopped before claiming, counting only the new start', async () => {
  await prewarmBuildRunner('org', engine());
  const key = await enqueue('job');
  await dispatchPendingBuild('org', key, engine());
  expect(await input(key)).toMatchObject({ dispatch_id: PREWARMED, dispatch_attempt: 0 });
  provider.status = 'stopped'; provider.dispatch.mockResolvedValueOnce(DISPATCHED);
  advance(120_000);
  await dispatchPendingBuild('org', key, engine());
  expect(await input(key)).toMatchObject({ dispatch_id: DISPATCHED, dispatch_attempt: 1 });
  expect(provider.dispatch).toHaveBeenCalledTimes(2);
});

it('holds a waiting runner only while a prewarm of its engine revision awaits its step', async () => {
  expect(await buildRunnerAwaitingStep('org', 'engine-1', now)).toBe(false);
  await prewarmBuildRunner('org', engine());
  expect(await buildRunnerAwaitingStep('org', 'engine-1', now)).toBe(true);
  expect(await buildRunnerAwaitingStep('org', 'engine-2', now)).toBe(false);
  expect(await buildRunnerAwaitingStep('other', 'engine-1', now)).toBe(false);
  expect(await buildRunnerAwaitingStep('org', 'engine-1', now + CLAIM_WAIT_MS)).toBe(false);
  await dispatchPendingBuild('org', await enqueue('job'), engine());
  expect(await buildRunnerAwaitingStep('org', 'engine-1', now)).toBe(false);
});

describe('the claim endpoint', () => {
  const claim = (org: string, body: Record<string, unknown>) => runnerRequest(new Request(`https://app.example.invalid/api/builds/runner/${org}/claim`, { method: 'POST',
    headers: { Authorization: `Bearer ${runnerToken}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ revision: 'engine-1', protocol: 1, ...body }) }), org, 'claim');
  beforeEach(async () => {
    for (const org of ['org', 'other']) {
      await getStore().setDoc(connectionPath(org, 'cloudflare'), { status: 'connected', cloudflare: { account_id: 'a'.repeat(32) } });
      await getStore().setDoc(connectionPath(org, 'github'), { status: 'connected', github: { installation_id: 'installation' } });
      await getStore().setDoc(engineConfigurationPath(org), engine());
    }
  });

  it('answers pending only to a waiting runner, and never with another organization’s step', async () => {
    await prewarmBuildRunner('org', engine());
    // Another organization's queued step, in the same account and engine revision.
    await enqueue('foreign', 'other');
    expect(await (await claim('org', { claim_wait: true })).json()).toEqual({ pending: true, retry_after_ms: 2500 });
    // Older runners do not ask to wait and get null as before.
    expect(await (await claim('org', {})).json()).toBeNull();
    expect((await getStore().listDocs(buildTasksPath('other'), {})).every((task: any) => task.status === 'queued')).toBe(true);
    // Once the prewarm's wait window has passed, a waiting runner is told to exit idle.
    advance(CLAIM_WAIT_MS);
    expect(await (await claim('org', { claim_wait: true })).json()).toBeNull();
  });
});
