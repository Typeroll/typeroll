// A deleted site left 2959 objects in its organization's buckets after
// purge_site_media reported complete: copies a website-host build wrote at
// `media/<id>/media/…`, copies with names Typeroll does not recognize, and
// uploads under `private/media/<id>/uploads/…` no record named. Site deletion
// now empties the site's own prefixes in batches. These pin that the
// inventory shows it (so the confirmed digest covers it), that nothing is
// left in those prefixes and nothing outside them is touched, that a media
// id another site shares stops it, and that storage failures are retried or
// reported, never silently dropped.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { APIRoute } from 'astro';
import { MAIN_VERSION_ID, paths } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import type { DeleteObjectsCommand, ListObjectsV2Command } from '../../lib/net/s3';
import type { BatchDeleteClient } from '../../lib/net/s3-batch';

const ORG = 'orgone';
const SITE = 'old-site';
const OTHER = 'other-site';
const MEDIA_ID = 'uurvj2dspb';
const ARCHIVED = { status: 'archived' as const, archived_at: '2026-11-01T00:00:00Z', archived_by: 'owner' };
const ORG_HOST = 'media.orgone.test';
const SITE_HOST = 'media.old-site.test';

// What was left of the real site, in kind: website-host copies, doubled-name variants, unrecorded uploads, fonts.
const STATIC = Array.from({ length: 2300 }, (_, index) => `media/${MEDIA_ID}/media/${String(index).padStart(16, '0')}-photo.jpg`);
const OWN_PUBLIC = [...STATIC, `media/${MEDIA_ID}/aaaaaaaaaaaaaaaa-x.webp.v2.original.1111111111111111.webp.v2.w320.1111111111111111.avif`, `media/${MEDIA_ID}/live/_fields.json`];
const OWN_PRIVATE = [`private/media/${MEDIA_ID}/uploads/u1/photo.jpg`, `private/media/${MEDIA_ID}/originals/${'a'.repeat(64)}/photo.jpg`, `private/media/${MEDIA_ID}/fonts/originals/${'b'.repeat(64)}.woff2`];
// Neighbours: another site's prefix, a media id that merely starts with this one, the bucket root.
const NEIGHBOURS_PUBLIC = ['media/otherid001/photo.jpg', `media/${MEDIA_ID}x/photo.jpg`, 'robots.txt'];
const NEIGHBOURS_PRIVATE = ['private/media/otherid001/uploads/u1/photo.jpg', `private/media/${MEDIA_ID}x/uploads/u1/photo.jpg`];

interface Fake {
  buckets: Map<string, Set<string>>;
  requests: Array<{ bucket: string; kind: 'list' | 'delete_objects'; keys?: number }>;
  prefixes: Map<string, string[]>;
  fail: (bucket: string) => Error | null;
}
let fake: Fake;

function client(bucketName: string): BatchDeleteClient {
  return {
    async send(command) {
      const error = fake.fail(bucketName);
      if (error) throw error;
      const objects = fake.buckets.get(bucketName)!;
      // Modules are reloaded per test: commands are told apart by kind, not class.
      if (command.kind === 'list') {
        const list = command as ListObjectsV2Command;
        fake.requests.push({ bucket: bucketName, kind: 'list' });
        const after = list.input.ContinuationToken;
        const all = [...objects].filter(key => key.startsWith(list.input.Prefix ?? '') && (!after || key > after)).sort();
        const page = all.slice(0, list.input.MaxKeys ?? 1000);
        const more = all.length > page.length;
        return { Contents: page.map(Key => ({ Key })), IsTruncated: more, ...(more ? { NextContinuationToken: page[page.length - 1] } : {}) };
      }
      if (command.kind === 'delete_objects') {
        const batch = command as DeleteObjectsCommand;
        fake.requests.push({ bucket: bucketName, kind: 'delete_objects', keys: batch.input.Delete.Objects.length });
        for (const { Key } of batch.input.Delete.Objects) objects.delete(Key);
        return { Errors: [] };
      }
      throw new Error('one request per object is not the standard');
    },
  };
}

async function store() { return (await import('../../lib/datastore')).getStore(); }

async function seed(otherMediaId = 'otherid001') {
  const s = await store();
  await s.setDoc(paths.org(ORG), { name: 'Org one' });
  await s.setDoc(`${paths.members(ORG)}/owner`, { role: 'owner', email: 'owner@example.test' });
  await s.setDoc(paths.site(ORG, SITE), { name: SITE, created_at: '2026-01-01T00:00:00Z', hosting_adapter: 'cloudflare', media_id: MEDIA_ID, lifecycle: ARCHIVED });
  await s.setDoc(paths.site(ORG, OTHER), { name: OTHER, created_at: '2026-01-01T00:00:00Z', hosting_adapter: 'cloudflare', media_id: otherMediaId });
  await s.setDoc(paths.version(ORG, SITE, MAIN_VERSION_ID), { name: 'Main', kind: 'main', created_at: '2026-01-01' });
  await s.setDoc(paths.page(ORG, SITE, 'home'), { title: 'Home', slug: '' });
  // A font in the organization's private bucket (goes with the prefix), one left in a bucket no target covers, one in the datastore.
  await s.setDoc(`${paths.fonts(ORG, SITE)}/inter`, { family: 'Inter', storage: { provider: 'organization_r2', account_id: 'a'.repeat(32), bucket: 'org-private' },
    file: { key: `private/media/${MEDIA_ID}/fonts/${'b'.repeat(64)}.woff2` } });
  await s.setDoc(`${paths.fonts(ORG, SITE)}/lora`, { family: 'Lora', storage: { provider: 'draft_r2', account_id: 'p'.repeat(32), bucket: 'platform-drafts' },
    file: { key: `private/media/${MEDIA_ID}/fonts/${'c'.repeat(64)}.woff2` } });
  await s.setDoc(`${paths.fonts(ORG, SITE)}/mono`, { family: 'Mono' });
  const { connectionPath } = await import('../../lib/publishing/connections');
  await s.setDoc(connectionPath(ORG, 'cloudflare'), { status: 'connected', revision: 'r1', media_ready: true, encrypted_credentials: 'sealed',
    cloudflare: { account_id: 'a'.repeat(32), account_name: 'Org one', bucket: 'org-private', endpoint: '', public_bucket: 'org-public' } });
  const { organizationDomainConfigPath, siteDomainConfigPath } = await import('../../lib/publishing/domain-config');
  await s.setDoc(organizationDomainConfigPath(ORG), { revision: 'r', default_domain: null, sites_domain: 'sites.orgone.test', media_host: ORG_HOST, dns_mode: 'automatic', verified_at: null });
  await s.setDoc(siteDomainConfigPath(ORG, SITE), { revision: 'r', dns_mode: 'automatic', state: 'live', media_aliases: [],
    desired: { website_host: 'old-site.test', media_host: SITE_HOST, media_path_prefix: '' }, active: { website_host: 'old-site.test', media_host: SITE_HOST, media_path_prefix: '' } });
  fake = {
    buckets: new Map([['org-public', new Set([...OWN_PUBLIC, ...NEIGHBOURS_PUBLIC])], ['org-private', new Set([...OWN_PRIVATE, ...NEIGHBOURS_PRIVATE])]]),
    requests: [], prefixes: new Map(), fail: () => null,
  };
  const { siteMediaSweepRuntime } = await import('../../lib/media/site-media-sweep');
  siteMediaSweepRuntime.client = async (_orgId, target) => client(target.bucket);
  const { publicCopyRuntime } = await import('../../lib/media/public-copies');
  publicCopyRuntime.purger = async (_org, _site, host) => ({
    purge: async () => { throw new Error('the sweep purges by prefix'); },
    purgePrefixes: async prefixes => { fake.prefixes.set(host, [...fake.prefixes.get(host) ?? [], ...prefixes]); },
  });
}

async function call(method: 'GET' | 'POST', token: string, body?: unknown) {
  const handler = (await import('../../pages/api/v1/sites/[siteId]/deletion'))[method] as APIRoute;
  const request = new Request(`https://portal.test/api/v1/sites/${SITE}/deletion`, {
    method, headers: { authorization: `Bearer ${token}`, 'Typeroll-Organization': ORG, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const response = await handler({ request, params: { siteId: SITE }, cookies: { get: () => undefined } as never, locals: {} as never } as never) as Response;
  return { status: response.status, json: await response.json() as any };
}

async function owner() {
  const { createPersonalConnection } = await import('../../lib/api-keys');
  return (await createPersonalConnection('owner', 'Owner agent')).token;
}

const left = (bucketName: string, prefix: string) => [...fake.buckets.get(bucketName)!].filter(key => key.startsWith(prefix)).sort();

beforeEach(async () => {
  vi.resetModules();
  makeTmpFixtures();
  await resetDatastore();
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

/** Count (and optionally fail) the scans of every organization the shared media id check makes. */
async function watchOrganizationScans(fail: () => Error | null = () => null) {
  const s = await store();
  const original = s.listDocs.bind(s);
  const scans = { count: 0 };
  vi.spyOn(s, 'listDocs').mockImplementation(async (path: string, opts?: any) => {
    if (path === 'organizations') {
      scans.count += 1;
      const error = fail();
      if (error) throw error;
    }
    return original(path, opts) as any;
  });
  return scans;
}

/** Run deleteSite directly with a small budget, so documents take several calls. */
async function deleteDirect(body: unknown, operationBudget = 1) {
  const { deleteSite } = await import('../../lib/site-deletion');
  const site = { ...(await (await store()).getDoc<any>(paths.site(ORG, SITE)))!, id: SITE };
  return deleteSite({ orgId: ORG, site, body, actor: { user_id: 'owner', key_prefix: 'tr_test' }, confirmPath: `/api/v1/sites/${SITE}/deletion`, operationBudget });
}

const kinds = (items: Array<{ kind: string; name?: string }>, kind: string) => items.filter(item => item.kind === kind).map(item => item.name);

describe('the deletion inventory', () => {
  it('lists the site\'s own prefixes in every bucket as removed, and fonts with them', async () => {
    await seed();
    const token = await owner();
    const inventory = await call('GET', token);
    expect(inventory.status).toBe(200);
    const prefixes = inventory.json.also_removed.filter((item: { kind: string }) => item.kind === 'media_storage_prefix');
    expect(prefixes.map((item: { name: string }) => item.name)).toEqual([`org-public/media/${MEDIA_ID}/`, `org-private/private/media/${MEDIA_ID}/`]);
    expect(prefixes[0].message).toMatch(/files no media record names/);
    expect(kinds(inventory.json.also_removed, 'media_cache')).toHaveLength(1);
    // Each font goes with the prefix of its own recorded bucket, or stays.
    expect(kinds(inventory.json.also_removed, 'font_files')).toEqual([`org-private/private/media/${MEDIA_ID}/`, 'datastore']);
    expect(kinds(inventory.json.untouched, 'font_files')).toEqual(['platform-drafts']);
    // Reading the inventory deletes nothing.
    expect(fake.requests).toEqual([]);
  });

  it('leaves the prefixes alone, and says so, when another site has the same media id', async () => {
    await seed(MEDIA_ID);
    const token = await owner();
    const inventory = await call('GET', token);
    expect(inventory.json.also_removed.map((item: { kind: string }) => item.kind)).not.toContain('media_storage_prefix');
    expect(inventory.json.untouched).toContainEqual(expect.objectContaining({ kind: 'media_storage_prefix', name: `media/${MEDIA_ID}/`, message: expect.stringMatching(/other site\(s\) \(other-site\) use the same media id/) }));
    const deleted = await call('POST', token, inventory.json.confirm.body);
    expect(deleted.status).toBe(200);
    expect(fake.requests).toEqual([]);
    expect(left('org-public', `media/${MEDIA_ID}/`)).toHaveLength(OWN_PUBLIC.length);
  });
});

describe('deleting the site', () => {
  it('empties media/<id>/ and private/media/<id>/ in batches, purges each media host by prefix and touches nothing else', async () => {
    await seed();
    const token = await owner();
    const inventory = await call('GET', token);
    const answers: number[] = [];
    let last: { status: number; json: any };
    do {
      last = await call('POST', token, inventory.json.confirm.body);
      answers.push(last.status);
    } while (last.status === 202 && answers.length < 10);
    // 2305 objects at 2000 per call: one 202, then the deletion finishes.
    expect(answers, JSON.stringify(last.json)).toEqual([202, 200]);
    expect(last.json).toMatchObject({ status: 'deleted', media_sweep: { status: 'done', cache: { status: 'purged' } } });
    expect(kinds(last.json.also_removed, 'media_storage_prefix')).toEqual([`org-public/media/${MEDIA_ID}/`, `org-private/private/media/${MEDIA_ID}/`]);
    expect(kinds(last.json.also_removed, 'media_cache')).toHaveLength(1);
    expect(last.json.media_sweep.targets.map((target: { deleted: number }) => target.deleted)).toEqual([OWN_PUBLIC.length, OWN_PRIVATE.length]);
    expect(left('org-public', `media/${MEDIA_ID}/`)).toEqual([]);
    expect(left('org-private', `private/media/${MEDIA_ID}/`)).toEqual([]);
    expect([...fake.buckets.get('org-public')!].sort()).toEqual([...NEIGHBOURS_PUBLIC].sort());
    expect([...fake.buckets.get('org-private')!].sort()).toEqual([...NEIGHBOURS_PRIVATE].sort());
    // Batches only: at most 1000 keys per request, never one request per object.
    const deletes = fake.requests.filter(request => request.kind === 'delete_objects');
    expect(deletes.every(request => request.keys! <= 1000)).toBe(true);
    expect(deletes.length).toBeLessThanOrEqual(5);
    expect(fake.prefixes.get(ORG_HOST)).toContain(`${ORG_HOST}/media/${MEDIA_ID}/`);
    expect(fake.prefixes.get(SITE_HOST)).toContain(`${SITE_HOST}/`);
    expect(await (await store()).getDoc(paths.site(ORG, SITE))).toBeNull();
    expect(await (await store()).getDoc(paths.site(ORG, OTHER))).not.toBeNull();
  });

  it('answers 503 and removes no content while storage does not answer, then finishes', async () => {
    await seed();
    const token = await owner();
    const inventory = await call('GET', token);
    fake.fail = () => new TypeError('fetch failed');
    const first = await call('POST', token, inventory.json.confirm.body);
    expect(first.status).toBe(503);
    expect(first.json).toMatchObject({ code: 'media_storage_unreachable', details: { retryable: true } });
    expect(await (await store()).getDoc(paths.page(ORG, SITE, 'home'))).not.toBeNull();
    fake.fail = () => null;
    let last = await call('POST', token, inventory.json.confirm.body);
    while (last.status === 202) last = await call('POST', token, inventory.json.confirm.body);
    expect(last.status).toBe(200);
    expect(left('org-public', `media/${MEDIA_ID}/`)).toEqual([]);
  });

  it('reports a bucket storage refuses as untouched and still deletes the site', async () => {
    await seed();
    const token = await owner();
    const inventory = await call('GET', token);
    const { S3ServiceError } = await import('../../lib/net/s3');
    fake.fail = bucketName => bucketName === 'org-private' ? new S3ServiceError('AccessDenied', 'Access Denied', 403) : null;
    let last = await call('POST', token, inventory.json.confirm.body);
    while (last.status === 202) last = await call('POST', token, inventory.json.confirm.body);
    expect(last.status).toBe(200);
    expect(last.json.media_sweep).toMatchObject({ status: 'left' });
    expect(last.json.also_removed.map((item: { name?: string }) => item.name)).toContain(`org-public/media/${MEDIA_ID}/`);
    expect(last.json.untouched).toContainEqual(expect.objectContaining({ kind: 'media_storage_prefix', name: `org-private/private/media/${MEDIA_ID}/`, message: expect.stringMatching(/Access Denied/) }));
    expect(left('org-private', `private/media/${MEDIA_ID}/`)).toHaveLength(OWN_PRIVATE.length);
    expect(left('org-public', `media/${MEDIA_ID}/`)).toEqual([]);
    // The font in that bucket was promised with the prefix, and is reported as not deleted.
    expect(kinds(last.json.also_removed, 'font_files')).toEqual(['datastore']);
    expect(last.json.untouched).toContainEqual(expect.objectContaining({ kind: 'font_files', name: `org-private/private/media/${MEDIA_ID}/`, message: expect.stringMatching(/were not deleted: Access Denied/) }));
    expect(kinds(last.json.untouched, 'font_files')).toContain('platform-drafts');
  });

  it('answers only from the confirmed plan: a sweep the confirmed inventory could not plan is reported untouched, not removed', async () => {
    await seed();
    let failing = true;
    await watchOrganizationScans(() => failing ? new Error('Too many subrequests') : null);
    const token = await owner();
    const inventory = await call('GET', token);
    expect(kinds(inventory.json.also_removed, 'media_storage_prefix')).toEqual([]);
    expect(inventory.json.untouched).toContainEqual(expect.objectContaining({ kind: 'media_storage_prefix', message: expect.stringMatching(/could not check the site's media storage/) }));
    let last = await deleteDirect(inventory.json.confirm.body);
    expect(last.status).toBe(202);
    // Storage and the datastore recover: the inventory read again would now plan a sweep.
    failing = false;
    while (last.status === 202) last = await deleteDirect(inventory.json.confirm.body);
    expect(last.status).toBe(200);
    const body = last.body as any;
    expect(fake.requests).toEqual([]);
    expect(kinds(body.also_removed, 'media_storage_prefix')).toEqual([]);
    expect(kinds(body.also_removed, 'media_cache')).toEqual([]);
    expect(body.untouched).toContainEqual(expect.objectContaining({ kind: 'media_storage_prefix', message: expect.stringMatching(/could not check the site's media storage/) }));
    // The font in the organization's bucket was never promised, and is reported as staying.
    expect(kinds(body.also_removed, 'font_files')).toEqual(['datastore']);
    expect(kinds(body.untouched, 'font_files')).toEqual(['org-private', 'platform-drafts']);
  });

  it('purges the cache in a later call when the public prefix is already empty, and reports a purge that never succeeds', async () => {
    await seed();
    const { sweepSiteMedia, initialSweepProgress } = await import('../../lib/media/site-media-sweep');
    const s = await store();
    const site = { ...(await s.getDoc<any>(paths.site(ORG, SITE)))!, id: SITE };
    const plan = { media_id: MEDIA_ID, targets: [{ storage: 'organization_public' as const, account_id: 'a'.repeat(32), bucket: 'org-public', prefix: `media/${MEDIA_ID}/` }] };
    // A call that deleted everything and then stopped before purging: the recorded progress still says the cache is pending.
    fake.buckets.set('org-public', new Set(NEIGHBOURS_PUBLIC));
    const stopped = { ...initialSweepProgress(plan, { sharingCheckedAt: '2026-12-11T00:00:00Z' }) };
    stopped.targets[0]!.deleted = OWN_PUBLIC.length;
    const resumed = await sweepSiteMedia(ORG, site, plan, stopped);
    expect(resumed.progress).toMatchObject({ status: 'done', cache: { status: 'purged', purged_hosts: [ORG_HOST, SITE_HOST] } });
    expect(fake.requests.filter(request => request.kind === 'delete_objects')).toEqual([]);

    // A zone that never purges by prefix: no file list to fall back on, so the cache is reported, after three attempts.
    const { publicCopyRuntime } = await import('../../lib/media/public-copies');
    publicCopyRuntime.purger = async () => ({ purge: async () => {}, purgePrefixes: async () => { throw new Error('Purge by prefix is not available on this plan'); } });
    let progress = initialSweepProgress(plan, { sharingCheckedAt: '2026-12-11T00:00:00Z' });
    const statuses: string[] = [];
    for (let call = 0; call < 5 && progress.status === 'in_progress'; call++) { progress = (await sweepSiteMedia(ORG, site, plan, progress)).progress; statuses.push(progress.status); }
    expect(statuses).toEqual(['in_progress', 'in_progress', 'left']);
    expect(progress.targets[0]!.done).toBe(true);
    expect(progress.cache).toMatchObject({ status: 'failed', purged_hosts: [], reasons: expect.arrayContaining([expect.stringMatching(/not available on this plan/)]) });
  });

  it('reports the cache as not purged in the final answer when the purge fails', async () => {
    await seed();
    const { publicCopyRuntime } = await import('../../lib/media/public-copies');
    publicCopyRuntime.purger = async () => ({ purge: async () => {}, purgePrefixes: async () => { throw new Error('Cache purge refused'); } });
    const token = await owner();
    const inventory = await call('GET', token);
    let last = await call('POST', token, inventory.json.confirm.body);
    while (last.status === 202) last = await call('POST', token, inventory.json.confirm.body);
    expect(last.status).toBe(200);
    expect(kinds(last.json.also_removed, 'media_cache')).toEqual([]);
    expect(last.json.untouched).toContainEqual(expect.objectContaining({ kind: 'media_cache', message: expect.stringMatching(/not confirmed purged.*Cache purge refused/) }));
    expect(kinds(last.json.also_removed, 'media_storage_prefix')).toHaveLength(2);
  });

  it('keeps a prefix that storage answers as deleted but still lists, and reports it after three attempts', async () => {
    await seed();
    fake.buckets.set('org-public', new Set(OWN_PUBLIC.slice(-5)));
    const { siteMediaSweepRuntime } = await import('../../lib/media/site-media-sweep');
    // A store that says every key was deleted and keeps the private ones.
    siteMediaSweepRuntime.client = async (_orgId, target) => target.bucket === 'org-private'
      ? { send: async (command: any) => command.kind === 'list' ? { Contents: OWN_PRIVATE.map(Key => ({ Key })), IsTruncated: false } : { Errors: [] } }
      : client(target.bucket);
    const token = await owner();
    const inventory = await call('GET', token);
    const answers: number[] = [];
    let last = await call('POST', token, inventory.json.confirm.body);
    answers.push(last.status);
    while (last.status === 202) { last = await call('POST', token, inventory.json.confirm.body); answers.push(last.status); }
    expect(answers).toEqual([202, 202, 200]);
    expect(last.json.media_sweep.targets[1]).toMatchObject({ done: false, left: expect.stringMatching(/still listed under private\/media\/uurvj2dspb\/ in org-private after 3 attempts/) });
    expect(kinds(last.json.untouched, 'media_storage_prefix')).toEqual([`org-private/private/media/${MEDIA_ID}/`]);
    expect(kinds(last.json.also_removed, 'media_storage_prefix')).toEqual([`org-public/media/${MEDIA_ID}/`]);
  });

  it('waits for a running publication before emptying the prefixes', async () => {
    await seed();
    const s = await store();
    await s.setDoc(`${paths.deploys(ORG, SITE)}/job1`, { status: 'running', started_at: new Date().toISOString(), site_id: SITE });
    const token = await owner();
    const inventory = await call('GET', token);
    const blocked = await call('POST', token, inventory.json.confirm.body);
    expect(blocked.status).toBe(409);
    expect(blocked.json).toMatchObject({ code: 'publication_in_progress', details: { job_id: 'job1', retryable: true } });
    expect(fake.requests).toEqual([]);
    await s.setDoc(`${paths.deploys(ORG, SITE)}/job1`, { status: 'succeeded', started_at: new Date().toISOString(), site_id: SITE });
    let last = await call('POST', token, inventory.json.confirm.body);
    while (last.status === 202) last = await call('POST', token, inventory.json.confirm.body);
    expect(last.status).toBe(200);
    expect(left('org-public', `media/${MEDIA_ID}/`)).toEqual([]);
  });

  it('retries storage that is not configured right now (503) instead of giving the prefix up', async () => {
    await seed();
    const { ConnectionError } = await import('../../lib/publishing/connections');
    let unavailable = true;
    const { siteMediaSweepRuntime } = await import('../../lib/media/site-media-sweep');
    siteMediaSweepRuntime.client = async (_orgId, target) => {
      if (unavailable) throw new ConnectionError('Private draft storage is unavailable.', 503, 'media_storage_unavailable');
      return client(target.bucket);
    };
    const token = await owner();
    const inventory = await call('GET', token);
    const first = await call('POST', token, inventory.json.confirm.body);
    expect(first.status).toBe(503);
    expect(first.json.details.media_sweep.targets.every((target: { left?: string }) => !target.left)).toBe(true);
    unavailable = false;
    let last = await call('POST', token, inventory.json.confirm.body);
    while (last.status === 202) last = await call('POST', token, inventory.json.confirm.body);
    expect(last.json.media_sweep.status).toBe('done');
  });

  it('stops before deleting anything when another site takes the media id after the inventory was confirmed', async () => {
    await seed();
    const token = await owner();
    const inventory = await call('GET', token);
    const s = await store();
    // A third site with the same id appears (not through the digest's inventory: written straight to the store).
    await s.setDoc(paths.site('orgtwo', 'late'), { name: 'late', media_id: MEDIA_ID });
    await s.setDoc(paths.org('orgtwo'), { name: 'Org two' });
    const { siteMediaSweepDecision, sweepSiteMedia } = await import('../../lib/media/site-media-sweep');
    const site = { ...(await s.getDoc<any>(paths.site(ORG, SITE)))!, id: SITE };
    expect(await siteMediaSweepDecision(ORG, site)).toMatchObject({ planned: false, code: 'media_id_shared' });
    const { progress } = await sweepSiteMedia(ORG, site, { media_id: MEDIA_ID, targets: [{ storage: 'organization_public', account_id: 'a'.repeat(32), bucket: 'org-public', prefix: `media/${MEDIA_ID}/` }] }, null);
    expect(progress).toMatchObject({ status: 'left', left: expect.stringMatching(/Another site now uses/), cache: { status: 'failed' } });
    expect(fake.requests).toEqual([]);
    expect(inventory.status).toBe(200);
  });
});

describe('the shared media id check', () => {
  it('scans every organization once per request at most, and not on the calls that continue a deletion', async () => {
    await seed();
    const scans = await watchOrganizationScans();
    const token = await owner();
    const inventory = await call('GET', token);
    expect(scans.count).toBe(1);
    const answers: number[] = [];
    let last = await call('POST', token, inventory.json.confirm.body);
    answers.push(last.status);
    // The confirming request scans once (its inventory); the sweep it starts reuses that check.
    expect(scans.count).toBe(2);
    while (last.status === 202) { last = await call('POST', token, inventory.json.confirm.body); answers.push(last.status); }
    expect(answers).toEqual([202, 200]);
    expect(scans.count).toBe(2);
  });

  it('gives the sweep up, reported, when the check keeps failing, instead of answering 503 forever', async () => {
    await seed();
    const { sweepSiteMedia, initialSweepProgress } = await import('../../lib/media/site-media-sweep');
    await watchOrganizationScans(() => new Error('Too many subrequests'));
    const site = { ...(await (await store()).getDoc<any>(paths.site(ORG, SITE)))!, id: SITE };
    const plan = { media_id: MEDIA_ID, targets: [{ storage: 'organization_public' as const, account_id: 'a'.repeat(32), bucket: 'org-public', prefix: `media/${MEDIA_ID}/` }] };
    let progress = initialSweepProgress(plan);
    const retries: Array<string | undefined> = [];
    for (let call = 0; call < 3; call++) { const answer = await sweepSiteMedia(ORG, site, plan, progress); progress = answer.progress; retries.push(answer.retry); }
    expect(retries.map(Boolean)).toEqual([true, true, false]);
    expect(progress).toMatchObject({ status: 'left', check_failures: 3, left: expect.stringMatching(/could not check whether another site uses the media id .*Too many subrequests/) });
    expect(fake.requests).toEqual([]);
  });
});

describe('an installation that holds scheduled work', () => {
  it('plans no sweep, deletes nothing and says why (a rehearsal on a copy of production data)', async () => {
    await seed();
    vi.stubEnv('TYPEROLL_SCHEDULED_WORK', 'hold');
    const token = await owner();
    const inventory = await call('GET', token);
    expect(kinds(inventory.json.also_removed, 'media_storage_prefix')).toEqual([]);
    expect(inventory.json.untouched).toContainEqual(expect.objectContaining({ kind: 'media_storage_prefix', message: expect.stringMatching(/holds scheduled work/) }));
    const deleted = await call('POST', token, inventory.json.confirm.body);
    expect(deleted.status).toBe(200);
    expect(fake.requests).toEqual([]);
    expect(left('org-public', `media/${MEDIA_ID}/`)).toHaveLength(OWN_PUBLIC.length);
    // A sweep recorded before the hold stops before it lists anything.
    const { sweepSiteMedia, initialSweepProgress } = await import('../../lib/media/site-media-sweep');
    const plan = { media_id: MEDIA_ID, targets: [{ storage: 'organization_public' as const, account_id: 'a'.repeat(32), bucket: 'org-public', prefix: `media/${MEDIA_ID}/` }] };
    const { progress } = await sweepSiteMedia(ORG, { id: SITE, media_id: MEDIA_ID } as any, plan, initialSweepProgress(plan, { sharingCheckedAt: 'x' }));
    expect(progress).toMatchObject({ status: 'left', left: expect.stringMatching(/holds scheduled work/) });
    expect(fake.requests).toEqual([]);
  });
});

describe('the sweep plan', () => {
  it('keeps the organization\'s target when the platform bucket is the same bucket', async () => {
    await seed();
    vi.stubEnv('R2_ACCOUNT_ID', 'a'.repeat(32));
    vi.stubEnv('R2_BUCKET', 'org-public');
    vi.stubEnv('R2_ACCESS_KEY_ID', 'k');
    vi.stubEnv('R2_SECRET_ACCESS_KEY', 's');
    const { siteMediaSweepDecision } = await import('../../lib/media/site-media-sweep');
    const site = { ...(await (await store()).getDoc<any>(paths.site(ORG, SITE)))!, id: SITE };
    const decision = await siteMediaSweepDecision(ORG, site);
    expect(decision.planned && decision.plan.targets.map(target => target.storage)).toEqual(['organization_public', 'organization_private']);
  });
});

describe('the sweep guard', () => {
  it('sweeps only media/<id>/ and private/media/<id>/ of a media id Typeroll generates', async () => {
    const { siteSweepPrefixes, sweepTargetRefusal } = await import('../../lib/media/site-media-sweep');
    expect(siteSweepPrefixes(MEDIA_ID)).toEqual({ public: `media/${MEDIA_ID}/`, private: `private/media/${MEDIA_ID}/` });
    // Exactly what randomMediaId generates: 10 of [0-9a-z].
    for (const id of ['', 'a/b', '..', 'AB12', 'x', 'abcdefghi', 'abcdefghijk', 'ABCDEFGHIJ', 'abcdefgh-j']) expect(() => siteSweepPrefixes(id), id).toThrow();
    const target = (storage: 'organization_public' | 'organization_private', prefix: string) => ({ storage, account_id: 'a', bucket: 'b', prefix });
    expect(sweepTargetRefusal(target('organization_public', `media/${MEDIA_ID}/`), MEDIA_ID)).toBeNull();
    expect(sweepTargetRefusal(target('organization_private', `private/media/${MEDIA_ID}/`), MEDIA_ID)).toBeNull();
    for (const [storage, prefix] of [['organization_public', ''], ['organization_public', 'media/'], ['organization_private', 'private/media/'], ['organization_public', `private/media/${MEDIA_ID}/`],
      ['organization_public', 'media/otherid001/'], ['organization_public', `media/${MEDIA_ID}`]] as const) {
      expect(sweepTargetRefusal(target(storage, prefix), MEDIA_ID), `${storage} ${prefix}`).not.toBeNull();
    }
  });
});
