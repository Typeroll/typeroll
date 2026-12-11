// The files of a transferred site (lib/site-transfer/media.ts, media-sources.ts,
// backup.ts and the media check of verify.ts), against in-memory buckets: every
// file a record names is backed up and copied, also outside the site's prefix;
// each copy is compared with the backup by sha256; a file missing or different
// in the target fails the verification and is copied again; a bucket the
// source cannot read stops the transfer before anything moves; the copy is
// bounded and resumable without counting twice; and the drain waits for media
// work that started before the freeze.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { paths, siteTransferPaths } from '@typeroll/shared';
import type { Site } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';

// ── In-memory buckets ─────────────────────────────────────────────────────

const buckets = vi.hoisted(() => new Map<string, Map<string, { bytes: Uint8Array; contentType?: string }>>());
const bucket = (name: string) => { let found = buckets.get(name); if (!found) { found = new Map(); buckets.set(name, found); } return found; };

async function bytesOf(body: unknown): Promise<Uint8Array> {
  if (body === undefined || body === null) return new Uint8Array();
  if (typeof body === 'string') return new TextEncoder().encode(body);
  if (body instanceof Uint8Array) return new Uint8Array(body);
  if (body instanceof ArrayBuffer) return new Uint8Array(body);
  if (body instanceof Blob) return new Uint8Array(await body.arrayBuffer());
  const chunks: Uint8Array[] = [];
  for await (const chunk of body as AsyncIterable<Uint8Array>) chunks.push(chunk);
  return new Uint8Array(Buffer.concat(chunks));
}

function bodyOf(bytes: Uint8Array) {
  const stream = new Response(new Uint8Array(bytes)).body! as ReadableStream<Uint8Array> & { transformToByteArray(): Promise<Uint8Array>; transformToString(): Promise<string> };
  stream.transformToByteArray = async () => bytes;
  stream.transformToString = async () => new TextDecoder().decode(bytes);
  return stream;
}

function fakeClient(name: string) {
  const objects = () => bucket(name);
  return {
    async send(command: { kind: string; input: any }) {
      const { S3ServiceError } = await import('../../lib/net/s3');
      const input = command.input;
      expect(input.Bucket ?? name).toBe(name);
      switch (command.kind) {
        case 'put': objects().set(input.Key, { bytes: await bytesOf(input.Body), contentType: input.ContentType }); return { ETag: '"e"' };
        case 'head': case 'get': {
          const found = objects().get(input.Key);
          if (!found) throw new S3ServiceError('NotFound', `${input.Key} not found`, 404);
          if (command.kind === 'head') return { ContentLength: found.bytes.byteLength, ContentType: found.contentType };
          let bytes = found.bytes;
          const range = /^bytes=(\d+)-(\d+)$/.exec(input.Range ?? '');
          if (range) bytes = bytes.slice(Number(range[1]), Number(range[2]) + 1);
          return { Body: bodyOf(bytes), ContentLength: bytes.byteLength, ContentType: found.contentType };
        }
        case 'delete': objects().delete(input.Key); return {};
        case 'delete_objects': for (const { Key } of input.Delete.Objects) objects().delete(Key); return {};
        case 'copy': {
          const [from, ...rest] = String(input.CopySource).replace(/^\//, '').split('/');
          const found = bucket(from!).get(decodeURIComponent(rest.join('/')));
          if (!found) throw new S3ServiceError('NoSuchKey', 'missing', 404);
          objects().set(input.Key, found);
          return {};
        }
        default: throw new Error(`The fake bucket does not know ${command.kind}.`);
      }
    },
    async listObjects(listed: string, prefix: string, options: { continuationToken?: string | null; maxKeys?: number } = {}) {
      expect(listed).toBe(name);
      const keys = [...objects().keys()].filter(key => key.startsWith(prefix)).sort();
      const start = options.continuationToken ? keys.findIndex(key => key > options.continuationToken!) : 0;
      const page = (start < 0 ? [] : keys.slice(start)).slice(0, options.maxKeys ?? 1000);
      const more = start >= 0 && start + page.length < keys.length;
      return { objects: page.map(key => ({ key, size: objects().get(key)!.bytes.byteLength })), next: more ? page[page.length - 1]! : null };
    },
    destroy() {},
  };
}

vi.mock('../../lib/publishing/media-storage', async original => {
  const actual = await original<typeof import('../../lib/publishing/media-storage')>();
  return {
    ...actual,
    // Same refusal as the real one: only the bucket the Organization's connection names.
    storageClient: vi.fn(async (orgId: string, location: { provider: string; account_id: string; bucket: string }) => {
      const { getConnection, connectionSummary, ConnectionError } = await import('../../lib/publishing/connections');
      if (location.provider === 'organization_r2') {
        const connection = await getConnection(orgId, 'cloudflare');
        if (!connectionSummary(connection).media_ready || connection.cloudflare?.account_id !== location.account_id || connection.cloudflare?.bucket !== location.bucket) {
          throw new ConnectionError('Reconnect the organization’s original R2 storage in Publishing.', 409, 'media_storage_unavailable');
        }
      }
      return fakeClient(location.bucket) as never;
    }),
  };
});

// ── Fixture ───────────────────────────────────────────────────────────────

const SOURCE = 'source-org';
const TARGET = 'target-org';
const SITE = 'shop';
const MEDIA_ID = 'abcdefghij';
const SOURCE_ACCOUNT = 'a'.repeat(32);
const TARGET_ACCOUNT = 'b'.repeat(32);
const INSIDE = `private/media/${MEDIA_ID}/one.png`;
const VARIANT = `private/media/${MEDIA_ID}/one-800.webp`;
const OUTSIDE = 'imports/legacy/two.png';
const sourceActor = { kind: 'org_member' as const, id: 'owner', role: 'owner' as const, via: 'api' as const };
const targetActor = { kind: 'org_member' as const, id: 'towner', role: 'owner' as const, via: 'api' as const };

async function store() { return (await import('../../lib/datastore')).getStore(); }
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const text = (value: Uint8Array | undefined) => value ? new TextDecoder().decode(value) : undefined;

async function connect(orgId: string, account: string, name: string) {
  const { connectionPath, sealCredentials } = await import('../../lib/publishing/connections');
  await (await store()).setDoc(connectionPath(orgId, 'cloudflare'), {
    revision: `rev-${orgId}`, status: 'connected', media_ready: true,
    cloudflare: { account_id: account, bucket: name, public_bucket: `${name}-public` },
    encrypted_credentials: sealCredentials(orgId, 'cloudflare', { access_key_id: 'k', secret_access_key: 's' }),
  });
}

const mediaRecord = (key: string, name = 'src-a', account = SOURCE_ACCOUNT) => ({
  filename: key.split('/').pop(), content_type: 'image/png', created_at: '2026-01-01T00:00:00Z', r2_key: key,
  storage: { provider: 'organization_r2', account_id: account, bucket: name, key, generation: 'g1', state: 'ready', grant_expires_at: '' },
});

async function seed() {
  const s = await store();
  await s.setDoc(paths.org(SOURCE), { name: 'Source agency' });
  await s.setDoc(paths.org(TARGET), { name: 'Customer AB' });
  await s.setDoc(`${paths.members(SOURCE)}/owner`, { role: 'owner', email: 'owner@source.test' });
  await s.setDoc(`${paths.members(TARGET)}/towner`, { role: 'owner', email: 'owner@target.test' });
  await s.setDoc(paths.site(SOURCE, SITE), { name: 'Shop', created_at: '2026-01-01T00:00:00Z', media_id: MEDIA_ID });
  for (let i = 0; i < 3; i++) await s.setDoc(paths.page(SOURCE, SITE, `page-${i}`), { title: `Page ${i}`, slug: `p${i}` });
  await connect(SOURCE, SOURCE_ACCOUNT, 'src-a');
  await connect(TARGET, TARGET_ACCOUNT, 'tgt');
  await s.setDoc(`${paths.media(SOURCE, SITE)}/one`, mediaRecord(INSIDE));
  await s.setDoc(`${paths.media(SOURCE, SITE)}/two`, mediaRecord(OUTSIDE));
  bucket('src-a').set(INSIDE, { bytes: new TextEncoder().encode('one original bytes'), contentType: 'image/png' });
  bucket('src-a').set(VARIANT, { bytes: new TextEncoder().encode('one prepared variant'), contentType: 'image/webp' });
  bucket('src-a').set(OUTSIDE, { bytes: new TextEncoder().encode('two imported bytes'), contentType: 'image/png' });
}

async function inventory() {
  const { readSiteTransferInventory } = await import('../../lib/site-transfer/service');
  const site = (await (await store()).getDoc<Site>(paths.site(SOURCE, SITE)))!;
  return readSiteTransferInventory({ orgId: SOURCE, site: { ...site, id: SITE }, query: { target_organization_id: TARGET, submissions: 'follow' }, confirmPath: '/x' });
}

async function propose(): Promise<{ id: string; digest: string }> {
  const read = await inventory();
  expect(read.blockers).toEqual([]);
  const { createSiteTransfer } = await import('../../lib/site-transfer/service');
  const site = (await (await store()).getDoc<Site>(paths.site(SOURCE, SITE)))!;
  const created = await createSiteTransfer({ orgId: SOURCE, site: { ...site, id: SITE }, actor: sourceActor, body: { target_organization_id: TARGET, submissions: 'follow', confirm_digest: read.digest } });
  expect(created.status).toBe(201);
  const transfer = (created.body as any).transfer;
  return { id: transfer.id, digest: transfer.digest };
}

async function accept(budget?: number) {
  const created = await propose();
  const { acceptSiteTransfer } = await import('../../lib/site-transfer/service');
  const outcome = await acceptSiteTransfer({ transferId: created.id, orgId: TARGET, actor: targetActor, body: { confirm_digest: created.digest }, run: budget ? { budget } : undefined });
  return { id: created.id, outcome };
}

async function read(id: string) { return (await import('../../lib/site-transfer/core')).readTransfer(id); }

async function runUntil(id: string, stop: (transfer: any) => boolean) {
  const { continueSiteTransfer } = await import('../../lib/site-transfer/service');
  for (let i = 0; i < 500; i++) {
    const transfer = await read(id);
    if (stop(transfer)) return transfer;
    const outcome = await continueSiteTransfer({ transferId: id, orgId: TARGET, actor: targetActor, run: { budget: 1 } });
    if (outcome.status !== 202 && outcome.status !== 200) throw new Error(`stopped: ${JSON.stringify(outcome.body)}`);
  }
  throw new Error('never reached');
}

async function step(id: string) {
  const { continueSiteTransfer } = await import('../../lib/site-transfer/service');
  return continueSiteTransfer({ transferId: id, orgId: TARGET, actor: targetActor });
}

async function finish(id: string) {
  let outcome = await step(id);
  for (let i = 0; i < 100 && outcome.status === 202; i++) outcome = await step(id);
  return outcome;
}

async function sourceTree() { return (await store()).listTree!(paths.site(SOURCE, SITE)); }

async function mediaParts(id: string) {
  const parts = await (await store()).listDocs<any>(siteTransferPaths.backupParts(SOURCE, id));
  return parts.filter(part => part.kind === 'media');
}

/** Copy through the fake buckets, letting a test change what one copy sends. */
async function copier(change?: (key: string, bytes: Uint8Array, attempt: number) => { write: Uint8Array | null; sha: string } | null) {
  const { _setMediaCopyForTests } = await import('../../lib/site-transfer/media');
  const calls = new Map<string, number>();
  _setMediaCopyForTests({
    copier: async (source, target, key) => {
      const attempt = (calls.get(key) ?? 0) + 1;
      calls.set(key, attempt);
      const found = bucket(source.bucket).get(key);
      if (!found) throw new Error(`${key} is not in ${source.bucket}`);
      const changed = change?.(key, found.bytes, attempt) ?? null;
      const write = changed ? changed.write : found.bytes;
      if (write) bucket(target.bucket).set(key, { bytes: write, contentType: found.contentType });
      return { sha256: changed?.sha ?? sha(found.bytes), size: (write ?? found.bytes).byteLength };
    },
  });
  return calls;
}

beforeEach(async () => {
  makeTmpFixtures();
  await resetDatastore();
  buckets.clear();
  vi.stubEnv('INTEGRATIONS_SECRET_KEY', 'synthetic-encryption-key-for-tests-only-32chars');
  vi.stubEnv('R2_ACCOUNT_ID', '');
  vi.stubEnv('R2_BUCKET', '');
  vi.stubEnv('R2_PRIVATE_BUCKET', '');
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  (await import('../../lib/site-transfer/media'))._setMediaCopyForTests(null);
  const { setRuntimeStore } = await import('../../lib/datastore');
  setRuntimeStore(null);
});

describe('every file a record names', () => {
  it('is backed up, copied with its sha256 and verified against the backup, also outside the site\'s prefix', async () => {
    await seed();
    await copier();
    const { id, outcome } = await accept();
    let done = outcome;
    for (let i = 0; i < 100 && done.status === 202; i++) done = await step(id);
    expect(done.status).toBe(200);
    const s = await store();

    // The target's bucket has every file, byte for byte; the records point at it.
    expect(text(bucket('tgt').get(INSIDE)?.bytes)).toBe('one original bytes');
    expect(text(bucket('tgt').get(VARIANT)?.bytes)).toBe('one prepared variant');
    expect(text(bucket('tgt').get(OUTSIDE)?.bytes)).toBe('two imported bytes');
    for (const name of ['one', 'two']) {
      expect(await s.getDoc(`${paths.media(TARGET, SITE)}/${name}`)).toMatchObject({ storage: { provider: 'organization_r2', account_id: TARGET_ACCOUNT, bucket: 'tgt' } });
    }

    // One backup part per file, the one outside the prefix too, and every copy has the backup's sha256.
    const parts = await mediaParts(id);
    const { mediaPartId } = await import('../../lib/site-transfer/backup');
    expect(parts.map(part => part.id).sort()).toEqual([INSIDE, VARIANT, OUTSIDE].map(key => mediaPartId('src-a', key)).sort());
    const { readCopiedObject } = await import('../../lib/site-transfer/media');
    for (const part of parts) {
      const copied = await readCopiedObject(id, part.source.key);
      expect(copied).toMatchObject({ source_bucket: 'src-a', target_bucket: 'tgt', sha256: part.file.sha256 });
    }
    const transfer = await read(id);
    expect(transfer.media_sources).toMatchObject({ storages: [{ account_id: SOURCE_ACCOUNT, bucket: 'src-a' }], records: 2, keys_outside_prefix: 1 });
    expect(transfer.backup).toMatchObject({ status: 'verified', media_objects: 3, missing_in_source: [] });
    expect(transfer.verification).toMatchObject({ status: 'passed', attempt: 1, media: { records_checked: 2, missing: 0, size_mismatch: 0 } });
  });

  it('fails the verification for a file missing in the target, removes nothing, and copies it again', async () => {
    await seed();
    // The first copy of the file outside the prefix reports success but writes nothing.
    const calls = await copier((key, bytes, attempt) => key === OUTSIDE && attempt === 1 ? { write: null, sha: sha(bytes) } : null);
    const { id } = await accept(1);
    await runUntil(id, transfer => transfer.execution.step === 'verify');
    const before = await sourceTree();
    const failed = await step(id);
    expect(failed.status).toBe(409);
    expect((failed.body as any).code).toBe('site_transfer_verification_failed');
    const stored = await read(id);
    expect(stored.verification).toMatchObject({ status: 'failed', problems: expect.arrayContaining([expect.objectContaining({ kind: 'media_missing', message: expect.stringContaining(OUTSIDE) })]) });
    expect(stored.execution!.step).toBe('copy_documents');
    expect(await sourceTree()).toEqual(before);
    expect(bucket('src-a').has(OUTSIDE)).toBe(true);

    expect((await finish(id)).status).toBe(200);
    expect(calls.get(OUTSIDE)).toBe(2);
    expect(text(bucket('tgt').get(OUTSIDE)?.bytes)).toBe('two imported bytes');
    expect((await read(id)).verification).toMatchObject({ status: 'passed', attempt: 2 });
  });

  it('fails the verification for a copy whose bytes differ from the backup, and passes once copied again', async () => {
    await seed();
    const wrong = new TextEncoder().encode('bytes that changed on the way');
    const calls = await copier((key, _bytes, attempt) => key === INSIDE && attempt === 1 ? { write: wrong, sha: sha(wrong) } : null);
    const { id } = await accept(1);
    await runUntil(id, transfer => transfer.execution.step === 'verify');
    const failed = await step(id);
    expect(failed.status).toBe(409);
    const stored = await read(id);
    expect(stored.verification!.problems).toEqual(expect.arrayContaining([expect.objectContaining({ kind: expect.stringMatching(/^media_(content|size)$/), message: expect.stringContaining(INSIDE) })]));
    expect(bucket('src-a').has(INSIDE)).toBe(true);

    expect((await finish(id)).status).toBe(200);
    expect(calls.get(INSIDE)).toBe(2);
    expect(text(bucket('tgt').get(INSIDE)?.bytes)).toBe('one original bytes');
    expect((await read(id)).verification).toMatchObject({ status: 'passed', attempt: 2 });
  });

  it('fails the verification for a copy of the same size with other content (sha256 only)', async () => {
    await seed();
    const original = bucket('src-a').get(INSIDE)!.bytes;
    const same = new Uint8Array(original); same[0] = same[0] === 0x41 ? 0x42 : 0x41;
    await copier((key, _bytes, attempt) => key === INSIDE && attempt === 1 ? { write: same, sha: sha(same) } : null);
    const { id } = await accept(1);
    await runUntil(id, transfer => transfer.execution.step === 'verify');
    expect((await step(id)).status).toBe(409);
    expect((await read(id)).verification!.problems).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'media_content', message: expect.stringContaining(INSIDE) })]));
    expect((await finish(id)).status).toBe(200);
  });

  it('fails the verification while a target record still points at the source\'s bucket', async () => {
    await seed();
    await copier();
    const { id } = await accept(1);
    await runUntil(id, transfer => transfer.execution.step === 'verify');
    const s = await store();
    await s.setDoc(`${paths.media(TARGET, SITE)}/two`, mediaRecord(OUTSIDE));
    const failed = await step(id);
    expect(failed.status).toBe(409);
    expect((await read(id)).verification!.problems).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'media_record', path: 'media/two' })]));
    expect(bucket('src-a').has(OUTSIDE)).toBe(true);
    expect((await finish(id)).status).toBe(200);
    expect(await s.getDoc(`${paths.media(TARGET, SITE)}/two`)).toMatchObject({ storage: { bucket: 'tgt' } });
  });

  it('notes a file a record names that the source does not have, instead of failing', async () => {
    await seed();
    await copier();
    const gone = `private/media/${MEDIA_ID}/gone.png`;
    await (await store()).setDoc(`${paths.media(SOURCE, SITE)}/gone`, mediaRecord(gone));
    const { id, outcome } = await accept();
    let done = outcome;
    for (let i = 0; i < 100 && done.status === 202; i++) done = await step(id);
    expect(done.status).toBe(200);
    const transfer = await read(id);
    expect(transfer.backup!.missing_in_source).toEqual([`src-a/${gone}`]);
    expect(transfer.verification).toMatchObject({ status: 'passed', media: { note: expect.stringContaining(gone) } });
  });
});

describe('a bucket the source cannot read', () => {
  it('blocks the proposal', async () => {
    await seed();
    await (await store()).setDoc(`${paths.media(SOURCE, SITE)}/old`, mediaRecord('private/media/abcdefghij/old.png', 'src-old'));
    const read = await inventory();
    expect(read.blockers).toEqual([expect.objectContaining({ code: 'source_media_storage_unavailable', details: { buckets: ['src-old'] } })]);
  });

  it('stops the backup when a record in it appears after the proposal, before anything moves', async () => {
    await seed();
    const created = await propose();
    // Written before the freeze took hold (the accept checks the digest of the proposal, not the bucket).
    const { acceptSiteTransfer } = await import('../../lib/site-transfer/service');
    const s = await store();
    const accepted = await acceptSiteTransfer({ transferId: created.id, orgId: TARGET, actor: targetActor, body: { confirm_digest: created.digest }, run: { budget: 1 } });
    expect(accepted.status).toBe(202);
    expect((await read(created.id)).execution!.done).not.toContain('drain');
    await s.setDoc(`${paths.media(SOURCE, SITE)}/old`, mediaRecord('private/media/abcdefghij/old.png', 'src-old'));
    const { continueSiteTransfer } = await import('../../lib/site-transfer/service');
    let outcome = await continueSiteTransfer({ transferId: created.id, orgId: TARGET, actor: targetActor });
    for (let i = 0; i < 20 && outcome.status === 202; i++) outcome = await continueSiteTransfer({ transferId: created.id, orgId: TARGET, actor: targetActor });
    expect(outcome.status).toBe(409);
    expect((outcome.body as any).code).toBe('backup_media_storage_unavailable');
    const transfer = await read(created.id);
    expect(transfer.media_sources!.storages.map(storage => storage.bucket).sort()).toEqual(['src-a', 'src-old']);
    expect(transfer.execution!.step).toBe('backup');
    expect(await s.getDoc(paths.site(TARGET, SITE))).toBeNull();
    expect(bucket('tgt').size).toBe(0);
  });
});

describe('a bounded copy', () => {
  it('copies within a byte budget per call and never twice when a slice runs again', async () => {
    await seed();
    const calls = await copier();
    // As after copy_documents: the target holds the records, still naming the source's bucket.
    const s = await store();
    for (const record of await s.listDocs<Record<string, unknown>>(paths.media(SOURCE, SITE))) await s.setDoc(`${paths.media(TARGET, SITE)}/${record.id}`, record);
    const { copySiteMedia, countCopiedObjects } = await import('../../lib/site-transfer/media');
    const sources = [{ account_id: SOURCE_ACCOUNT, bucket: 'src-a' }];
    const input = { transferId: 't-bounded', fromOrg: SOURCE, toOrg: TARGET, toSite: SITE, mediaId: MEDIA_ID, sources, budget: 100, byteBudget: 1 };
    let cursor: string | null = null;
    let slices = 0;
    for (let i = 0; i < 20; i++) {
      // Each slice is lost once (its progress never saved) and runs again from the same cursor.
      await copySiteMedia({ ...input, state: { cursor } as never });
      const kept = await copySiteMedia({ ...input, state: { cursor } as never });
      slices++;
      cursor = kept.cursor;
      if (kept.done) break;
    }
    expect(cursor).toBeNull();
    // A one-byte budget copies one file per call: three files need several calls.
    expect(slices).toBeGreaterThanOrEqual(3);
    expect([...calls.values()]).toEqual([1, 1, 1]);
    expect([...bucket('tgt').keys()].sort()).toEqual([INSIDE, OUTSIDE, VARIANT].sort());
    expect(await countCopiedObjects('t-bounded')).toBe(3);
  });

  it('adds no backup part when a backup slice runs again', async () => {
    await seed();
    await copier();
    const { id } = await accept(1);
    const atVerify = await runUntil(id, transfer => transfer.execution.step === 'backup' && String(transfer.execution.cursor ?? '').startsWith('verify:'));
    const parts = (await mediaParts(id)).map(part => part.id).sort();
    expect(parts).toHaveLength(3);
    // Run the media phase of the backup once more from the start, as after a lost lease.
    const { backupSlice } = await import('../../lib/site-transfer/backup');
    const site = (await (await store()).getDoc<Site>(paths.site(SOURCE, SITE)))!;
    let cursor: string | null = 'media:0:';
    for (let i = 0; i < 50 && cursor && !cursor.startsWith('verify:'); i++) {
      const slice = await backupSlice({ transferId: id, orgId: SOURCE, site: { ...site, id: SITE }, backup: structuredClone(atVerify.backup!), storages: atVerify.media_sources!.storages, cursor, budget: 100, now: Date.now() });
      cursor = slice.cursor;
    }
    expect((await mediaParts(id)).map(part => part.id).sort()).toEqual(parts);
    expect((await finish(id)).status).toBe(200);
    expect((await read(id)).backup).toMatchObject({ status: 'verified', media_objects: 3 });
  });
});

describe('media work that started before the freeze', () => {
  it('holds the drain until it has finished, and nothing is backed up meanwhile', async () => {
    await seed();
    await copier();
    const { mediaMigrationPaths } = await import('../../lib/publishing/media-migration');
    const s = await store();
    const lease = (until: number) => ({ org_id: SOURCE, state: 'running', lease_id: 'lease', lease_until: until, copied_files: 0, copied_bytes: 0, pending_files: 0 });
    await s.setDoc(mediaMigrationPaths.site(SOURCE, SITE), lease(Date.now() + 10 * 60_000));
    const { id, outcome } = await accept();
    expect(outcome.status).toBe(409);
    expect((outcome.body as any).code).toBe('media_migration_running');
    expect((outcome.body as any).details.retryable).toBe(true);
    const waiting = await read(id);
    expect(waiting.execution!.step).toBe('drain');
    expect(waiting.backup ?? null).toBeNull();
    expect(await s.listDocs(siteTransferPaths.backupParts(SOURCE, id))).toEqual([]);

    await s.setDoc(mediaMigrationPaths.site(SOURCE, SITE), lease(0));
    expect((await finish(id)).status).toBe(200);
  });
});
