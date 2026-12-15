import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { paths } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { getStore } from '../../lib/datastore';
import { OrganizationBuildQueue, buildTasksPath, type BuildTask } from '../../lib/builds/queue';
import { buildInputPath, type BuildInput } from '../../lib/builds/state';
import { BUILD_PROTOCOL, BUILD_RUNTIME, type BuildIdentity } from '../../lib/builds/contract.mjs';
import { followBuildProgress, mediaPhase, recordCheckpointPhase, type ProgressJob } from '../../lib/builds/progress-phase';

vi.mock('../../lib/publishing/cloudflare-oauth', () => ({ cloudflareClient: async () => async () => ({ status: 'running' }) }));

const { publicationStatus } = await import('../../lib/builds/public-progress');
const { waitForBuild } = await import('../../lib/scheduling/continuation');

const KEY = 'a'.repeat(64);
const start = Date.parse('2026-12-15T10:00:00.000Z');
let now = start;
const advance = (ms: number) => { now += ms; vi.setSystemTime(now); };

const task = (patch: Partial<BuildTask> = {}): BuildTask => ({
  identity: {} as BuildIdentity, engine_revision: 'engine-1', status: 'running', created_at: start, deadline: start + 3_600_000, attempt: 1,
  media_total: 1679, media_cursor: 0, lease_id: 'lease', lease_until: start + 90_000, token_hash: null, artifact_sha256: null, artifact_key: null, error_code: null, ...patch });
const job = (patch: Partial<ProgressJob> = {}): ProgressJob => ({
  status: 'running', phase: mediaPhase(0, 1679), git_publication: { build_task_key: KEY, build_provider: 'cloudflare' }, ...patch });

describe('followBuildProgress', () => {
  it('moves a stale media count up to the saved checkpoint, with the observation time', () => {
    const patch = followBuildProgress(job({ coordinator_observed_at: new Date(start).toISOString() }), KEY, task({ media_cursor: 1000, media_checkpoint_at: start + 1_800_000 }));
    expect(patch).toEqual({ phase: mediaPhase(1000, 1679), coordinator_observed_at: new Date(start + 1_800_000).toISOString(),
      phase_progress: { task_key: KEY, engine_revision: 'engine-1', completed: 1000, total: 1679 } });
  });

  it('reports building once every file is ready', () => {
    expect(followBuildProgress(job(), KEY, task({ media_cursor: 1679 }))?.phase).toBe('building on Cloudflare');
    expect(followBuildProgress(job({ phase: 'building on GitHub Actions', git_publication: { build_task_key: KEY, build_provider: 'github' } }), KEY, task({ media_cursor: 12 }))?.phase)
      .toBe(mediaPhase(12, 1679));
  });

  it('never moves the count back within one attempt', () => {
    const shown = { phase: mediaPhase(1100, 1679), phase_progress: { task_key: KEY, engine_revision: 'engine-1', completed: 1100, total: 1679 } };
    expect(followBuildProgress(job(shown), KEY, task({ media_cursor: 1000, media_checkpoint_at: start + 60_000 }))).toBeNull();
  });

  it('does not keep the count of a previous attempt after the engine update reran the task', () => {
    const shown = { phase: mediaPhase(1100, 1679), phase_progress: { task_key: KEY, engine_revision: 'engine-1', completed: 1100, total: 1679 } };
    expect(followBuildProgress(job(shown), KEY, task({ engine_revision: 'engine-2', media_cursor: 300 }))?.phase).toBe(mediaPhase(300, 1679));
  });

  it('leaves later phases, other steps and finished steps alone', () => {
    expect(followBuildProgress(job({ phase: 'uploading static files to the Hosting Group' }), KEY, task({ media_cursor: 1679 }))).toBeNull();
    expect(followBuildProgress(job({ git_publication: { build_task_key: KEY, verification_task_key: 'b'.repeat(64) } }), KEY, task({ media_cursor: 5 }))).toBeNull();
    expect(followBuildProgress(job({ git_publication: { build_task_key: 'c'.repeat(64) } }), KEY, task({ media_cursor: 5 }))).toBeNull();
    expect(followBuildProgress(job(), KEY, task({ status: 'completed', media_cursor: 1679 }))).toBeNull();
    expect(followBuildProgress(job({ status: 'failed' }), KEY, task({ media_cursor: 5 }))).toBeNull();
  });

  it('keeps the queue message while the step waits and replaces it once a runner claimed it', () => {
    const waiting = job({ phase: 'waiting for Cloudflare to start a runner', build_wait: { key: KEY, phase: 'waiting for Cloudflare to start a runner', resume_phase: mediaPhase(0, 1679) } });
    expect(followBuildProgress(waiting, KEY, task({ status: 'queued', media_cursor: 400 }))).toBeNull();
    expect(followBuildProgress(waiting, KEY, task({ media_cursor: 400 }))?.phase).toBe(mediaPhase(400, 1679));
  });
});

describe('publication status reads and checkpoints', () => {
  const config = { revision: 'engine-1' };
  const identity = (): BuildIdentity => ({ protocol: BUILD_PROTOCOL, org_id: 'org', site_id: 'site', version_id: 'main', job_id: 'job',
    publication_id: 'a'.repeat(64), source_sha256: 'b'.repeat(64), commit: 'c'.repeat(40), branch: 'main', node_version: BUILD_RUNTIME });
  const queue = () => new OrganizationBuildQueue(getStore(), () => now);
  const jobPath = paths.deploy('org', 'site', 'job');
  async function enqueue(total: number) {
    const { key } = await queue().enqueue(identity(), config.revision, total);
    await getStore().setDoc(buildInputPath('org', key), { kind: 'publication', provider: 'cloudflare', source_key: 'source', storage_account_id: 'a'.repeat(32), dispatch_id: 'dispatch' } satisfies BuildInput);
    await getStore().setDoc(jobPath, { id: 'job', status: 'running', version_id: 'main', phase: mediaPhase(0, total), coordinator_observed_at: new Date(start).toISOString(),
      git_publication: { build_task_key: key, build_provider: 'cloudflare' } });
    return key;
  }

  beforeEach(async () => {
    makeTmpFixtures(); await resetDatastore();
    now = start; vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(start);
  });
  afterEach(() => { vi.useRealTimers(); });

  it('saves the checkpointed count on the job and reports phase and build_progress together', async () => {
    const key = await enqueue(250);
    const claim = (await queue().claim('org', config.revision, BUILD_PROTOCOL))!;
    advance(60_000);
    await queue().checkpointMedia('org', key, claim.lease_id, claim.token, 100, false, true);
    await recordCheckpointPhase('org', key);
    expect(await getStore().getDoc(jobPath)).toMatchObject({ phase: mediaPhase(100, 250), coordinator_observed_at: new Date(now).toISOString(),
      phase_progress: { task_key: key, engine_revision: 'engine-1', completed: 100, total: 250 } });

    // A job whose saved phase is older still reads in step with build_progress.
    await getStore().updateDoc(jobPath, { phase: mediaPhase(0, 250), phase_progress: null });
    advance(60_000);
    await queue().checkpointMedia('org', key, claim.lease_id, claim.token, 200, false, true);
    const status = await publicationStatus('org', 'site', (await getStore().getDoc<any>(jobPath))!);
    expect(status.build_progress).toMatchObject({ step: 'preparing_media', completed: 200, total: 250 });
    expect(status.job).toMatchObject({ phase: mediaPhase(200, 250), coordinator_observed_at: new Date(now).toISOString() });
  });

  it('does not overwrite a phase the coordinator moved on to', async () => {
    const key = await enqueue(250);
    const claim = (await queue().claim('org', config.revision, BUILD_PROTOCOL))!;
    await queue().checkpointMedia('org', key, claim.lease_id, claim.token, 100, false, true);
    await getStore().updateDoc(jobPath, { phase: 'uploading static files to the Hosting Group' });
    await recordCheckpointPhase('org', key);
    expect(await getStore().getDoc(jobPath)).toMatchObject({ phase: 'uploading static files to the Hosting Group' });
  });

  it('restores the working phase after a queued media window with the current count', async () => {
    const key = await enqueue(250);
    const first = (await queue().claim('org', config.revision, BUILD_PROTOCOL))!;
    // The window ends: the step is queued again from its saved position and the job shows the queue message.
    await queue().checkpointMedia('org', key, first.lease_id, first.token, 100);
    await waitForBuild(jobPath, 'org', key);
    const waiting = (await getStore().getDoc<any>(jobPath))!;
    expect(waiting.build_wait).toMatchObject({ key, resume_phase: mediaPhase(0, 250) });
    advance(60_000);
    const next = (await queue().claim('org', config.revision, BUILD_PROTOCOL))!;
    await queue().checkpointMedia('org', key, next.lease_id, next.token, 150, false, true);
    await waitForBuild(jobPath, 'org', key);
    expect(await getStore().getDoc(jobPath)).toMatchObject({ phase: mediaPhase(150, 250), build_wait: null });
    expect((await getStore().getDoc<BuildTask>(`${buildTasksPath('org')}/${key}`))!.media_checkpoint_at).toBe(now);
  });
});
