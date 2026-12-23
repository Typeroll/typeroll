// One publication at a time, and at most one waiting behind it.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { paths, type DeployJob } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { getStore, withStore, type ReadWriteStore } from '../../lib/datastore';
import { workPath, type ScheduledWork } from '../../lib/scheduling/index';
import { executeScheduledWork, wakePendingSite } from '../../lib/scheduling/worker';

vi.mock('../../lib/publishing/readiness', async original => ({ ...await original<object>(), assertPublishingReady: vi.fn(async () => ({ ready: true })) }));
import { joinWaitingPublication, requestPublication, WAITING_PHASE, type PublicationRequest } from '../../lib/deploy/request-publication';

const ORG = 'org', SITE = 'site';
const ask = (over: Partial<PublicationRequest> = {}): PublicationRequest => ({ orgId: ORG, siteId: SITE, versionId: 'main', environment: 'production', triggeredBy: 'one', ...over });
const jobs = () => getStore().listDocs<DeployJob>(paths.deploys(ORG, SITE));
const job = (id: string) => getStore().getDoc<DeployJob>(paths.deploy(ORG, SITE, id));
const put = (id: string, over: Record<string, unknown> = {}) => getStore().setDoc(paths.deploy(ORG, SITE, id), { version_id: 'main', environment: 'production', status: 'queued', started_at: new Date().toISOString(), triggered_by: 'one', ...over });
const dispatch = (id: string) => getStore().getDoc<ScheduledWork>(workPath(paths.deploy(ORG, SITE, id), 'deploy_dispatch'));

beforeEach(async () => {
  makeTmpFixtures(); await resetDatastore();
  await getStore().setDoc(paths.site(ORG, SITE), { name: 'Site' });
});

describe('requestPublication', () => {
  it('starts at once when nothing runs, and a double click is one publication', async () => {
    const first = await requestPublication(ask());
    expect(first).toMatchObject({ joined: false, waiting_for_job_id: null });
    expect(await requestPublication(ask())).toEqual({ job_id: first.job_id, joined: true, waiting_for_job_id: null });
    expect(await jobs()).toHaveLength(1);
    expect((await job(first.job_id))?.joined_by).toBeUndefined();
  });

  it('lets one publication wait behind a running one; every further request joins it', async () => {
    await put('running', { status: 'running', execution_backend: 'customer_git' });
    const waiting = await requestPublication(ask({ triggeredBy: 'two' }));
    expect(waiting).toMatchObject({ joined: false, waiting_for_job_id: 'running' });
    expect(await job(waiting.job_id)).toMatchObject({ status: 'queued', phase: WAITING_PHASE, waiting_for_job_id: 'running' });
    const further = await requestPublication(ask({ triggeredBy: 'three', acceptMissingMedia: true, targets: { targets: [{ url: 'https://example.com' }], production: true } }));
    expect(further).toEqual({ job_id: waiting.job_id, joined: true, waiting_for_job_id: 'running' });
    expect(await job(waiting.job_id)).toMatchObject({ triggered_by: 'two', joined_by: ['three'], accept_missing_media: true, production: true, live_domains_confirmed: true });
    expect(await jobs()).toHaveLength(2);
  });

  it('keeps one publication when two requests arrive at the same moment', async () => {
    await put('running', { status: 'running', execution_backend: 'customer_git' });
    const answers = await Promise.all([1, 2, 3].map(n => requestPublication(ask({ triggeredBy: `person-${n}` }))));
    const queued = (await jobs()).filter(item => item.status === 'queued');
    expect(queued).toHaveLength(1);
    expect(new Set(answers.map(answer => answer.job_id))).toEqual(new Set([queued[0]!.id]));
  });

  it('lets only one of the requests that found nothing to join start a publication', async () => {
    await put('running', { status: 'running', execution_backend: 'customer_git' });
    const store = getStore(), creators = ['compareAndReplaceDoc', 'addDoc', 'setDoc'];
    let looked = 0, release!: () => void, finish!: () => void;
    const allLooked = new Promise<void>(resolve => { release = resolve; }), firstDone = new Promise<void>(resolve => { finish = resolve; });
    // Every request looks for a publication to join before any of them creates one;
    // then the first one finishes completely before the others write.
    const held = (n: number) => new Proxy(store, { get(target, key) {
      const fn = Reflect.get(target, key);
      if (typeof fn !== 'function') return fn;
      let first = true;
      return async (...args: unknown[]) => {
        if (key === 'listDocs' && first) {
          first = false;
          const found = await fn.apply(target, args);
          if (++looked === 3) release();
          await allLooked;
          return found;
        }
        if (creators.includes(String(key))) await (n === 1 ? allLooked : firstDone);
        return fn.apply(target, args);
      };
    } }) as ReadWriteStore;
    const answers = await Promise.all([1, 2, 3].map(n => withStore(held(n), () => requestPublication(ask({ triggeredBy: `person-${n}` }))).finally(() => { if (n === 1) finish(); })));
    const queued = (await jobs()).filter(item => item.status === 'queued');
    expect(queued).toHaveLength(1);
    expect(answers.map(answer => answer.joined)).toEqual([false, true, true]);
    expect(new Set(answers.map(answer => answer.job_id))).toEqual(new Set([queued[0]!.id]));
    expect(queued[0]).toMatchObject({ triggered_by: 'person-1', waiting_for_job_id: 'running' });
    // Both who joined are kept, in whichever order they wrote.
    expect([...queued[0]!.joined_by ?? []].sort()).toEqual(['person-2', 'person-3']);
  });

  it.each([
    ['another version', { version_id: 'redesign' }],
    ['a validation without publishing', { dry_run: true }],
    ['a domain change, which publishes earlier content', { publication_intent: 'domain_prepare', waiting_for_job_id: 'x' }],
    ['one that has read its content', { status: 'running' }],
    ['one nobody picked up', { started_at: new Date(Date.now() - 6 * 60_000).toISOString() }],
  ])('never joins %s', async (_name, over) => {
    await put('other', over);
    const asked = await requestPublication(ask());
    expect(asked.job_id).not.toBe('other');
    expect(asked.joined).toBe(false);
  });

  it('keeps the limit of a limited person while it waits, until somebody without one joins', async () => {
    await put('running', { status: 'running', execution_backend: 'customer_git' });
    const { job_id } = await requestPublication(ask({ contentLimit: { content_types: ['news'], uploaders: ['a'] } }));
    await requestPublication(ask({ triggeredBy: 'two', contentLimit: { content_types: ['event'], uploaders: ['b'] } }));
    expect((await job(job_id))?.content_limit).toEqual({ content_types: ['news', 'event'], uploaders: ['a', 'b'] });
    await requestPublication(ask({ triggeredBy: 'admin' }));
    expect((await job(job_id))?.content_limit).toBeNull();
  });
});

it('creates nothing when there is no publication to join', async () => {
  expect(await joinWaitingPublication(ask())).toBeNull();
  expect(await jobs()).toEqual([]);
});

it('starts the waiting publication when the one before it finishes, not at its next retry', async () => {
  await put('running', { status: 'running', execution_backend: 'customer_git' });
  const { job_id } = await requestPublication(ask());
  const before = (await dispatch(job_id))!;
  await getStore().updateDoc(paths.deploy(ORG, SITE, 'running'), { status: 'succeeded' });
  await wakePendingSite(ORG, SITE, 'running');
  // A new delivery, due now: its retry delays start over.
  const after = (await dispatch(job_id))!;
  expect(after.generation).not.toBe(before.generation);
  expect(after.due_at).toBeLessThanOrEqual(Date.now());
});

it('lets a scheduled publication join the one that waits', async () => {
  await put('running', { status: 'running', execution_backend: 'customer_git' });
  const { job_id } = await requestPublication(ask());
  const site = paths.site(ORG, SITE), due = new Date(Date.now() - 1000).toISOString();
  await getStore().updateDoc(site, { scheduled_publish_pending_at: due });
  const path = workPath(site, 'site_publish');
  const work = (await getStore().getDoc<ScheduledWork>(path))!;
  expect(work).toBeTruthy();
  await executeScheduledWork(path.split('/').pop()!, work.generation, new Date(Math.max(Date.now(), work.due_at) + 1));
  expect((await job(job_id))?.joined_by).toEqual(['scheduled-publish']);
  expect((await getStore().getDoc<any>(site)).scheduled_publish_pending_at).toBeNull();
  expect(await jobs()).toHaveLength(2);
});
