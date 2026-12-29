// What stays in the platform's storage after an Organization connected its
// own: earlier copies of migrated media and fonts are removed after a grace
// period and only when nothing can still need them; fonts move with the
// Site's migration. Storage is an in-memory double: nothing reaches the network.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { paths } from '@typeroll/shared';
import { DeleteObjectsCommand, GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client, S3ServiceError } from '../../lib/net/s3';
import { getStore } from '../../lib/datastore';
import { connectionPath, sealCredentials } from '../../lib/publishing/connections';
import { PLATFORM_SOURCE_GRACE_MS, reviewSiteLeftovers, runPlatformLeftoverPass } from '../../lib/publishing/platform-leftovers';
import { executeMediaMigration, mediaMigrationPaths, requestMediaMigration, runPendingMediaMigrations, SOURCE_CLEANUP_RETRY_MAX_MS, SOURCE_CLEANUP_RETRY_MS, sourceCleanupRetryMs } from '../../lib/publishing/media-migration';
import { enqueueMediaMigration } from '../../lib/publishing/media-migration-queue';
import { moveSiteFonts } from '../../lib/fonts/font-migration';
import { mediaObjects } from '../../lib/media-deletion';
import { existingClaims } from '../../lib/media/public-copies';
import { createOperatorApi, OPERATOR_API_FEATURES } from '../../lib/operator-api';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';

vi.mock('../../lib/publishing/media-migration-queue', () => ({ enqueueMediaMigration: vi.fn(async () => {}) }));

const PLATFORM = 'b'.repeat(32), CUSTOMER = 'a'.repeat(32);
const DRAFTS = 'private-drafts', OWN = 'customer-private';
const PREFIX = 'private/media/abcdefghij';
const DAY = 24 * 60 * 60_000;
const sha = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

/** Objects by `<account>/<bucket>/<key>`, and every key a delete named, by `<account>/<bucket>`. */
let objects: Map<string, { bytes: Uint8Array; sha256?: string }>;
let deletes: Array<{ where: string; keys: string[] }>;
let failDeletes = false;
/** Runs once, when the next HEAD arrives: something that happens while a pass is checking. */
let duringHead: (() => Promise<void>) | null = null;
/** The status every HEAD in the Organization's bucket is refused with. */
let refuseHead: number | null = null;
const put = (account: string, bucket: string, key: string, body: string, withSha = true) =>
  objects.set(`${account}/${bucket}/${key}`, { bytes: Buffer.from(body), ...(withSha ? { sha256: sha(body) } : {}) });
const has = (account: string, bucket: string, key: string) => objects.has(`${account}/${bucket}/${key}`);

const mediaPath = (id: string, site = 'site') => `${paths.media('org', site)}/${id}`;
const organizationStorage = (key: string) => ({ provider: 'organization_r2', account_id: CUSTOMER, bucket: OWN, key, state: 'ready', generation: 'connected' });
const draftStorage = (key: string) => ({ provider: 'draft_r2', account_id: PLATFORM, bucket: DRAFTS, key, state: 'ready', generation: 'draft' });
const draftSource = (key: string, recorded: string | null = ago(8 * DAY)) => ({ provider: 'draft_r2', account_id: PLATFORM, bucket: DRAFTS, key, ...(recorded ? { recorded_at: recorded } : {}) });

/** A media record already switched to the Organization's copy, with both objects in storage. */
async function migrated(id: string, options: { recorded?: string | null; body?: string; key?: string; site?: string } = {}) {
  const body = options.body ?? `bytes of ${id}`;
  const key = options.key ?? `${PREFIX}/originals/${sha(body)}/${id}.png`;
  put(PLATFORM, DRAFTS, key, body, false);
  put(CUSTOMER, OWN, key, body);
  await getStore().setDoc(mediaPath(id, options.site), { filename: `${id}.png`, mime_type: 'image/png', sha256: sha(body), size_bytes: Buffer.byteLength(body), r2_key: key,
    storage: organizationStorage(key), migration_source: draftSource(key, options.recorded === undefined ? ago(8 * DAY) : options.recorded) });
  return key;
}
const record = (id: string) => getStore().getDoc<any>(mediaPath(id));
const sourceTotals = async (options: Parameters<typeof reviewSiteLeftovers>[2] = {}) =>
  (await reviewSiteLeftovers('org', 'site', options)).totals.find(entry => entry.kind === 'media_source');
const connect = (cloudflare: Record<string, unknown> = { account_id: CUSTOMER, bucket: OWN, public_bucket: 'customer-public' }) =>
  getStore().setDoc(connectionPath('org', 'cloudflare'), { revision: 'connected', status: 'connected', media_ready: true, cloudflare,
    encrypted_credentials: sealCredentials('org', 'cloudflare', { access_key_id: 'synthetic-key', secret_access_key: 'synthetic-secret' }) });

beforeEach(async () => {
  makeTmpFixtures(); await resetDatastore();
  objects = new Map(); deletes = []; failDeletes = false; duringHead = null; refuseHead = null;
  vi.mocked(enqueueMediaMigration).mockClear();
  vi.stubEnv('PORTAL_PUBLIC_URL', 'https://cms.example.com');
  vi.stubEnv('INTEGRATIONS_SECRET_KEY', 'synthetic-encryption-key-for-tests-only-32chars');
  vi.stubEnv('R2_ACCOUNT_ID', PLATFORM); vi.stubEnv('R2_PRIVATE_BUCKET', DRAFTS); vi.stubEnv('R2_BUCKET', 'managed-public');
  vi.stubEnv('R2_ACCESS_KEY_ID', 'synthetic-key'); vi.stubEnv('R2_SECRET_ACCESS_KEY', 'synthetic-secret');
  await getStore().setDoc('organizations/org', { name: 'Org' });
  await getStore().setDoc(paths.site('org', 'site'), { name: 'Site', media_id: 'abcdefghij' });
  await connect();
  vi.spyOn(S3Client.prototype, 'send').mockImplementation(async function (this: S3Client, command: any) {
    const account = new URL(this.config.endpoint!).hostname.split('.')[0]!;
    const where = `${account}/${command.input.Bucket}`;
    if (command instanceof HeadObjectCommand || command instanceof GetObjectCommand) {
      if (command instanceof HeadObjectCommand && duringHead) { const happen = duringHead; duringHead = null; await happen(); }
      if (command instanceof HeadObjectCommand && refuseHead && account === CUSTOMER) throw new S3ServiceError('AccessDenied', 'refused', refuseHead);
      const object = objects.get(`${where}/${command.input.Key}`);
      if (!object) throw new S3ServiceError('NotFound', '', 404);
      return { ContentLength: object.bytes.byteLength, ...(object.sha256 ? { Metadata: { sha256: object.sha256 } } : {}),
        ...(command instanceof GetObjectCommand ? { Body: { transformToByteArray: async () => object.bytes } } : {}) };
    }
    if (command instanceof PutObjectCommand) {
      objects.set(`${where}/${command.input.Key}`, { bytes: command.input.Body as Uint8Array, ...(command.input.Metadata?.sha256 ? { sha256: command.input.Metadata.sha256 } : {}) });
      return {};
    }
    if (command instanceof DeleteObjectsCommand) {
      if (failDeletes) throw new S3ServiceError('InternalError', 'storage is down', 500);
      const keys = command.input.Delete.Objects.map((object: { Key: string }) => object.Key);
      deletes.push({ where, keys });
      // Like S3 and R2: a key that is not there is answered as deleted.
      for (const key of keys) objects.delete(`${where}/${key}`);
      return { Deleted: [], Errors: [] };
    }
    throw new Error(`unexpected storage command ${command.kind}`);
  } as never);
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

describe('earlier copies of migrated media', () => {
  it('removes the platform copy after the grace period, marks the record, and never touches the Organization bucket', async () => {
    const key = await migrated('image');
    expect(await sourceTotals()).toMatchObject({ provider: 'draft_r2', leftovers: 1, eligible: 1, removed: 0 });
    expect(deletes).toEqual([]);
    expect((await record('image')).migration_source.removed_at).toBeUndefined();

    expect(await sourceTotals({ apply: true })).toMatchObject({ eligible: 1, removed: 1, removed_bytes: Buffer.byteLength('bytes of image'), failed: 0 });
    expect(deletes).toEqual([{ where: `${PLATFORM}/${DRAFTS}`, keys: [key] }]);
    expect(has(PLATFORM, DRAFTS, key)).toBe(false);
    expect(has(CUSTOMER, OWN, key)).toBe(true);
    const after = await record('image');
    expect(after.migration_source).toMatchObject({ key, removed_at: expect.any(String), recorded_at: expect.any(String) });
    expect(after.storage).toMatchObject({ provider: 'organization_r2', key });

    // Idempotent: nothing is looked for or deleted again, and no other reader treats the source as an object.
    expect((await reviewSiteLeftovers('org', 'site', { apply: true })).totals).toEqual([]);
    expect(deletes).toHaveLength(1);
    expect(mediaObjects({ ...after, id: 'image' }).map(object => object.source)).not.toContain('migration_source');
    expect(mediaObjects({ ...after, id: 'image', migration_source: draftSource(key) }).map(object => object.source)).toContain('migration_source');
    expect(existingClaims([{ ...after, id: 'image', storage: undefined, r2_key: undefined }], { prefix: 'media/abcdefghij', hosts: new Map() } as never, new Set()).private_keys.size).toBe(0);
  });

  it('keeps the copy while the grace period runs, unless an explicit run ignores it', async () => {
    const key = await migrated('image', { recorded: ago(DAY) });
    const blocked = await reviewSiteLeftovers('org', 'site', { apply: true });
    expect(blocked.totals[0]).toMatchObject({ eligible: 0, blocked: 1, blocked_by: { grace_not_over: 1 }, removed: 0 });
    expect(blocked.next_due_at).toBeGreaterThan(Date.now() + 5 * DAY);
    expect(blocked.next_due_at).toBeLessThanOrEqual(Date.now() + 6 * DAY);
    expect(deletes).toEqual([]);
    expect(has(PLATFORM, DRAFTS, key)).toBe(true);

    expect(await sourceTotals({ apply: true, ignoreGrace: true })).toMatchObject({ removed: 1 });
    expect(has(PLATFORM, DRAFTS, key)).toBe(false);
  });

  it('starts the grace period of a source recorded without a time instead of removing it', async () => {
    const key = await migrated('image', { recorded: null });
    // A dry run writes nothing.
    expect(await reviewSiteLeftovers('org', 'site')).toMatchObject({ grace_started: 0, totals: [{ blocked_by: { grace_not_over: 1 } }] });
    expect((await record('image')).migration_source.recorded_at).toBeUndefined();

    const first = await reviewSiteLeftovers('org', 'site', { apply: true });
    expect(first).toMatchObject({ grace_started: 1, totals: [{ blocked_by: { grace_not_over: 1 }, removed: 0 }] });
    expect(first.next_due_at).toBeGreaterThan(Date.now() + PLATFORM_SOURCE_GRACE_MS - 60_000);
    const started = (await record('image')).migration_source.recorded_at;
    expect(Date.parse(started)).toBeGreaterThan(Date.now() - 60_000);
    expect(has(PLATFORM, DRAFTS, key)).toBe(true);

    // Seen again: the period is not started twice, and it ends a grace period after the first run.
    expect(await reviewSiteLeftovers('org', 'site', { apply: true })).toMatchObject({ grace_started: 0 });
    expect((await record('image')).migration_source.recorded_at).toBe(started);
    expect(await sourceTotals({ apply: true, now: Date.now() + PLATFORM_SOURCE_GRACE_MS + 60_000 })).toMatchObject({ removed: 1 });
    expect(has(PLATFORM, DRAFTS, key)).toBe(false);
  });

  it('keeps the copy when the Organization copy is missing or is not the recorded file', async () => {
    const missing = await migrated('missing');
    objects.delete(`${CUSTOMER}/${OWN}/${missing}`);
    const size = await migrated('size');
    put(CUSTOMER, OWN, size, 'shorter');
    const digest = await migrated('digest');
    objects.set(`${CUSTOMER}/${OWN}/${digest}`, { bytes: Buffer.from('bytes of digest'), sha256: sha('other bytes') });
    // Without a sha256 on the object the size decides.
    const plain = await migrated('plain');
    put(CUSTOMER, OWN, plain, 'bytes of plain', false);

    expect(await sourceTotals({ apply: true })).toMatchObject({ leftovers: 4, eligible: 1, removed: 1, blocked_by: { destination_missing: 1, destination_mismatch: 2 } });
    expect(deletes).toEqual([{ where: `${PLATFORM}/${DRAFTS}`, keys: [plain] }]);
    for (const key of [missing, size, digest]) expect(has(PLATFORM, DRAFTS, key)).toBe(true);
    expect((await record('missing')).migration_source.removed_at).toBeUndefined();
  });

  it('keeps a key another record is still stored at', async () => {
    const key = await migrated('moved');
    // The same file uploaded twice shares one object; this record was not migrated (its copy failed).
    await getStore().setDoc(mediaPath('still-there'), { filename: 'moved.png', sha256: sha('bytes of moved'), size_bytes: 14, r2_key: key, storage: draftStorage(key) });
    const report = await reviewSiteLeftovers('org', 'site', { apply: true });
    expect(report.totals.find(entry => entry.kind === 'media_source')).toMatchObject({ eligible: 0, blocked_by: { key_shared: 1 } });
    expect(report.totals.find(entry => entry.kind === 'media')).toMatchObject({ provider: 'draft_r2', leftovers: 1, blocked_by: { not_moved: 1 } });
    expect(deletes).toEqual([]);
    expect(has(PLATFORM, DRAFTS, key)).toBe(true);
  });

  it('removes a copy two records name only when both may lose it, once', async () => {
    const key = await migrated('first');
    await migrated('second', { body: 'bytes of first', key, recorded: ago(DAY) });
    expect(await sourceTotals({ apply: true })).toMatchObject({ leftovers: 1, eligible: 0, blocked: 1, blocked_by: { grace_not_over: 1 } });
    expect(deletes).toEqual([]);

    await getStore().updateDoc(mediaPath('second'), { migration_source: draftSource(key) });
    // One object: counted once, with its size once.
    expect(await sourceTotals({ apply: true })).toMatchObject({ leftovers: 1, eligible: 1, eligible_bytes: 14, removed: 1, removed_bytes: 14 });
    expect(deletes).toEqual([{ where: `${PLATFORM}/${DRAFTS}`, keys: [key] }]);
    expect((await record('first')).migration_source.removed_at).toBeTruthy();
    expect((await record('second')).migration_source.removed_at).toBeTruthy();
  });

  it('keeps everything when another Site has the same media id', async () => {
    const key = await migrated('image');
    await getStore().setDoc('organizations/other', { name: 'Other' });
    await getStore().setDoc(paths.site('other', 'moved-site'), { name: 'Moved', media_id: 'abcdefghij' });
    expect(await sourceTotals({ apply: true })).toMatchObject({ eligible: 0, blocked_by: { key_shared: 1 } });
    expect(has(PLATFORM, DRAFTS, key)).toBe(true);
  });

  it('keeps a key outside the Site prefix, a legacy managed copy, and a copy in a bucket that is not the platform bucket', async () => {
    await migrated('outside', { key: 'private/media/zzzzzzzzzz/originals/x/outside.png' });
    const legacy = await migrated('legacy');
    await getStore().updateDoc(mediaPath('legacy'), { migration_source: { provider: 'legacy_r2', account_id: PLATFORM, bucket: 'managed-public', key: legacy, recorded_at: ago(30 * DAY) } });
    const renamed = await migrated('renamed');
    await getStore().updateDoc(mediaPath('renamed'), { migration_source: { ...draftSource(renamed), bucket: 'earlier-drafts' } });
    const report = await reviewSiteLeftovers('org', 'site', { apply: true, ignoreGrace: true });
    expect(report.totals.find(entry => entry.provider === 'draft_r2')).toMatchObject({ leftovers: 2, eligible: 0, blocked_by: { key_outside_site: 1, platform_storage_unavailable: 1 } });
    expect(report.totals.find(entry => entry.provider === 'legacy_r2')).toMatchObject({ kind: 'media_source', leftovers: 1, eligible: 0, blocked_by: { legacy_public_storage: 1 } });
    expect(deletes).toEqual([]);
  });

  describe('earlier copies in the legacy public bucket', () => {
    const LEGACY = 'managed-public', BASE = 'https://cdn.example.com', STALE = 'c'.repeat(32);
    /** A record switched from the legacy public bucket to the Organization's copy; the recorded account is one the platform has left. */
    async function fromLegacy(id: string, options: { recorded?: string | null; key?: string; bucket?: string; account?: string; published?: string | null } = {}) {
      const body = `bytes of ${id}`, own = `${PREFIX}/originals/${sha(body)}/${id}.png`;
      const key = options.key ?? `media/abcdefghij/1700000000000-${id}.png`;
      put(PLATFORM, options.bucket ?? LEGACY, key, body, false);
      put(CUSTOMER, OWN, own, body);
      await getStore().setDoc(mediaPath(id), { filename: `${id}.png`, mime_type: 'image/png', sha256: sha(body), size_bytes: Buffer.byteLength(body), r2_key: own, storage: organizationStorage(own),
        ...(options.published === undefined ? {} : { published_url: options.published }),
        migration_source: { provider: 'legacy_r2', account_id: options.account ?? STALE, bucket: options.bucket ?? LEGACY, key, ...(options.recorded === null ? {} : { recorded_at: options.recorded ?? ago(30 * DAY) }) } });
      return key;
    }
    const published = (version: string, builtAt: string) => getStore().setDoc(paths.version('org', 'site', version), { name: version, last_deployed_at: builtAt, last_deployed_content_at: builtAt });
    const review = async (options: Parameters<typeof reviewSiteLeftovers>[2] = {}) =>
      (await reviewSiteLeftovers('org', 'site', { includeLegacy: true, apply: true, ...options })).totals.find(entry => entry.provider === 'legacy_r2');
    beforeEach(() => { vi.stubEnv('R2_PUBLIC_BASE_URL', `${BASE}/`); });

    it('are never touched by the Site media chain', async () => {
      const key = await fromLegacy('image');
      expect(await review({ includeLegacy: false })).toMatchObject({ eligible: 0, blocked_by: { legacy_public_storage: 1 } });
      await runPlatformLeftoverPass('org', 'site');
      expect(has(PLATFORM, LEGACY, key)).toBe(true);
      expect(deletes).toEqual([]);
    });

    it('are counted as removable in a dry run and removed from the managed bucket when the Site was never published', async () => {
      const key = await fromLegacy('image');
      expect(await review({ apply: false })).toMatchObject({ kind: 'media_source', leftovers: 1, eligible: 1, removed: 0 });
      expect(deletes).toEqual([]);
      expect(await review()).toMatchObject({ eligible: 1, removed: 1, failed: 0 });
      expect(deletes).toEqual([{ where: `${PLATFORM}/${LEGACY}`, keys: [key] }]);
      expect(has(PLATFORM, LEGACY, key)).toBe(false);
      expect((await record('image')).migration_source.removed_at).toEqual(expect.any(String));
      expect(await review()).toBeUndefined();
    });

    it('stay while the latest publication serves the file from the legacy address or no publication of the Site recorded an address', async () => {
      await published('main', ago(40 * DAY));
      const unknown = await fromLegacy('unknown');
      expect(await review()).toMatchObject({ leftovers: 1, eligible: 0, blocked_by: { still_published: 1 } });
      await getStore().updateDoc(mediaPath('unknown'), { published_url: `${BASE}/media/abcdefghij/1700000000000-unknown.png` });
      expect(await review()).toMatchObject({ leftovers: 1, eligible: 0, blocked_by: { still_published: 1 } });
      expect(has(PLATFORM, LEGACY, unknown)).toBe(true);
      expect(deletes).toEqual([]);
    });

    it('go when the file has no recorded address while another file of the Site has one, and when the Site was published after the switch', async () => {
      await published('main', ago(40 * DAY));
      const shown = await fromLegacy('shown', { published: `${BASE}/media/abcdefghij/1700000000000-shown.png` });
      const unused = await fromLegacy('unused');
      expect(await review()).toMatchObject({ leftovers: 2, removed: 1, blocked_by: { still_published: 1 } });
      expect(has(PLATFORM, LEGACY, unused)).toBe(false);
      expect(has(PLATFORM, LEGACY, shown)).toBe(true);
      // Published again after the switch: the pages name the file's current address whatever the record says.
      await published('main', ago(2 * DAY));
      expect(await review()).toMatchObject({ leftovers: 1, removed: 1 });
      expect(has(PLATFORM, LEGACY, shown)).toBe(false);
    });

    it('accept a key from before media ids only under this Organization and Site', async () => {
      const own = await fromLegacy('own', { key: 'orgs/org/sites/site/1700000000000-own.png' });
      const other = await fromLegacy('other', { key: 'orgs/org/sites/site-2/1700000000000-other.png' });
      const foreign = await fromLegacy('foreign', { key: 'orgs/org-2/sites/site/1700000000000-foreign.png' });
      expect(await review()).toMatchObject({ leftovers: 3, removed: 1, blocked_by: { key_outside_site: 2 } });
      expect(has(PLATFORM, LEGACY, own)).toBe(false);
      expect(has(PLATFORM, LEGACY, other) && has(PLATFORM, LEGACY, foreign)).toBe(true);
    });

    it('go when the latest publication serves the file elsewhere or does not use it', async () => {
      await published('main', ago(40 * DAY));
      const moved = await fromLegacy('moved', { published: 'https://media.example.org/media/abcdefghij/moved.png' });
      const unused = await fromLegacy('unused', { published: null });
      // An address that only starts like the legacy one is another host.
      const lookalike = await fromLegacy('lookalike', { published: `${BASE}.evil.example/media/abcdefghij/lookalike.png` });
      expect(await review()).toMatchObject({ leftovers: 3, removed: 3 });
      expect([moved, unused, lookalike].some(key => has(PLATFORM, LEGACY, key))).toBe(false);
    });

    it('stay while another published version was built before the switch, or the switch has no time', async () => {
      await published('main', ago(2 * DAY));
      await published('campaign', ago(40 * DAY));
      const key = await fromLegacy('image', { published: null });
      expect(await review()).toMatchObject({ eligible: 0, blocked_by: { still_published: 1 } });
      await published('campaign', ago(2 * DAY));
      const timeless = await fromLegacy('timeless', { published: null, recorded: null });
      expect(await review({ ignoreGrace: true })).toMatchObject({ leftovers: 2, removed: 1, blocked_by: { still_published: 1 } });
      expect(has(PLATFORM, LEGACY, key)).toBe(false);
      expect(has(PLATFORM, LEGACY, timeless)).toBe(true);
      // Before Core 0.3.172 the switch left its time on the record's storage only.
      await getStore().updateDoc(mediaPath('timeless'), { storage: { ...(await record('timeless')).storage, grant_expires_at: ago(DAY) } });
      expect(await review({ ignoreGrace: true })).toMatchObject({ leftovers: 1, eligible: 0, blocked_by: { still_published: 1 } });
      await getStore().updateDoc(mediaPath('timeless'), { storage: { ...(await record('timeless')).storage, grant_expires_at: ago(30 * DAY) } });
      expect(await review({ ignoreGrace: true })).toMatchObject({ leftovers: 1, removed: 1 });
      expect(has(PLATFORM, LEGACY, timeless)).toBe(false);
    });

    it('wait for the grace period like every earlier copy', async () => {
      const key = await fromLegacy('image', { recorded: ago(DAY) });
      expect(await review()).toMatchObject({ eligible: 0, blocked_by: { grace_not_over: 1 } });
      expect(has(PLATFORM, LEGACY, key)).toBe(true);
      expect(await review({ ignoreGrace: true })).toMatchObject({ removed: 1 });
    });

    it('stay when a record of the Site is still stored at the key, whatever account each recorded', async () => {
      const key = await fromLegacy('image');
      await getStore().setDoc(mediaPath('still-there'), { filename: 'still-there.png', mime_type: 'image/png', size_bytes: 3, r2_key: key });
      expect(await review()).toMatchObject({ eligible: 0, blocked_by: { key_shared: 1 } });
      expect(has(PLATFORM, LEGACY, key)).toBe(true);
    });

    it('are one object for two records that recorded different accounts, and stay when one of them may not lose it', async () => {
      await published('main', ago(40 * DAY));
      const key = await fromLegacy('first', { published: null });
      await fromLegacy('second', { key, account: PLATFORM });
      expect(await review()).toMatchObject({ leftovers: 1, eligible: 0, blocked_by: { still_published: 1 } });
      expect(has(PLATFORM, LEGACY, key)).toBe(true);
      await getStore().updateDoc(mediaPath('second'), { published_url: null });
      expect(await review()).toMatchObject({ leftovers: 1, removed: 1 });
      expect((await record('first')).migration_source.removed_at).toEqual(expect.any(String));
      expect((await record('second')).migration_source.removed_at).toEqual(expect.any(String));
    });

    it('stay outside the Site public prefix, in another bucket, in the Organization bucket name, and without a configured public address', async () => {
      const outside = await fromLegacy('outside', { key: 'media/zzzzzzzzzz/1700000000000-outside.png' });
      const elsewhere = await fromLegacy('elsewhere', { bucket: 'earlier-public' });
      const own = await fromLegacy('own', { bucket: 'customer-public' });
      expect(await review({ ignoreGrace: true })).toMatchObject({ leftovers: 3, eligible: 0, blocked_by: { key_outside_site: 1, platform_storage_unavailable: 1, same_storage: 1 } });
      vi.stubEnv('R2_PUBLIC_BASE_URL', '');
      const image = await fromLegacy('image');
      expect((await review({ ignoreGrace: true }))!.blocked_by).toEqual({ platform_storage_unavailable: 3, same_storage: 1 });
      expect(has(PLATFORM, LEGACY, outside) && has(PLATFORM, 'earlier-public', elsewhere) && has(PLATFORM, 'customer-public', own) && has(PLATFORM, LEGACY, image)).toBe(true);
      expect(deletes).toEqual([]);
    });

    it('keep the record unmarked when storage does not confirm, and go in the next run', async () => {
      const key = await fromLegacy('image');
      failDeletes = true;
      expect(await review()).toMatchObject({ removed: 0, failed: 1 });
      expect((await record('image')).migration_source.removed_at).toBeUndefined();
      failDeletes = false;
      expect(await review()).toMatchObject({ removed: 1 });
      expect(has(PLATFORM, LEGACY, key)).toBe(false);
    });

    it('are weighed by a platform administrator review', async () => {
      const key = await fromLegacy('image');
      const api = createOperatorApi();
      const dry = await api.reviewPlatformStorageLeftovers({ operator: { id: 'admin-1' }, orgId: 'org' });
      expect(dry.totals.find(entry => entry.provider === 'legacy_r2')).toMatchObject({ eligible: 1, removed: 0 });
      expect(has(PLATFORM, LEGACY, key)).toBe(true);
      const applied = await api.reviewPlatformStorageLeftovers({ operator: { id: 'admin-1' }, orgId: 'org', apply: true });
      expect(applied.totals.find(entry => entry.provider === 'legacy_r2')).toMatchObject({ removed: 1 });
      expect(has(PLATFORM, LEGACY, key)).toBe(false);
    });
  });

  it('never deletes when the earlier copy is in the Organization bucket itself (the same storage configured twice)', async () => {
    await connect({ account_id: PLATFORM, bucket: DRAFTS, public_bucket: 'customer-public' });
    const body = 'bytes of image', key = `${PREFIX}/originals/${sha(body)}/image.png`;
    put(PLATFORM, DRAFTS, key, body);
    await getStore().setDoc(mediaPath('image'), { filename: 'image.png', sha256: sha(body), size_bytes: 14, r2_key: key,
      storage: { ...organizationStorage(key), account_id: PLATFORM, bucket: DRAFTS }, migration_source: draftSource(key) });
    // Also for a different key in that bucket: it is the Organization's bucket.
    await getStore().setDoc(mediaPath('other'), { filename: 'other.png', sha256: sha(body), size_bytes: 14, r2_key: key,
      storage: { ...organizationStorage(key), account_id: PLATFORM, bucket: DRAFTS }, migration_source: draftSource(`${PREFIX}/uploads/u1/other.png`) });
    expect(await sourceTotals({ apply: true, ignoreGrace: true })).toMatchObject({ leftovers: 2, eligible: 0, blocked_by: { same_storage: 2 } });
    expect(deletes).toEqual([]);
    expect(has(PLATFORM, DRAFTS, key)).toBe(true);
  });

  it('leaves an Organization without connected storage untouched', async () => {
    const key = await migrated('image');
    await getStore().setDoc(mediaPath('draft'), { filename: 'draft.png', sha256: sha('draft'), size_bytes: 5, r2_key: `${PREFIX}/originals/d/draft.png`, storage: draftStorage(`${PREFIX}/originals/d/draft.png`) });
    await getStore().updateDoc(connectionPath('org', 'cloudflare'), { status: 'disconnected' });
    const report = await reviewSiteLeftovers('org', 'site', { apply: true, ignoreGrace: true });
    expect(report.totals.find(entry => entry.kind === 'media_source')).toMatchObject({ eligible: 0, blocked_by: { organization_not_connected: 1 } });
    expect(report.totals.find(entry => entry.kind === 'media')).toMatchObject({ leftovers: 1, bytes: 5, blocked_by: { organization_not_connected: 1 } });
    expect(deletes).toEqual([]);
    expect(has(PLATFORM, DRAFTS, key)).toBe(true);
    expect((await record('image')).migration_source.removed_at).toBeUndefined();
  });

  it('leaves a Site that is moving to another Organization untouched', async () => {
    await migrated('image');
    await getStore().updateDoc(paths.site('org', 'site'), { transfer: { status: 'executing' } });
    expect(await sourceTotals({ apply: true })).toMatchObject({ eligible: 0, blocked_by: { site_transfer: 1 } });
    expect(deletes).toEqual([]);
  });

  it('keeps the record unchanged when storage does not confirm, and finishes on a later pass', async () => {
    const key = await migrated('image');
    failDeletes = true;
    expect(await sourceTotals({ apply: true })).toMatchObject({ eligible: 1, removed: 0, failed: 1 });
    expect((await record('image')).migration_source.removed_at).toBeUndefined();
    failDeletes = false;
    // The object is already gone (an earlier run deleted it and stopped before marking): that counts as removed.
    objects.delete(`${PLATFORM}/${DRAFTS}/${key}`);
    expect(await runPlatformLeftoverPass('org', 'site')).toMatchObject({ removed: 1, failed: 0, next: null, due_at: null });
    expect((await record('image')).migration_source.removed_at).toBeTruthy();
  });

  it('reads a bounded page and continues from its cursor', async () => {
    const keys = [await migrated('a'), await migrated('b'), await migrated('c')];
    const first = await reviewSiteLeftovers('org', 'site', { apply: true, limit: 2 });
    expect(first.next).toBe('b');
    expect(first.totals[0]).toMatchObject({ leftovers: 2, removed: 2 });
    const second = await reviewSiteLeftovers('org', 'site', { apply: true, limit: 2, after: first.next });
    expect(second).toMatchObject({ next: null, totals: [{ leftovers: 1, removed: 1 }] });
    for (const key of keys) expect(has(PLATFORM, DRAFTS, key)).toBe(false);
  });

  it('counts a shared copy once across pages', async () => {
    const key = await migrated('first');
    await migrated('second', { body: 'bytes of first', key });
    await migrated('third');
    const first = await reviewSiteLeftovers('org', 'site', { apply: true, limit: 1 });
    expect(first).toMatchObject({ next: 'first', totals: [{ leftovers: 1, removed: 1, removed_bytes: 14 }] });
    // The record sharing it was marked with the first page: it is not a second leftover.
    expect((await record('second')).migration_source.removed_at).toBeTruthy();
    const second = await reviewSiteLeftovers('org', 'site', { apply: true, limit: 1, after: first.next });
    expect(second).toMatchObject({ next: null, totals: [{ leftovers: 1, removed: 1 }] });
    expect(deletes.flatMap(batch => batch.keys)).toHaveLength(2);
  });

  it('keeps a copy that a record is stored at by the time it would be deleted', async () => {
    const key = await migrated('image');
    // The same file is uploaded again and frozen at the same key while the pass is checking the Organization's copy.
    duringHead = () => getStore().setDoc(mediaPath('late'), { filename: 'image.png', sha256: sha('bytes of image'), size_bytes: 14, r2_key: key, storage: draftStorage(key) });
    expect(await sourceTotals({ apply: true })).toMatchObject({ leftovers: 1, eligible: 0, blocked: 1, blocked_by: { key_shared: 1 }, removed: 0, failed: 0 });
    expect(deletes).toEqual([]);
    expect(has(PLATFORM, DRAFTS, key)).toBe(true);
    expect((await record('image')).migration_source.removed_at).toBeUndefined();
  });

  it('keeps a copy while an unfinished upload with the same file name could be stored at its key', async () => {
    const key = await migrated('image');
    const uploading = (filename: string) => getStore().setDoc(mediaPath('pending'), { filename, storage: { ...draftStorage(`${PREFIX}/uploads/u1/${filename}`), state: 'uploading' } });
    await uploading('image.png');
    expect(await sourceTotals({ apply: true })).toMatchObject({ eligible: 0, blocked_by: { key_shared: 1 } });
    expect(deletes).toEqual([]);
    // Another file name can never be frozen at this key.
    await uploading('other.png');
    expect(await sourceTotals({ apply: true })).toMatchObject({ removed: 1 });
    expect(has(PLATFORM, DRAFTS, key)).toBe(false);
  });

  it('keeps a copy whose record changed, or gained a second record, while it was checked', async () => {
    const changed = await migrated('changed');
    duringHead = () => getStore().updateDoc(mediaPath('changed'), { storage: { ...organizationStorage(changed), generation: 'reconnected' } });
    expect(await sourceTotals({ apply: true })).toMatchObject({ eligible: 0, blocked_by: { check_failed: 1 }, removed: 0 });
    expect(deletes).toEqual([]);

    await getStore().deleteDoc(mediaPath('changed'));
    const key = await migrated('image');
    duringHead = () => migrated('twin', { body: 'bytes of image', key, recorded: ago(DAY) }).then(() => {});
    expect(await sourceTotals({ apply: true })).toMatchObject({ eligible: 0, blocked_by: { check_failed: 1 }, removed: 0 });
    expect(deletes).toEqual([]);
    expect(has(PLATFORM, DRAFTS, key)).toBe(true);
  });

  it('keeps the copy of a record that is not stored, ready, in the connected bucket', async () => {
    const uploading = await migrated('uploading');
    await getStore().updateDoc(mediaPath('uploading'), { storage: { ...organizationStorage(uploading), state: 'uploading' } });
    // The Organization connected another bucket since: this record's file is not in it.
    const elsewhere = await migrated('elsewhere');
    await getStore().updateDoc(mediaPath('elsewhere'), { storage: { ...organizationStorage(elsewhere), bucket: 'customer-earlier' } });
    const account = await migrated('account');
    await getStore().updateDoc(mediaPath('account'), { storage: { ...organizationStorage(account), account_id: 'c'.repeat(32) } });
    expect(await sourceTotals({ apply: true, ignoreGrace: true })).toMatchObject({ leftovers: 3, eligible: 0, blocked_by: { record_not_ready: 3 } });
    expect(deletes).toEqual([]);
  });

  it('never deletes an earlier copy named in the Organization public bucket', async () => {
    const key = await migrated('image');
    await getStore().updateDoc(mediaPath('image'), { migration_source: { ...draftSource(key), account_id: CUSTOMER, bucket: 'customer-public' } });
    expect(await sourceTotals({ apply: true, ignoreGrace: true })).toMatchObject({ eligible: 0, blocked_by: { same_storage: 1 } });
    expect(deletes).toEqual([]);
  });

  it('tells buckets with the same name in different accounts apart', async () => {
    // The Organization's bucket has the platform bucket's name, in its own account.
    await connect({ account_id: CUSTOMER, bucket: DRAFTS, public_bucket: 'customer-public' });
    const body = 'bytes of image', key = `${PREFIX}/originals/${sha(body)}/image.png`;
    put(PLATFORM, DRAFTS, key, body, false); put(CUSTOMER, DRAFTS, key, body);
    await getStore().setDoc(mediaPath('image'), { filename: 'image.png', sha256: sha(body), size_bytes: 14, r2_key: key,
      storage: { ...organizationStorage(key), bucket: DRAFTS }, migration_source: draftSource(key) });
    // A source in a third account is not the platform's bucket, whatever its name.
    const foreign = await migrated('foreign');
    await getStore().updateDoc(mediaPath('foreign'), { storage: { ...organizationStorage(foreign), bucket: DRAFTS }, migration_source: { ...draftSource(foreign), account_id: 'c'.repeat(32) } });
    put(CUSTOMER, DRAFTS, foreign, 'bytes of foreign');
    expect(await sourceTotals({ apply: true })).toMatchObject({ leftovers: 2, removed: 1, blocked_by: { platform_storage_unavailable: 1 } });
    expect(deletes).toEqual([{ where: `${PLATFORM}/${DRAFTS}`, keys: [key] }]);
    expect(has(CUSTOMER, DRAFTS, key)).toBe(true);
    expect(has(PLATFORM, DRAFTS, foreign)).toBe(true);
  });

  it('removes nothing when this installation has no private draft bucket of its own', async () => {
    const key = await migrated('image');
    vi.stubEnv('R2_PRIVATE_BUCKET', '');
    expect(await sourceTotals({ apply: true, ignoreGrace: true })).toMatchObject({ eligible: 0, blocked_by: { platform_storage_unavailable: 1 } });
    // One bucket configured as both the private and the managed public one is not a draft bucket either.
    vi.stubEnv('R2_PRIVATE_BUCKET', DRAFTS); vi.stubEnv('R2_BUCKET', DRAFTS);
    expect(await sourceTotals({ apply: true, ignoreGrace: true })).toMatchObject({ eligible: 0, blocked_by: { platform_storage_unavailable: 1 } });
    vi.stubEnv('R2_BUCKET', 'managed-public'); vi.stubEnv('R2_SECRET_ACCESS_KEY', '');
    expect(await sourceTotals({ apply: true, ignoreGrace: true })).toMatchObject({ eligible: 0, blocked_by: { platform_storage_unavailable: 1 } });
    expect(deletes).toEqual([]);
    expect(has(PLATFORM, DRAFTS, key)).toBe(true);
  });

  it('keeps the copy when the Organization bucket refuses the check, and reports it as failed to the chain', async () => {
    const key = await migrated('image');
    refuseHead = 403;
    expect(await sourceTotals({ apply: true })).toMatchObject({ eligible: 0, blocked_by: { check_failed: 1 }, removed: 0 });
    expect(await runPlatformLeftoverPass('org', 'site')).toMatchObject({ removed: 0, failed: 1 });
    expect(deletes).toEqual([]);
    expect(has(PLATFORM, DRAFTS, key)).toBe(true);
  });

  it('keeps the copy of a record without a recorded size', async () => {
    const key = await migrated('image');
    const { size_bytes: _size, ...rest } = await record('image');
    await getStore().setDoc(mediaPath('image'), rest);
    expect(await sourceTotals({ apply: true })).toMatchObject({ eligible: 0, blocked_by: { destination_mismatch: 1 } });
    expect(has(PLATFORM, DRAFTS, key)).toBe(true);
  });

  it('keeps everything of a Site without a valid media id', async () => {
    await migrated('image');
    for (const mediaId of ['ABCDEFGHIJ', 'abc', '']) {
      await getStore().updateDoc(paths.site('org', 'site'), { media_id: mediaId });
      expect(await sourceTotals({ apply: true })).toMatchObject({ eligible: 0, blocked_by: { key_outside_site: 1 } });
    }
    expect(deletes).toEqual([]);
  });

  it('deletes nothing while the installation holds scheduled work', async () => {
    const key = await migrated('image');
    vi.stubEnv('TYPEROLL_SCHEDULED_WORK', 'hold');
    expect(await sourceTotals({ apply: true })).toMatchObject({ eligible: 1, removed: 0, failed: 1 });
    expect(deletes).toEqual([]);
    expect(has(PLATFORM, DRAFTS, key)).toBe(true);
    expect((await record('image')).migration_source.removed_at).toBeUndefined();
  });
});

describe('fonts', () => {
  const served = 'woff2 bytes', original = 'ttf bytes';
  const file = { format: 'woff2', bytes: Buffer.byteLength(served), sha256: sha(served), key: `${PREFIX}/fonts/${sha(served)}.woff2` };
  const source = { format: 'ttf', bytes: Buffer.byteLength(original), sha256: sha(original), key: `${PREFIX}/fonts/originals/${sha(original)}.ttf` };
  const fontPath = paths.font('org', 'site', 'font');
  const draftFont = async (storage: Record<string, unknown> = { provider: 'draft_r2', account_id: PLATFORM, bucket: DRAFTS }) => {
    put(PLATFORM, DRAFTS, file.key, served, false); put(PLATFORM, DRAFTS, source.key, original, false);
    await getStore().setDoc(fontPath, { family: 'Test Sans', weight: 400, style: 'normal', file, original: source, licence: { confirmed: true, by: 'a@example.com', at: '' }, created_at: '2026-01-01T00:00:00.000Z', storage });
  };

  it('copies a font to the Organization bucket, verifies it, switches the document and removes the platform copy after the grace period', async () => {
    await draftFont();
    expect((await reviewSiteLeftovers('org', 'site')).totals).toEqual([expect.objectContaining({ provider: 'draft_r2', kind: 'font', leftovers: 2, bytes: file.bytes + source.bytes, blocked_by: { not_moved: 2 } })]);

    expect(await moveSiteFonts('org', 'site')).toEqual({ moved: 1, failed: 0, retry_at: null });
    expect(objects.get(`${CUSTOMER}/${OWN}/${file.key}`)).toMatchObject({ sha256: file.sha256 });
    expect(objects.get(`${CUSTOMER}/${OWN}/${source.key}`)).toMatchObject({ sha256: source.sha256 });
    const moved = await getStore().getDoc<any>(fontPath);
    expect(moved.storage).toEqual({ provider: 'organization_r2', account_id: CUSTOMER, bucket: OWN });
    expect(moved.migration_source).toMatchObject({ provider: 'draft_r2', account_id: PLATFORM, bucket: DRAFTS, recorded_at: expect.any(String) });
    // The library reads the font from where the document now says, and does not show where it was.
    const { readSiteFont, readSiteFontBytes } = await import('../../lib/fonts/font-library');
    const font = (await readSiteFont('org', 'site', 'font'))!;
    expect(font).not.toHaveProperty('migration_source');
    expect(font).not.toHaveProperty('storage');
    expect(Buffer.from(await readSiteFontBytes('org', 'site', font)).toString()).toBe(served);

    // Within the grace period the platform copy stays; after it, both files go.
    expect((await reviewSiteLeftovers('org', 'site', { apply: true })).totals).toEqual([expect.objectContaining({ kind: 'font_source', leftovers: 2, blocked_by: { grace_not_over: 2 } })]);
    expect(deletes).toEqual([]);
    const later = await reviewSiteLeftovers('org', 'site', { apply: true, now: Date.now() + PLATFORM_SOURCE_GRACE_MS + 60_000 });
    expect(later.totals).toEqual([expect.objectContaining({ kind: 'font_source', eligible: 2, removed: 2, removed_bytes: file.bytes + source.bytes })]);
    expect(deletes).toEqual([{ where: `${PLATFORM}/${DRAFTS}`, keys: [file.key, source.key] }]);
    expect(has(CUSTOMER, OWN, file.key) && has(CUSTOMER, OWN, source.key)).toBe(true);
    expect((await getStore().getDoc<any>(fontPath)).migration_source.removed_at).toBeTruthy();
    expect((await reviewSiteLeftovers('org', 'site', { apply: true, ignoreGrace: true })).totals).toEqual([]);
  });

  it('does not switch a font whose bytes are not the recorded file, and tries again later', async () => {
    await draftFont();
    put(PLATFORM, DRAFTS, file.key, 'woff2 BYTES', false);
    const result = await moveSiteFonts('org', 'site');
    expect(result).toMatchObject({ moved: 0, failed: 1 });
    expect(result.retry_at).toBeGreaterThan(Date.now());
    expect(await getStore().getDoc<any>(fontPath)).toMatchObject({ storage: { provider: 'draft_r2' }, migration_attempts: 1 });
    expect(has(CUSTOMER, OWN, file.key)).toBe(false);
    expect(deletes).toEqual([]);
  });

  it('keeps the platform copy of a moved font whose Organization copy is gone', async () => {
    await draftFont();
    await moveSiteFonts('org', 'site');
    objects.delete(`${CUSTOMER}/${OWN}/${source.key}`);
    expect((await reviewSiteLeftovers('org', 'site', { apply: true, ignoreGrace: true })).totals).toEqual([expect.objectContaining({ kind: 'font_source', eligible: 0, blocked_by: { destination_missing: 2 } })]);
    expect(deletes).toEqual([]);
  });

  it('leaves fonts alone without connected storage, and fonts kept in the datastore always', async () => {
    await draftFont();
    await getStore().setDoc(paths.font('org', 'site', 'local'), { family: 'Local', file, licence: { confirmed: true, by: '', at: '' }, created_at: '', storage: { provider: 'datastore' } });
    await getStore().updateDoc(connectionPath('org', 'cloudflare'), { media_ready: false });
    expect(await moveSiteFonts('org', 'site')).toEqual({ moved: 0, failed: 0, retry_at: null });
    expect((await reviewSiteLeftovers('org', 'site', { apply: true, ignoreGrace: true })).totals).toEqual([expect.objectContaining({ kind: 'font', leftovers: 2, blocked_by: { organization_not_connected: 2 } })]);
    await connect();
    await moveSiteFonts('org', 'site');
    expect((await getStore().getDoc<any>(paths.font('org', 'site', 'local'))).storage).toEqual({ provider: 'datastore' });
    expect(deletes).toEqual([]);
  });

  it('only renames the storage of a font whose draft bucket is the Organization bucket, and deletes nothing', async () => {
    await connect({ account_id: PLATFORM, bucket: DRAFTS, public_bucket: 'customer-public' });
    await draftFont();
    expect(await moveSiteFonts('org', 'site')).toMatchObject({ moved: 1, failed: 0 });
    const font = await getStore().getDoc<any>(fontPath);
    expect(font.storage).toEqual({ provider: 'organization_r2', account_id: PLATFORM, bucket: DRAFTS });
    expect(font.migration_source).toBeUndefined();
    expect((await reviewSiteLeftovers('org', 'site', { apply: true, ignoreGrace: true })).totals).toEqual([]);
    expect(deletes).toEqual([]);
    expect(has(PLATFORM, DRAFTS, file.key)).toBe(true);
  });

  it('removes a deleted font\'s earlier copy with it', async () => {
    await draftFont();
    await moveSiteFonts('org', 'site');
    const { deleteSiteFont } = await import('../../lib/fonts/font-library');
    await deleteSiteFont('org', 'site', 'font');
    expect(deletes).toEqual([{ where: `${CUSTOMER}/${OWN}`, keys: [file.key, source.key] }, { where: `${PLATFORM}/${DRAFTS}`, keys: [file.key, source.key] }]);
  });

  const fontSource = (recorded = ago(8 * DAY)) => ({ provider: 'draft_r2', account_id: PLATFORM, bucket: DRAFTS, recorded_at: recorded });
  /** A font already moved to the Organization's bucket, with both copies of both files in storage. */
  const movedFont = async (id = 'font', recorded = ago(8 * DAY)) => {
    for (const [account, bucket, withSha] of [[PLATFORM, DRAFTS, false], [CUSTOMER, OWN, true]] as const) { put(account, bucket, file.key, served, withSha); put(account, bucket, source.key, original, withSha); }
    await getStore().setDoc(paths.font('org', 'site', id), { family: 'Test Sans', weight: 400, style: 'normal', file, original: source, licence: { confirmed: true, by: 'a@example.com', at: '' }, created_at: '2026-01-01T00:00:00.000Z',
      storage: { provider: 'organization_r2', account_id: CUSTOMER, bucket: OWN }, migration_source: fontSource(recorded) });
  };
  const fontTotals = async (options: Parameters<typeof reviewSiteLeftovers>[2] = { apply: true }) => (await reviewSiteLeftovers('org', 'site', options)).totals.find(entry => entry.kind === 'font_source');

  it('removes a copy two fonts name only when both may lose it, once', async () => {
    await movedFont('first');
    await movedFont('second', ago(DAY));
    expect(await fontTotals()).toMatchObject({ leftovers: 2, eligible: 0, blocked_by: { grace_not_over: 2 }, removed: 0 });
    expect(deletes).toEqual([]);
    expect(has(PLATFORM, DRAFTS, file.key)).toBe(true);

    await getStore().updateDoc(paths.font('org', 'site', 'second'), { migration_source: fontSource() });
    expect(await fontTotals()).toMatchObject({ leftovers: 2, eligible: 2, removed: 2, removed_bytes: file.bytes + source.bytes });
    expect(deletes).toEqual([{ where: `${PLATFORM}/${DRAFTS}`, keys: [file.key, source.key] }]);
    for (const id of ['first', 'second']) expect((await getStore().getDoc<any>(paths.font('org', 'site', id))).migration_source.removed_at).toBeTruthy();
  });

  it('keeps a copy that a font still stored on the platform reads, also one that appears while it is checked', async () => {
    await movedFont();
    await getStore().setDoc(paths.font('org', 'site', 'draft'), { family: 'Test Sans', file, original: source, licence: { confirmed: true, by: '', at: '' }, created_at: '', storage: { provider: 'draft_r2', account_id: PLATFORM, bucket: DRAFTS } });
    expect(await fontTotals()).toMatchObject({ eligible: 0, blocked_by: { key_shared: 2 }, removed: 0 });
    expect(deletes).toEqual([]);

    await getStore().deleteDoc(paths.font('org', 'site', 'draft'));
    duringHead = () => getStore().setDoc(paths.font('org', 'site', 'late'), { family: 'Test Sans', file, licence: { confirmed: true, by: '', at: '' }, created_at: '', storage: { provider: 'draft_r2', account_id: PLATFORM, bucket: DRAFTS } });
    // The late font reads the served file from the platform: that object stays, the other goes.
    expect(await fontTotals()).toMatchObject({ eligible: 1, blocked_by: { key_shared: 1 }, removed: 1 });
    expect(deletes).toEqual([{ where: `${PLATFORM}/${DRAFTS}`, keys: [source.key] }]);
    expect(has(PLATFORM, DRAFTS, file.key)).toBe(true);
    // Not marked while one of its files' copies is still there.
    expect((await getStore().getDoc<any>(fontPath)).migration_source.removed_at).toBeUndefined();
  });

  it('keeps a font copy outside the Site prefix, of a moving Site, and when another Site has the same media id', async () => {
    await movedFont();
    await getStore().updateDoc(paths.site('org', 'site'), { media_id: 'zzzzzzzzzz' });
    expect(await fontTotals()).toMatchObject({ eligible: 0, blocked_by: { key_outside_site: 2 } });
    await getStore().updateDoc(paths.site('org', 'site'), { media_id: 'abcdefghij', transfer: { status: 'executing' } });
    expect(await fontTotals()).toMatchObject({ eligible: 0, blocked_by: { site_transfer: 2 } });
    await getStore().updateDoc(paths.site('org', 'site'), { transfer: null });
    await getStore().setDoc('organizations/other', { name: 'Other' });
    await getStore().setDoc(paths.site('other', 'moved-site'), { name: 'Moved', media_id: 'abcdefghij' });
    expect(await fontTotals()).toMatchObject({ eligible: 0, blocked_by: { key_shared: 2 } });
    expect(deletes).toEqual([]);
  });

  it('leaves a deleted font\'s earlier copy when it cannot be shown to be this Site\'s alone', async () => {
    const { deleteSiteFont } = await import('../../lib/fonts/font-library');
    const organizationOnly = [{ where: `${CUSTOMER}/${OWN}`, keys: [file.key, source.key] }];

    // The Site is moving to another Organization.
    await movedFont();
    await getStore().updateDoc(paths.site('org', 'site'), { transfer: { status: 'executing' } });
    await deleteSiteFont('org', 'site', 'font');
    expect(deletes).toEqual(organizationOnly);

    // Another Site has the same media id.
    deletes = [];
    await getStore().updateDoc(paths.site('org', 'site'), { transfer: null });
    await getStore().setDoc('organizations/other', { name: 'Other' });
    await getStore().setDoc(paths.site('other', 'moved-site'), { name: 'Moved', media_id: 'abcdefghij' });
    await movedFont();
    await deleteSiteFont('org', 'site', 'font');
    expect(deletes).toEqual(organizationOnly);
    await getStore().deleteDoc(paths.site('other', 'moved-site'));

    // The earlier copy is not in this installation's draft bucket.
    deletes = [];
    await movedFont();
    await getStore().updateDoc(fontPath, { migration_source: { ...fontSource(), bucket: 'earlier-drafts' } });
    await deleteSiteFont('org', 'site', 'font');
    expect(deletes).toEqual(organizationOnly);
    expect(has(PLATFORM, DRAFTS, file.key) && has(PLATFORM, DRAFTS, source.key)).toBe(true);
  });

  it('deletes no object of a deleted font that another font still names, and nothing twice in one bucket', async () => {
    const { deleteSiteFont } = await import('../../lib/fonts/font-library');
    await movedFont('first');
    await movedFont('second');
    await deleteSiteFont('org', 'site', 'first');
    expect(deletes.flatMap(batch => batch.keys)).toEqual([]);
    expect(has(PLATFORM, DRAFTS, file.key) && has(CUSTOMER, OWN, file.key)).toBe(true);

    // The earlier copy recorded in the bucket the font is stored in: one deletion, as the font's own files.
    await getStore().updateDoc(paths.font('org', 'site', 'second'), { migration_source: { ...fontSource(), account_id: CUSTOMER, bucket: OWN } });
    await deleteSiteFont('org', 'site', 'second');
    expect(deletes).toEqual([{ where: `${CUSTOMER}/${OWN}`, keys: [file.key, source.key] }]);
    expect(has(PLATFORM, DRAFTS, file.key)).toBe(true);
  });
});

describe('with the Site\'s media chain', () => {
  const job = () => getStore().getDoc<any>(mediaMigrationPaths.site('org', 'site'));

  it('moves fonts and schedules the removal for when the grace period ends', async () => {
    const key = await migrated('image', { recorded: ago(DAY) });
    put(PLATFORM, DRAFTS, `${PREFIX}/fonts/f.woff2`, 'font', false);
    await getStore().setDoc(paths.font('org', 'site', 'font'), { family: 'F', file: { format: 'woff2', bytes: 4, sha256: sha('font'), key: `${PREFIX}/fonts/f.woff2` },
      licence: { confirmed: true, by: '', at: '' }, created_at: '', storage: { provider: 'draft_r2', account_id: PLATFORM, bucket: DRAFTS } });
    await requestMediaMigration('org', 'site');
    const delay = await executeMediaMigration('org', 'site');
    // The media copy's period ends first, in six days.
    expect(delay).toBeGreaterThan(5 * DAY);
    expect(delay).toBeLessThanOrEqual(6 * DAY);
    expect((await getStore().getDoc<any>(paths.font('org', 'site', 'font'))).storage.provider).toBe('organization_r2');
    expect(await job()).toMatchObject({ state: 'complete', source_cleanup_pending: true, source_cleanup_cursor: null });
    expect(has(PLATFORM, DRAFTS, key)).toBe(true);
    expect(deletes).toEqual([]);
  });

  it('asks a finished Site\'s chain again once its follow-up is due, and stops when nothing is left', async () => {
    const key = await migrated('image');
    await requestMediaMigration('org', 'site');
    await getStore().updateDoc(mediaMigrationPaths.site('org', 'site'), { state: 'complete', source_cleanup_pending: true, source_cleanup_at: Date.now() + DAY });
    vi.mocked(enqueueMediaMigration).mockClear();
    await runPendingMediaMigrations();
    expect(enqueueMediaMigration).not.toHaveBeenCalled();
    await getStore().updateDoc(mediaMigrationPaths.site('org', 'site'), { source_cleanup_at: Date.now() - 1_000 });
    await runPendingMediaMigrations();
    expect(enqueueMediaMigration).toHaveBeenCalledExactlyOnceWith('org', 0, 'site');

    expect(await executeMediaMigration('org', 'site')).toBeNull();
    expect(has(PLATFORM, DRAFTS, key)).toBe(false);
    expect(await job()).toMatchObject({ state: 'complete', source_cleanup_pending: false, source_cleanup_at: 0 });
    vi.mocked(enqueueMediaMigration).mockClear();
    await runPendingMediaMigrations();
    expect(enqueueMediaMigration).not.toHaveBeenCalled();
  });

  it('starts the chain of a Site that has only fonts in platform storage', async () => {
    await getStore().setDoc(paths.font('org', 'site', 'font'), { family: 'F', file: { format: 'woff2', bytes: 4, sha256: sha('font'), key: `${PREFIX}/fonts/f.woff2` },
      licence: { confirmed: true, by: '', at: '' }, created_at: '', storage: { provider: 'draft_r2', account_id: PLATFORM, bucket: DRAFTS } });
    await requestMediaMigration('org', 'site');
    expect(await job()).toMatchObject({ state: 'complete' });
    expect(enqueueMediaMigration).toHaveBeenCalledExactlyOnceWith('org', 0, 'site');
  });

  it('waits longer after each pass that leaves something undone, up to a week, and starts over once one succeeds', async () => {
    expect([1, 2, 3, 5, 6, 60].map(sourceCleanupRetryMs)).toEqual([SOURCE_CLEANUP_RETRY_MS, 2 * SOURCE_CLEANUP_RETRY_MS, 4 * SOURCE_CLEANUP_RETRY_MS, 16 * SOURCE_CLEANUP_RETRY_MS, SOURCE_CLEANUP_RETRY_MAX_MS, SOURCE_CLEANUP_RETRY_MAX_MS]);
    const key = await migrated('image');
    await requestMediaMigration('org', 'site');
    // Deletions held (a replacement being restored), then storage refusing the check, then storage failing.
    vi.stubEnv('TYPEROLL_SCHEDULED_WORK', 'hold');
    const first = await executeMediaMigration('org', 'site');
    expect(first).toBeGreaterThan(SOURCE_CLEANUP_RETRY_MS - 60_000);
    expect(first).toBeLessThanOrEqual(SOURCE_CLEANUP_RETRY_MS);
    expect(await job()).toMatchObject({ source_cleanup_pending: true, source_cleanup_failures: 1 });
    vi.stubEnv('TYPEROLL_SCHEDULED_WORK', '');
    refuseHead = 403;
    const second = await executeMediaMigration('org', 'site');
    expect(second).toBeGreaterThan(2 * SOURCE_CLEANUP_RETRY_MS - 60_000);
    expect(second).toBeLessThanOrEqual(2 * SOURCE_CLEANUP_RETRY_MS);
    refuseHead = null; failDeletes = true;
    await getStore().updateDoc(mediaMigrationPaths.site('org', 'site'), { source_cleanup_failures: 9 });
    const capped = await executeMediaMigration('org', 'site');
    expect(capped).toBeGreaterThan(SOURCE_CLEANUP_RETRY_MAX_MS - 60_000);
    expect(capped).toBeLessThanOrEqual(SOURCE_CLEANUP_RETRY_MAX_MS);
    expect(await job()).toMatchObject({ source_cleanup_failures: 10 });
    expect(has(PLATFORM, DRAFTS, key)).toBe(true);

    failDeletes = false;
    expect(await executeMediaMigration('org', 'site')).toBeNull();
    expect(await job()).toMatchObject({ source_cleanup_pending: false, source_cleanup_failures: 0 });
    expect(has(PLATFORM, DRAFTS, key)).toBe(false);
  });
});

describe('operator API: platform storage leftovers', () => {
  const operator = { id: 'admin-1', email: 'admin@example.com' };

  it('announces the feature', () => {
    expect(OPERATOR_API_FEATURES).toContain('platform_storage_leftovers');
  });

  it('reports without writing by default, and removes only with apply', async () => {
    const due = await migrated('due');
    const waiting = await migrated('waiting', { recorded: ago(DAY) });
    await migrated('unrecorded', { recorded: null });
    const api = createOperatorApi();
    const report = await api.reviewPlatformStorageLeftovers({ operator });
    expect(report).toMatchObject({ dry_run: true, ignore_grace: false, organizations: 1, sites: 1, grace_started: 0, migrations_requested: 0, next: null,
      totals: [{ provider: 'draft_r2', kind: 'media_source', leftovers: 3, eligible: 1, blocked_by: { grace_not_over: 2 }, removed: 0 }],
      by_organization: [{ org_id: 'org', connected: true, sites: 1 }] });
    expect(deletes).toEqual([]);
    expect((await record('unrecorded')).migration_source.recorded_at).toBeUndefined();
    expect(JSON.stringify(report)).not.toMatch(/private-drafts|customer-private|synthetic/);

    const applied = await api.reviewPlatformStorageLeftovers({ operator, orgId: 'org', apply: true });
    expect(applied).toMatchObject({ dry_run: false, grace_started: 1, totals: [{ removed: 1, blocked_by: { grace_not_over: 2 } }] });
    expect(deletes).toEqual([{ where: `${PLATFORM}/${DRAFTS}`, keys: [due] }]);

    const forced = await api.reviewPlatformStorageLeftovers({ operator, orgId: 'org', siteId: 'site', apply: true, ignoreGrace: true });
    expect(forced).toMatchObject({ ignore_grace: true, totals: [{ leftovers: 2, removed: 2 }] });
    expect(has(PLATFORM, DRAFTS, waiting)).toBe(false);
    expect((await api.reviewPlatformStorageLeftovers({ operator })).totals).toEqual([]);
  });

  it('asks a connected Site\'s media chain to move what is still stored on the platform', async () => {
    await getStore().setDoc(mediaPath('draft'), { filename: 'draft.png', sha256: sha('draft'), size_bytes: 5, r2_key: `${PREFIX}/originals/d/draft.png`, storage: draftStorage(`${PREFIX}/originals/d/draft.png`) });
    const api = createOperatorApi();
    expect(await api.reviewPlatformStorageLeftovers({ operator })).toMatchObject({ migrations_requested: 0, totals: [{ kind: 'media', blocked_by: { not_moved: 1 } }] });
    expect(enqueueMediaMigration).not.toHaveBeenCalled();
    expect(await api.reviewPlatformStorageLeftovers({ operator, apply: true })).toMatchObject({ migrations_requested: 1 });
    expect(enqueueMediaMigration).toHaveBeenCalledWith('org', 0, 'site');
  });

  it('is bounded and continues from its cursor across Sites', async () => {
    await getStore().setDoc(paths.site('org', 'second'), { name: 'Second', media_id: 'klmnopqrst' });
    await migrated('a');
    const body = 'second site', key = `private/media/klmnopqrst/originals/${sha(body)}/b.png`;
    put(PLATFORM, DRAFTS, key, body, false); put(CUSTOMER, OWN, key, body);
    await getStore().setDoc(mediaPath('b', 'second'), { filename: 'b.png', sha256: sha(body), size_bytes: Buffer.byteLength(body), r2_key: key, storage: organizationStorage(key), migration_source: draftSource(key) });
    const api = createOperatorApi();
    const first = await api.reviewPlatformStorageLeftovers({ operator, apply: true, limit: 1 });
    expect(first).toMatchObject({ sites: 1, next: 'org/site/', totals: [{ removed: 1 }] });
    const second = await api.reviewPlatformStorageLeftovers({ operator, apply: true, limit: 1, cursor: first.next });
    expect(second).toMatchObject({ sites: 1, next: null, totals: [{ removed: 1 }] });
    expect(has(PLATFORM, DRAFTS, key)).toBe(false);
  });

  it('puts a Site whose grace period it started down for its follow-up, so no second call is needed', async () => {
    // Migrated before the removal existed: no time on the source, and the Site never had a job of its own.
    const key = await migrated('old', { recorded: null });
    const api = createOperatorApi();
    const job = () => getStore().getDoc<any>(mediaMigrationPaths.site('org', 'site'));
    await api.reviewPlatformStorageLeftovers({ operator });
    expect(await job()).toBeNull();

    expect(await api.reviewPlatformStorageLeftovers({ operator, apply: true })).toMatchObject({ grace_started: 1, totals: [{ removed: 0 }] });
    const scheduled = await job();
    expect(scheduled).toMatchObject({ org_id: 'org', site_id: 'site', scope: 'site', state: 'complete', source_cleanup_pending: true });
    expect(scheduled.source_cleanup_at).toBeGreaterThan(Date.now() + PLATFORM_SOURCE_GRACE_MS - 60_000);
    expect(scheduled.source_cleanup_at).toBeLessThanOrEqual(Date.now() + PLATFORM_SOURCE_GRACE_MS);
    // A later call does not push an earlier time back.
    await getStore().updateDoc(mediaMigrationPaths.site('org', 'site'), { source_cleanup_at: Date.now() + DAY });
    await api.reviewPlatformStorageLeftovers({ operator, apply: true });
    expect((await job()).source_cleanup_at).toBeLessThanOrEqual(Date.now() + DAY);
    await runPendingMediaMigrations();
    expect(enqueueMediaMigration).not.toHaveBeenCalled();

    // The grace period is over: the recovery puts the Site on its chain, and the chain removes the copy.
    await getStore().updateDoc(mediaMigrationPaths.site('org', 'site'), { source_cleanup_at: Date.now() - 1_000 });
    await getStore().updateDoc(mediaPath('old'), { migration_source: draftSource(key) });
    await runPendingMediaMigrations();
    expect(enqueueMediaMigration).toHaveBeenCalledExactlyOnceWith('org', 0, 'site');
    expect(await executeMediaMigration('org', 'site')).toBeNull();
    expect(has(PLATFORM, DRAFTS, key)).toBe(false);
    expect(has(CUSTOMER, OWN, key)).toBe(true);
    expect(await job()).toMatchObject({ state: 'complete', source_cleanup_pending: false });
  });

  it('refuses an unnamed administrator, a grace override without apply, and a foreign cursor', async () => {
    const api = createOperatorApi();
    await expect(api.reviewPlatformStorageLeftovers({ operator: { id: '' } })).rejects.toThrow(/invalid_request/);
    await expect(api.reviewPlatformStorageLeftovers({ operator, ignoreGrace: true })).rejects.toThrow(/invalid_request/);
    await expect(api.reviewPlatformStorageLeftovers({ operator, siteId: 'site' })).rejects.toThrow(/invalid_request/);
    await expect(api.reviewPlatformStorageLeftovers({ operator, orgId: 'org', cursor: 'other/site/' })).rejects.toThrow(/invalid_request/);
    await expect(api.reviewPlatformStorageLeftovers({ operator, orgId: '../x' })).rejects.toThrow(/invalid_request/);
  });
});
