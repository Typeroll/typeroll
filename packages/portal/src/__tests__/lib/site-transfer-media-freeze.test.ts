// While a site transfer executes, nothing writes the site's media: upload
// links take no file, the site's migration and preparation wait, and its
// media chain is postponed. A transfer waits for media work that started
// before the freeze (siteMediaWorkBusy), and a target that shares the
// source's media id counts as sharing it before its site document exists.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ enqueue: vi.fn(async (..._args: any[]) => ({ key: 'task' })), completed: vi.fn(), copy: vi.fn() }));
vi.mock('../../lib/builds/jobs', () => ({ enqueueBuild: mocks.enqueue, completedBuild: mocks.completed }));
vi.mock('../../lib/publishing/source-tree', () => ({ publicationSourceTree: vi.fn(async (publication: unknown) => ({ 'publication.json': JSON.stringify(publication) })) }));
vi.mock('../../lib/media/remote-transfer', () => ({ copyWithTransferService: mocks.copy, remoteTransfersEnabled: vi.fn(async () => false) }));
import { BUILD_RUNTIME } from '../../lib/builds/contract.mjs';
import { SITE_TRANSFER_FROZEN_MESSAGE, paths } from '@typeroll/shared';
import { getStore } from '../../lib/datastore';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { connectionPath, sealCredentials } from '../../lib/publishing/connections';
import { engineConfigurationPath } from '../../lib/builds/state';
import { buildTasksPath } from '../../lib/builds/queue';
import { createUploadLink, openUploadLink, receiveUploadLinkFile } from '../../lib/media/upload-links';
import { mediaMigrationPaths, retryMediaMigration, runMediaMigrationBatch, SITE_TRANSFER_MIGRATION_WAIT_MS } from '../../lib/publishing/media-migration';
import { mediaPreparationPath, requestMediaPreparation, runPendingMediaPreparation } from '../../lib/media/preparation';
import { enqueueMediaMigration, mediaChainSource } from '../../lib/publishing/media-migration-queue';
import { workPath, type ScheduledWork } from '../../lib/scheduling/index';
import { executeScheduledWork } from '../../lib/scheduling/worker';
import { siteMediaWorkBusy } from '../../lib/media/site-media-work';
import { sitesSharingMediaId } from '../../lib/media/site-media-sweep';

const sitePath = paths.site('org', 'site');
const imagePath = `${paths.media('org', 'site')}/image`;
const freeze = () => getStore().updateDoc(sitePath, { transfer: { id: 't1', status: 'executing', started_at: new Date().toISOString() } });
const thaw = () => getStore().updateDoc(sitePath, { transfer: null });
const id = (path: string) => path.split('/').pop()!;

beforeEach(async () => {
  makeTmpFixtures(); await resetDatastore(); vi.clearAllMocks();
  vi.stubEnv('PORTAL_PUBLIC_URL', 'https://cms.example.com');
  vi.stubEnv('INTEGRATIONS_SECRET_KEY', 'synthetic-encryption-key-for-tests-only-32chars');
  await getStore().setDoc(sitePath, { name: 'Site', media_id: 'abcdefghij', media_prefix: 'site-prefix', publishing_mode: 'customer_git' });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

describe('upload links', () => {
  it('makes no link for a frozen site', async () => {
    await freeze();
    await expect(createUploadLink({ orgId: 'org', siteId: 'site', actor: 'test' }))
      .rejects.toMatchObject({ status: 409, code: 'site_transfer_in_progress', message: SITE_TRANSFER_FROZEN_MESSAGE });
    expect(await getStore().listDocs('media_upload_links')).toHaveLength(0);
  });

  it('refuses a file for a site frozen after its link was made, and keeps the link for later', async () => {
    const link = await createUploadLink({ orgId: 'org', siteId: 'site', actor: 'test' });
    const opened = await openUploadLink(link.upload_url.split('/upload/')[1]);
    expect(opened).not.toBeNull();
    await freeze();
    await expect(receiveUploadLinkFile(opened!, { bytes: new TextEncoder().encode('GIF89a'), contentType: 'image/png', filename: 'a.png' }))
      .rejects.toMatchObject({ status: 409, code: 'site_transfer_in_progress', message: SITE_TRANSFER_FROZEN_MESSAGE });
    expect(await getStore().listDocs(paths.media('org', 'site'))).toHaveLength(0);
    // Not claimed: the link still takes its file once the transfer has finished.
    expect(await getStore().getDoc(`media_upload_links/${link.link_id}/claims/file`)).toBeNull();
    expect(await getStore().getDoc(`media_upload_links/${link.link_id}`)).toMatchObject({ status: 'waiting' });
  });
});

describe('media migration', () => {
  const job = mediaMigrationPaths.site('org', 'site');
  const storedImage = { filename: 'image.png', mime_type: 'image/png', r2_key: 'original', sha256: 'a'.repeat(64), cdn_url: 'https://cms.example.com/old.png',
    storage: { provider: 'draft_r2', account_id: 'b'.repeat(32), bucket: 'private-drafts', key: 'original', state: 'ready', generation: 'draft' } };
  beforeEach(async () => {
    await getStore().setDoc(connectionPath('org', 'cloudflare'), { revision: 'connected', status: 'connected', media_ready: true,
      cloudflare: { account_id: 'a'.repeat(32), bucket: 'customer-private', public_bucket: 'customer-public' },
      encrypted_credentials: sealCredentials('org', 'cloudflare', { access_key_id: 'synthetic-key', secret_access_key: 'synthetic-secret' }) });
    await getStore().setDoc(imagePath, storedImage);
    await getStore().setDoc(job, { org_id: 'org', site_id: 'site', scope: 'site', state: 'queued', copied_files: 0, copied_bytes: 0, pending_files: 0,
      lease_id: null, lease_until: 0, request_id: 'request', cursor: { site: 'site', media: '', phase: 'copying' } });
  });

  it('writes nothing for a frozen site and stays queued, with its cursor, until the transfer has finished', async () => {
    await freeze();
    const before = Date.now();
    await runMediaMigrationBatch('org', 'site');
    expect(mocks.copy).not.toHaveBeenCalled();
    expect(await getStore().getDoc(imagePath)).toMatchObject(storedImage);
    expect(await getStore().listDocs(`${sitePath}/media_transfers`)).toHaveLength(0);
    const saved = await getStore().getDoc<any>(job);
    expect(saved).toMatchObject({ state: 'queued', lease_id: null, lease_until: 0, cursor: { site: 'site', phase: 'copying' } });
    expect(saved.retry_at).toBeGreaterThanOrEqual(before + SITE_TRANSFER_MIGRATION_WAIT_MS);
  });

  it('releases the lease without writing when the site froze while the lease was taken', async () => {
    const store = getStore(), compare = store.compareAndUpdateDoc.bind(store);
    vi.spyOn(store, 'compareAndUpdateDoc').mockImplementation(async (path, predicate, patch) => {
      if (path === job && (patch as any).state === 'running') await freeze();
      return compare(path, predicate, patch);
    });
    await runMediaMigrationBatch('org', 'site');
    expect(mocks.copy).not.toHaveBeenCalled();
    expect(await store.getDoc(imagePath)).toMatchObject(storedImage);
    expect(await store.getDoc<any>(job)).toMatchObject({ state: 'queued', lease_id: null, lease_until: 0 });
    expect((await store.getDoc<any>(job)).retry_at).toBeGreaterThan(Date.now());
  });

  it('does not release set-aside files of a frozen site on a retry', async () => {
    await getStore().updateDoc(job, { state: 'failed' });
    await getStore().updateDoc(imagePath, { migration_failed: true, migration_error: { code: 'media_transfer_unavailable', message: 'x', at: 'now' } });
    await freeze();
    await retryMediaMigration('org');
    expect(await getStore().getDoc(imagePath)).toMatchObject({ migration_failed: true });
    expect(await getStore().getDoc(job)).toMatchObject({ state: 'failed' });
  });
});

describe('media preparation', () => {
  const prepJob = mediaPreparationPath('org', 'site');
  beforeEach(async () => {
    const store = getStore();
    await store.setDoc(engineConfigurationPath('org'), { revision: 'engine', status: 'ready', media_preparation: true, node_version: BUILD_RUNTIME, runner_commit: 'a'.repeat(40) });
    await store.setDoc(connectionPath('org', 'cloudflare'), { status: 'connected', media_ready: true, cloudflare: { account_id: 'a'.repeat(32), bucket: 'private', public_bucket: 'public' } });
    await store.setDoc(imagePath, { mime_type: 'image/png', sha256: 'b'.repeat(64), storage: { provider: 'organization_r2', state: 'ready', key: 'private/original' } });
    await requestMediaPreparation('org', 'site');
    await store.updateDoc(prepJob, { next_at: 0 });
  });

  it('skips a frozen site: pending, no lease, no round', async () => {
    await freeze();
    const store = getStore(), compare = vi.spyOn(store, 'compareAndUpdateDoc');
    expect(await runPendingMediaPreparation('org')).toBe(true);
    expect(compare.mock.calls.filter(([path]) => path === prepJob)).toHaveLength(0);
    expect(mocks.enqueue).not.toHaveBeenCalled();
    expect(await store.getDoc(prepJob)).toMatchObject({ state: 'queued', lease: null, lease_until: 0 });
    // Once the transfer has finished, the round starts.
    await thaw();
    expect(await runPendingMediaPreparation('org')).toBe(true);
    expect(mocks.enqueue).toHaveBeenCalledOnce();
  });

  it('writes no completion of an in-flight round while frozen, and writes it afterwards', async () => {
    const store = getStore();
    await runPendingMediaPreparation('org');
    expect(await store.getDoc(prepJob)).toMatchObject({ state: 'running', task: 'task' });
    mocks.completed.mockResolvedValue({ task: {}, files: {} });
    await freeze();
    expect(await runPendingMediaPreparation('org')).toBe(true);
    expect(mocks.completed).not.toHaveBeenCalled();
    expect((await store.getDoc<any>(imagePath)).preparation).toBeUndefined();
    expect(await store.getDoc(prepJob)).toMatchObject({ state: 'running', task: 'task', lease: null, lease_until: 0 });
    await thaw();
    await runPendingMediaPreparation('org');
    expect(await store.getDoc(imagePath)).toMatchObject({ preparation: { state: 'ready', source_sha256: 'b'.repeat(64) } });
  });

  it('takes no round when the site froze while the lease was taken', async () => {
    const store = getStore(), compare = store.compareAndUpdateDoc.bind(store);
    vi.spyOn(store, 'compareAndUpdateDoc').mockImplementation(async (path, predicate, patch) => {
      if (path === prepJob && typeof (patch as any).lease === 'string') await freeze();
      return compare(path, predicate, patch);
    });
    expect(await runPendingMediaPreparation('org')).toBe(true);
    expect(mocks.enqueue).not.toHaveBeenCalled();
    expect(await store.getDoc(prepJob)).toMatchObject({ state: 'queued', lease: null, lease_until: 0 });
  });
});

describe('media chain', () => {
  const chainPath = (siteId?: string) => workPath(mediaChainSource('org', siteId), 'media_chain');
  const chainRecords = async () => (await getStore().listDocs<{ key: string; deliveries: number }>('scheduling_chains'));

  it('postpones a site chain while the site moves, keeping the chain generation', async () => {
    await enqueueMediaMigration('org', 0, 'site');
    const work = await getStore().getDoc<ScheduledWork>(chainPath('site'));
    expect(work).toMatchObject({ kind: 'media_chain', payload: { org_id: 'org', site_id: 'site' } });
    await freeze();
    const now = Date.now() + 1_000;
    await executeScheduledWork(id(chainPath('site')), work!.generation, new Date(now));
    const postponed = await getStore().getDoc<ScheduledWork>(chainPath('site'));
    expect(postponed).toMatchObject({ generation: work!.generation, due_at: now + 120_000, lease_owner: null });
    expect((await chainRecords()).find(record => record.key === 'media:org:site')).toMatchObject({ deliveries: 0 });
    await thaw();
    await executeScheduledWork(id(chainPath('site')), work!.generation, new Date(now + 120_000));
    expect((await chainRecords()).find(record => record.key === 'media:org:site')).toMatchObject({ deliveries: 1 });
  });

  it('runs an organization chain while one of its sites moves', async () => {
    await freeze();
    await enqueueMediaMigration('org');
    const work = await getStore().getDoc<ScheduledWork>(chainPath());
    await executeScheduledWork(id(chainPath()), work!.generation, new Date(Date.now() + 1_000));
    expect((await chainRecords()).find(record => record.key === 'media:org')).toMatchObject({ deliveries: 1 });
  });
});

describe('siteMediaWorkBusy', () => {
  const now = Date.now();
  const migration = (state: string, leaseUntil: number) => ({ org_id: 'org', state, lease_id: 'lease', lease_until: leaseUntil, copied_files: 0, copied_bytes: 0, pending_files: 0 });
  const preparation = (fields: Record<string, unknown>) => ({ org: 'org', site: 'site', state: 'queued', request: 'r', lease: null, lease_until: 0, next_at: 0, ...fields });

  it('is idle without media work, and after it ended', async () => {
    expect(await siteMediaWorkBusy('org', 'site', now)).toBeNull();
    await getStore().setDoc(mediaMigrationPaths.site('org', 'site'), migration('running', now - 1));
    await getStore().setDoc(mediaMigrationPaths.organization('org'), migration('complete', 0));
    await getStore().setDoc(mediaPreparationPath('org', 'site'), preparation({ state: 'complete' }));
    expect(await siteMediaWorkBusy('org', 'site', now)).toBeNull();
  });

  it('is busy while the site migration holds its lease', async () => {
    await getStore().setDoc(mediaMigrationPaths.site('org', 'site'), migration('running', now + 60_000));
    expect(await siteMediaWorkBusy('org', 'site', now)).toMatchObject({ code: 'media_migration_running', details: { scope: 'site' }, message: expect.stringContaining('transfer continues') });
    // Another site's migration does not hold this one up.
    expect(await siteMediaWorkBusy('org', 'other', now)).toBeNull();
  });

  it('is busy while the organization migration holds its lease', async () => {
    await getStore().setDoc(mediaMigrationPaths.organization('org'), migration('running', now + 60_000));
    expect(await siteMediaWorkBusy('org', 'site', now)).toMatchObject({ code: 'media_migration_running', details: { scope: 'organization' } });
  });

  it('is busy while a preparation round holds its lease', async () => {
    await getStore().setDoc(mediaPreparationPath('org', 'site'), preparation({ lease: 'lease', lease_until: now + 60_000 }));
    expect(await siteMediaWorkBusy('org', 'site', now)).toMatchObject({ code: 'media_preparation_running', message: expect.stringContaining('transfer continues') });
  });

  it('is busy while a preparation build is in flight, not once it has ended', async () => {
    const taskPath = `${buildTasksPath('org')}/task`;
    await getStore().setDoc(mediaPreparationPath('org', 'site'), preparation({ state: 'running', task: 'task', total: 4 }));
    for (const status of ['queued', 'running']) {
      await getStore().setDoc(taskPath, { status, media_cursor: 1, media_total: 4 });
      expect(await siteMediaWorkBusy('org', 'site', now)).toMatchObject({ code: 'media_preparation_running', details: { build_task: 'task', build_status: status, completed: 1, total: 4 } });
    }
    // Its records are written after the transfer: an ended build does not hold the transfer up.
    for (const status of ['completed', 'failed', 'cancelled']) {
      await getStore().setDoc(taskPath, { status });
      expect(await siteMediaWorkBusy('org', 'site', now)).toBeNull();
    }
  });
});

describe('sitesSharingMediaId', () => {
  const transfer = (status: string, fields: Record<string, unknown> = {}) => ({ schema_version: 1, status, source_org_id: 'org', source_site_id: 'site',
    target_org_id: 'target', target_site_id: 'moved', ...fields });
  beforeEach(async () => {
    await getStore().setDoc('organizations/org', { name: 'Source' });
    await getStore().setDoc('organizations/target', { name: 'Target' });
  });

  it('reports the target of an executing transfer before its site document exists', async () => {
    await getStore().setDoc('site_transfers/t1', transfer('executing'));
    expect(await sitesSharingMediaId('org', 'site', 'abcdefghij')).toEqual([{ org_id: 'target', site_id: 'moved' }]);
    expect(await sitesSharingMediaId('org', 'site', 'zzzzzzzzzz')).toEqual([]);
  });

  it('reads the media id from the target once the source is gone, and never reports the asking site', async () => {
    await getStore().setDoc('site_transfers/t1', transfer('executing'));
    await getStore().setDoc(paths.site('target', 'moved'), { name: 'Moved', media_id: 'abcdefghij' });
    await getStore().deleteDoc(sitePath);
    expect(await sitesSharingMediaId('other', 'x', 'abcdefghij')).toEqual([{ org_id: 'target', site_id: 'moved' }]);
    expect(await sitesSharingMediaId('target', 'moved', 'abcdefghij')).toEqual([]);
  });

  it('reports the target once, whether found by its document or by the transfer', async () => {
    await getStore().setDoc('site_transfers/t1', transfer('executing'));
    await getStore().setDoc(paths.site('target', 'moved'), { name: 'Moved', media_id: 'abcdefghij' });
    expect(await sitesSharingMediaId('org', 'site', 'abcdefghij')).toEqual([{ org_id: 'target', site_id: 'moved' }]);
  });

  it('ignores transfers that are not executing', async () => {
    await getStore().setDoc('site_transfers/t1', transfer('pending'));
    await getStore().setDoc('site_transfers/t2', transfer('completed', { target_site_id: 'done' }));
    expect(await sitesSharingMediaId('org', 'site', 'abcdefghij')).toEqual([]);
  });
});
