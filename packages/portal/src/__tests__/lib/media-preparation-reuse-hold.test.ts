import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { getStore } from '../../lib/datastore';
import { completedBuild, enqueueBuild, mediaPreparationProofPath, mediaReuseHoldPath } from '../../lib/builds/jobs';
import { buildTasksPath } from '../../lib/builds/queue';
import { buildInputPath, type EngineConfiguration } from '../../lib/builds/state';
import { mediaPreparationScope } from '../../../../../scripts/fixtures/static-publication/media-preparation.mjs';

const mocks = vi.hoisted(() => ({ put: vi.fn(), dispatch: vi.fn(async () => 'dispatch-1') }));
vi.mock('../../lib/builds/storage', () => ({ buildStorage: async (_org: string, work: any) => work({ account: 'a'.repeat(32), put: mocks.put, stream: () => null }) }));
vi.mock('../../lib/builds/artifact-stream', () => ({ inspectArtifact: async () => ({ files: {} }) }));
vi.mock('../../lib/publishing/cloudflare-oauth', () => ({ cloudflareClient: async () => async () => ({ status: 'stopped' }) }));
vi.mock('../../lib/builds/cloudflare', () => ({ dispatchCloudflareBuild: mocks.dispatch }));

const config = { revision: 'engine-1', account_id: 'a'.repeat(32), worker_tag: 'worker', trigger_uuid: 'trigger', runner_commit: 'c'.repeat(40), status: 'ready' } as EngineConfiguration;
const identity = (job: string) => ({ org_id: 'org', site_id: 'site', version_id: 'main', job_id: job, publication_id: 'b'.repeat(64), commit: 'c'.repeat(40), branch: 'main' });
const manifest = { account_id: 'account', original_bucket: 'private', public_bucket: 'public', site_prefix: 'media/site', entries: [1, 2, 3].map(index => ({
  id: `m${index}`, source_key: `private/media/site/originals/${index}`, public_key: `media/site/${index}.jpg`, public_path: `/${index}.jpg`,
  sha256: String(index).repeat(64), mime_type: 'image/jpeg', size_bytes: 100 + index, aliases: [] })) };
// A frozen publication whose earlier verified publication proves the same media scope: preparation may be skipped.
const publication = { settings: {}, contentTypes: [], media_manifest: manifest } as any;
publication.media_preparation_scope = { ...mediaPreparationScope(publication), reused: true, cursor: 3 };
const files = { 'packages/site-template/src/lib/publication-validation.mjs': 'export const SEO_VALIDATOR_VERSION = 1;', 'publication-manifest.json': '{"files":{}}',
  'publication.json': JSON.stringify(publication), 'scripts/media.mjs': 'export async function prepareMediaBatch(publication, root, cursor = 0, { materialize = false } = {}) {}' };
let clock = 1_800_000_000_000;
const publish = (job: string) => enqueueBuild(config, identity(job), files);
const finish = (key: string, update: Record<string, unknown>) => getStore().updateDoc(`${buildTasksPath('org')}/${key}`, update);

beforeEach(async () => { makeTmpFixtures(); await resetDatastore(); vi.clearAllMocks(); vi.spyOn(Date, 'now').mockImplementation(() => clock += 1000); });
afterEach(() => vi.restoreAllMocks());

it('prepares again after a reusing build found prepared media missing, until a full preparation completes', async () => {
  const first = await publish('job-1');
  expect(first.task).toMatchObject({ media_total: 3, media_reused: 3, media_cursor: 3 });
  // A prepared variant was removed after the proving publication: materialization fails.
  await finish(first.key, { status: 'failed', error_code: 'media_build_process_exit_1',
    error_detail: { cause: 'Error: Prepared media is unavailable. Redeploy to prepare the missing variant.', lines: [] } });
  await expect(completedBuild('org', first.key)).rejects.toMatchObject({ code: 'media_build_process_exit_1' });

  // The redeploy the message asks for prepares instead of reusing the same proof.
  const second = await publish('job-2');
  expect(second.task).toMatchObject({ media_total: 3, media_reused: 0, media_cursor: 0 });
  expect(await getStore().getDoc(mediaReuseHoldPath('org', 'site'))).toMatchObject({ held: true, failed_task: first.key });
  // Still held while that preparation has not completed.
  expect((await publish('job-3')).task).toMatchObject({ media_reused: 0 });

  await finish(second.key, { status: 'completed', media_cursor: 3, artifact_key: 'artifact', artifact_sha256: 'd'.repeat(64) });
  expect(await completedBuild('org', second.key)).toMatchObject({ task: { status: 'completed' } });
  expect((await publish('job-4')).task).toMatchObject({ media_reused: 3 });
  // Reading the older failure again does not undo the newer full preparation.
  await expect(completedBuild('org', first.key)).rejects.toMatchObject({ code: 'media_build_process_exit_1' });
  expect((await publish('job-5')).task).toMatchObject({ media_reused: 3 });
});

it('keeps the hold through failures outside the media stage and through completed verification steps', async () => {
  const first = await publish('job-1');
  await finish(first.key, { status: 'failed', error_code: 'media_build_process_exit_1' });
  await completedBuild('org', first.key).catch(() => {});
  const second = await publish('job-2');
  expect(second.task).toMatchObject({ media_reused: 0 });
  // A verification step counts its checks in media_total; it prepared no media.
  await getStore().updateDoc(buildInputPath('org', second.key), { kind: 'static_verification' });
  await finish(second.key, { status: 'completed', media_cursor: 3, artifact_key: 'artifact', artifact_sha256: 'd'.repeat(64) });
  await completedBuild('org', second.key);
  expect((await publish('job-3')).task).toMatchObject({ media_reused: 0 });
});

it('does not hold a Site whose reusing build failed after the media stage', async () => {
  const first = await publish('job-1');
  await finish(first.key, { status: 'failed', error_code: 'rendering_build_process_exit_1' });
  await completedBuild('org', first.key).catch(() => {});
  expect((await publish('job-2')).task).toMatchObject({ media_reused: 3 });
});

// A publication without an earlier verified one: nothing in the frozen source proves its preparation.
const unproven = { settings: {}, contentTypes: [], media_manifest: manifest } as any;
unproven.media_preparation_scope = { ...mediaPreparationScope(unproven), reused: false, cursor: 0 };
const unprovenFiles = { ...files, 'publication.json': JSON.stringify(unproven) };
const publishUnproven = (job: string, options = {}) => enqueueBuild(config, identity(job), unprovenFiles, 'publication', options);

it('reuses the media a failed build prepared when the unchanged publication is retried', async () => {
  const first = await publishUnproven('job-1');
  expect(first.task).toMatchObject({ media_total: 3, media_reused: 0, media_cursor: 0 });
  // Preparation finished; the build then failed after rendering, while uploading.
  await finish(first.key, { status: 'failed', media_cursor: 3, error_code: 'artifact_unsafe_build_work_file' });
  await expect(completedBuild('org', first.key)).rejects.toMatchObject({ code: 'artifact_unsafe_build_work_file' });
  expect(await getStore().getDoc(mediaPreparationProofPath('org', 'site'))).toMatchObject({ ...mediaPreparationScope(unproven), task: first.key });

  // Publishing the same content again skips preparation; materialization still verifies every file.
  const second = await publishUnproven('job-2');
  expect(second.task).toMatchObject({ media_total: 3, media_reused: 3, media_cursor: 3 });

  // The same frozen build run again after an engine update keeps its finished preparation too.
  const retried = await publishUnproven('job-1', { requeueFailed: true });
  expect(retried.key).toBe(first.key);
  expect(retried.task).toMatchObject({ status: 'queued', media_reused: 3, media_cursor: 3 });

  // Prepared media that went missing removes the proof and holds the Site to a full preparation.
  await finish(second.key, { status: 'failed', error_code: 'media_build_process_exit_1' });
  await completedBuild('org', second.key).catch(() => {});
  expect(await getStore().getDoc(mediaPreparationProofPath('org', 'site'))).toBeNull();
  expect((await publishUnproven('job-3')).task).toMatchObject({ media_reused: 0, media_cursor: 0 });
});

it('does not reuse media whose build failed before preparation finished, or a different media scope', async () => {
  const first = await publishUnproven('job-1');
  await finish(first.key, { status: 'failed', media_cursor: 2, error_code: 'media_build_process_timeout' });
  await completedBuild('org', first.key).catch(() => {});
  expect((await publishUnproven('job-2')).task).toMatchObject({ media_reused: 0 });
  const retried = await publishUnproven('job-1', { requeueFailed: true });
  expect(retried.task).toMatchObject({ media_reused: 0, media_cursor: 0 });

  const other = await publishUnproven('job-3');
  await finish(other.key, { status: 'failed', media_cursor: 3, error_code: 'rendering_build_process_exit_1' });
  await completedBuild('org', other.key).catch(() => {});
  const changed = { ...unproven, media_manifest: { ...manifest, entries: manifest.entries.slice(0, 2) } };
  const task = await enqueueBuild(config, identity('job-4'), { ...files, 'publication.json': JSON.stringify(changed) });
  expect(task.task).toMatchObject({ media_total: 2, media_reused: 0 });
});
