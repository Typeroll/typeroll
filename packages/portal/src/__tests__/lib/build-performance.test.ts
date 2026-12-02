import { beforeEach, expect, it, vi } from 'vitest';
import { paths, type DeployJob } from '@typeroll/shared';
import { getStore } from '../../lib/datastore';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { buildReport } from '../../lib/builds/contract.mjs';
import { buildInputPath, engineConfigurationPath } from '../../lib/builds/state';
import { attachBuildPerformance, performanceFromLog } from '../../lib/builds/performance';
const provider = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock('../../lib/publishing/cloudflare-oauth', () => ({ cloudflareClient: async () => provider.read }));
const key = 'a'.repeat(64), account = 'b'.repeat(32), jobPath = paths.deploy('org', 'site', 'job');
const media = { reused_files: 1217, reused_bytes: 300 * 1024 * 1024, materialization_ms: 1200, rendering_ms: 52000 };
const job = () => ({ id: 'job', version_id: 'branch', status: 'succeeded', git_publication: { build_task_key: key } }) as unknown as DeployJob;
const result = (id = 'job') => 'TYPEROLL_BUILD_RESULT ' + JSON.stringify({ status: 'completed', job: id, media_report: { ...media, token: 'must not escape' }, untrusted: 'https://secret.invalid/?token=secret' });
beforeEach(async () => {
  makeTmpFixtures(); await resetDatastore(); vi.clearAllMocks();
  await getStore().setDoc(jobPath, job());
  await getStore().setDoc(`organizations/org/build_tasks/${key}`, { status: 'completed', identity: { org_id: 'org', site_id: 'site', version_id: 'branch', job_id: 'job' } });
  await getStore().setDoc(buildInputPath('org', key), { dispatch_id: 'build', storage_account_id: account });
  await getStore().setDoc(engineConfigurationPath('org'), { account_id: account });
  provider.read.mockResolvedValue({ lines: [[1, result()]], truncated: false });
});
it('whitelists bounded diagnostics and leaves absent phases unmeasured', () => {
  expect(buildReport({ format: 1, source: 'runner', phases: { media: 1200, artifact: -1, token: 4 }, total_ms: Infinity, media })).toEqual({ format: 1, source: 'runner', phases: { media: 1200 }, media });
  expect(buildReport({ format: 1, source: 'runner', phases: { media: 'secret' } })).toBeUndefined();
  expect(performanceFromLog([result('different'), '{malformed}'], 'job')).toBeUndefined();
  expect(performanceFromLog([result()], 'job')).toEqual({ format: 1, source: 'provider_log', phases: {}, media });
});
it('retrieves older engine metrics once without starting a build or exposing raw logs', async () => {
  const attached = await attachBuildPerformance('org', 'site', job());
  expect(attached.build_report).toEqual({ format: 1, source: 'provider_log', phases: {}, media });
  expect(provider.read).toHaveBeenCalledExactlyOnceWith(`/accounts/${account}/builds/builds/build/logs`);
  expect(JSON.stringify(attached)).not.toMatch(/secret|token/);
  expect((await getStore().getDoc<any>(jobPath)).build_report).toEqual(attached.build_report);
  await attachBuildPerformance('org', 'site', attached);
  expect(provider.read).toHaveBeenCalledOnce();
});
it.each(['org_id', 'site_id', 'version_id', 'job_id'])('refuses a task outside the selected identity: %s', async field => {
  await getStore().updateDoc(`organizations/org/build_tasks/${key}`, { identity: { org_id: 'org', site_id: 'site', version_id: 'branch', job_id: 'job', [field]: 'other' } });
  expect((await attachBuildPerformance('org', 'site', job())).build_report).toBeUndefined();
  expect(provider.read).not.toHaveBeenCalled();
});
it('keeps successful status when diagnostics are unavailable and avoids active jobs', async () => {
  provider.read.mockRejectedValue(Error('provider unavailable'));
  expect(await attachBuildPerformance('org', 'site', job())).toEqual(job());
  provider.read.mockClear();
  await attachBuildPerformance('org', 'site', { ...job(), status: 'running' });
  expect(provider.read).not.toHaveBeenCalled();
});


it('retains only bounded media-batching operation counters and keeps old reports compatible', () => {
  const media = { reused_files: 0, reused_bytes: 0, materialization_ms: 20, rendering_ms: 30 };
  const batching = { prepasses: 1, grant_requests: 2, sandbox_starts: 3, skipped_windows: 2 };
  const result = buildReport({ format: 1, source: 'runner', phases: {}, media: { ...media, batching: { ...batching, token: 'private', url: 'https://private.invalid' } } });
  expect(result?.media).toEqual({ ...media, batching });
  expect(buildReport({ format: 1, source: 'runner', phases: {}, media })?.media).toEqual(media);
  for (const invalid of [-1, 0.1, Infinity, 100001, 'private', undefined]) {
    expect(buildReport({ format: 1, source: 'runner', phases: {}, media: { ...media, batching: { ...batching, prepasses: invalid } } })?.media).toEqual(media);
  }
});

it('retains known cache formats without inventing a format for older reports', () => {
  const report = (format?: unknown) => ({ format: 1, source: 'runner', phases: { dependencies: 9 },
    dependencies: { cache: 'hit', bytes: 42, ...(format === undefined ? {} : { format }), token: 'private' } });
  for (const format of [2, 3]) expect(buildReport(report(format))?.dependencies).toEqual({ cache: 'hit', bytes: 42, format });
  for (const format of [undefined, '3', 0, 4, Infinity, null, false]) {
    expect(buildReport(report(format))?.dependencies).toEqual({ cache: 'hit', bytes: 42 });
  }
});
