// The old inline delete kept the bytes in the two cases that matter most:
// objects in an organization's own R2 (the normal case once a customer
// connects storage) and variants (up to a dozen per image). Both silently.
// These pin the enumeration and the ordering that replaced it.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Media } from '@typeroll/shared';
import { mediaObjects, variantKey } from '../../lib/media-deletion';

/** The keys a storage request names: a DeleteObjects batch or one DeleteObject. */
type DeleteCommand = { input: { Bucket: string; Key?: string; Delete?: { Objects: Array<{ Key: string }> } } };
const commandKeys = (command: DeleteCommand) => command.input.Delete ? command.input.Delete.Objects.map(object => object.Key) : [command.input.Key!];

const organizationStorage = {
  provider: 'organization_r2' as const,
  account_id: 'a'.repeat(32),
  bucket: 'moveria-media',
  key: 'media/ab12cd34ef/hero.jpg',
  generation: '3',
  state: 'ready' as const,
  grant_expires_at: '',
};

function media(over: Partial<Media> = {}): Media {
  return { id: 'm1', filename: 'hero.jpg', cdn_url: 'https://cdn.typeroll.com/media/ab12cd34ef/hero.jpg', created_at: '', ...over };
}

describe('variantKey', () => {
  it('takes the path, which is the key the object was written under', () => {
    expect(variantKey('https://cdn.typeroll.com/media/ab12cd34ef/hero-800-abc.webp'))
      .toBe('media/ab12cd34ef/hero-800-abc.webp');
  });

  it('survives a custom media host', () => {
    expect(variantKey('https://media.moveria.se/media/ab12cd34ef/hero-800-abc.avif'))
      .toBe('media/ab12cd34ef/hero-800-abc.avif');
  });

  it('returns nothing for a malformed or absent url rather than inventing a key', () => {
    expect(variantKey(undefined)).toBeUndefined();
    expect(variantKey('not a url')).toBeUndefined();
    expect(variantKey('https://cdn.typeroll.com/')).toBeUndefined();
  });
});

describe('mediaObjects', () => {
  it('includes an object in organization storage — the case the old route skipped entirely', () => {
    const objects = mediaObjects(media({ storage: organizationStorage }));
    expect(objects).toHaveLength(1);
    expect(objects[0]).toMatchObject({ key: 'media/ab12cd34ef/hero.jpg', source: 'storage' });
    expect(objects[0]!.location?.bucket).toBe('moveria-media');
  });

  it('includes every variant, which the old route never touched', () => {
    const objects = mediaObjects(media({
      storage: organizationStorage,
      variants: [
        { width: 800, format: 'webp', cdn_url: 'https://cdn.typeroll.com/media/ab12cd34ef/hero-800.webp', size_bytes: 1 },
        { width: 800, format: 'avif', cdn_url: 'https://cdn.typeroll.com/media/ab12cd34ef/hero-800.avif', size_bytes: 1 },
        { width: 1600, format: 'webp', cdn_url: 'https://cdn.typeroll.com/media/ab12cd34ef/hero-1600.webp', size_bytes: 1 },
      ],
    }));
    expect(objects.filter((o) => o.source === 'variant')).toHaveLength(3);
    // Variants live beside their base object, so they go to the same bucket.
    expect(objects.every((o) => o.location?.bucket === 'moveria-media')).toBe(true);
  });

  it('routes a pre-storage object to the managed bucket via a null location', () => {
    const objects = mediaObjects(media({ r2_key: 'orgs/acme/sites/old/images/logo.png' }));
    expect(objects).toEqual([
      { key: 'orgs/acme/sites/old/images/logo.png', location: null, source: 'r2_key' },
    ]);
  });

  it('includes the pre-migration copy, which lives in a different bucket', () => {
    const objects = mediaObjects(media({
      storage: organizationStorage,
      migration_source: { provider: 'legacy_r2', account_id: 'b'.repeat(32), bucket: 'typeroll-managed', key: 'sites/old/hero.jpg' },
    }));
    const source = objects.find((o) => o.source === 'migration_source');
    expect(source?.key).toBe('sites/old/hero.jpg');
    expect(source?.location?.bucket).toBe('typeroll-managed');
  });

  it('keeps a legacy platform source as legacy storage, not the organization\'s R2', () => {
    const objects = mediaObjects(media({
      storage: organizationStorage,
      migration_source: { provider: 'legacy_r2', account_id: 'b'.repeat(32), bucket: 'typeroll', key: 'media/uurvj2dspb/logo.svg' },
    }));
    expect(objects.find((o) => o.source === 'migration_source')?.location).toEqual({ provider: 'legacy_r2', account_id: 'b'.repeat(32), bucket: 'typeroll' });
  });

  it('keeps a draft source in draft storage', () => {
    const objects = mediaObjects(media({
      storage: organizationStorage,
      migration_source: { provider: 'draft_r2', account_id: 'b'.repeat(32), bucket: 'typeroll-private', key: 'private/ab12cd34ef/uploads/u1/hero.jpg' },
    }));
    expect(objects.find((o) => o.source === 'migration_source')?.location).toMatchObject({ provider: 'draft_r2', bucket: 'typeroll-private' });
  });

  it('does not delete the same key twice when r2_key mirrors storage.key', () => {
    const objects = mediaObjects(media({ storage: organizationStorage, r2_key: organizationStorage.key }));
    expect(objects).toHaveLength(1);
  });

  it('returns nothing for a record that points at no object', () => {
    expect(mediaObjects(media())).toEqual([]);
  });
});

describe('purgeSiteMedia ordering', () => {
  beforeEach(() => vi.resetModules());

  it('keeps the record when its objects survive, so the bytes stay findable', async () => {
    vi.doMock('../../lib/publishing/media-storage', () => ({
      storageClient: async () => ({ send: async () => { throw new Error('R2 unavailable'); } }),
    }));
    const { makeTmpFixtures, resetDatastore } = await import('../helpers/tmp-fixtures');
    makeTmpFixtures();
    await resetDatastore();
    const { paths } = await import('@typeroll/shared');
    const { getStore } = await import('../../lib/datastore');
    await getStore().setDoc(`${paths.media('acme', 's1')}/m1`, media({ storage: organizationStorage }));

    const { purgeSiteMedia } = await import('../../lib/media-deletion');
    const result = await purgeSiteMedia('acme', 's1');

    expect(result.records_removed).toBe(0);
    expect(result.records_retained).toBe(1);
    expect(result.failed[0]).toMatchObject({ media_id: 'm1', source: 'storage' });
    expect(await getStore().getDoc(`${paths.media('acme', 's1')}/m1`)).not.toBeNull();
  });

  it('removes the record once every object is gone', async () => {
    const sent: string[][] = [];
    vi.doMock('../../lib/publishing/media-storage', () => ({
      storageClient: async () => ({ send: async (command: DeleteCommand) => { sent.push(commandKeys(command)); return {}; } }),
    }));
    const { makeTmpFixtures, resetDatastore } = await import('../helpers/tmp-fixtures');
    makeTmpFixtures();
    await resetDatastore();
    const { paths } = await import('@typeroll/shared');
    const { getStore } = await import('../../lib/datastore');
    await getStore().setDoc(`${paths.media('acme', 's1')}/m1`, media({
      storage: organizationStorage,
      variants: [{ width: 800, format: 'webp', cdn_url: 'https://cdn.typeroll.com/media/ab12cd34ef/hero-800.webp', size_bytes: 1 }],
    }));

    const { purgeSiteMedia } = await import('../../lib/media-deletion');
    const result = await purgeSiteMedia('acme', 's1');

    expect(result.objects_deleted).toBe(2);
    expect(result.records_removed).toBe(1);
    // One DeleteObjects request for both objects: they live in the same bucket.
    expect(sent).toEqual([['media/ab12cd34ef/hero.jpg', 'media/ab12cd34ef/hero-800.webp']]);
    expect(await getStore().getDoc(`${paths.media('acme', 's1')}/m1`)).toBeNull();
  });
});

describe('legacy platform migration sources', () => {
  const platformAccount = 'b'.repeat(32);
  const legacyKey = 'media/uurvj2dspb/1789104811379-typeroll-logo.svg';
  const env = ['R2_ACCOUNT_ID', 'R2_BUCKET', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY'] as const;
  const saved = Object.fromEntries(env.map(name => [name, process.env[name]]));

  beforeEach(() => {
    vi.resetModules();
    process.env.R2_ACCOUNT_ID = platformAccount;
    process.env.R2_BUCKET = 'typeroll';
    process.env.R2_ACCESS_KEY_ID = 'platform-key';
    process.env.R2_SECRET_ACCESS_KEY = 'platform-secret';
  });
  afterEach(() => {
    for (const name of env) { if (saved[name] === undefined) delete process.env[name]; else process.env[name] = saved[name]; }
  });

  /** Organization storage answers through storageClient; the platform bucket through a managed S3 client. */
  async function setup(migrationSource: NonNullable<Media['migration_source']>) {
    const organization: Array<{ provider: string; bucket: string; key: string }> = [];
    const managed: Array<{ endpoint: string; bucket: string; key: string }> = [];
    vi.doMock('../../lib/publishing/media-storage', () => ({
      storageClient: async (_orgId: string, location: { provider: string; bucket: string }) => {
        if (location.provider === 'organization_r2' && location.bucket !== organizationStorage.bucket) {
          throw new Error('Reconnect the organization’s original R2 storage in Publishing. New uploads cannot fall back to another account.');
        }
        return { send: async (command: DeleteCommand) => { for (const key of commandKeys(command)) organization.push({ provider: location.provider, bucket: command.input.Bucket, key }); return {}; } };
      },
    }));
    vi.doMock('../../lib/net/s3', async (importOriginal) => ({
      ...(await importOriginal<typeof import('../../lib/net/s3')>()),
      S3Client: class {
        constructor(readonly config: { endpoint: string }) {}
        async send(command: DeleteCommand) { for (const key of commandKeys(command)) managed.push({ endpoint: this.config.endpoint, bucket: command.input.Bucket, key }); return {}; }
      },
    }));
    const { makeTmpFixtures, resetDatastore } = await import('../helpers/tmp-fixtures');
    makeTmpFixtures();
    await resetDatastore();
    const { paths } = await import('@typeroll/shared');
    const { getStore } = await import('../../lib/datastore');
    const path = `${paths.media('acme', 's1')}/m1`;
    const record = media({ storage: organizationStorage, migration_source: migrationSource });
    await getStore().setDoc(path, record);
    const deletion = await import('../../lib/media-deletion');
    return { organization, managed, record, deletion, exists: async () => (await getStore().getDoc(path)) !== null };
  }

  it('removes the legacy copy from the managed bucket it names, so the record can go', async () => {
    const { organization, managed, deletion, exists } = await setup({ provider: 'legacy_r2', account_id: platformAccount, bucket: 'typeroll', key: legacyKey });
    const result = await deletion.purgeSiteMedia('acme', 's1');

    expect(result.failed).toEqual([]);
    expect(result.records_removed).toBe(1);
    expect(managed).toEqual([{ endpoint: `https://${platformAccount}.r2.cloudflarestorage.com`, bucket: 'typeroll', key: legacyKey }]);
    expect(organization).toEqual([{ provider: 'organization_r2', bucket: 'moveria-media', key: organizationStorage.key }]);
    expect(await exists()).toBe(false);
  });

  it('removes a legacy copy recorded under the platform\'s earlier account from the bucket where the platform keeps it now', async () => {
    // The platform moved Cloudflare accounts; its legacy bucket moved with it.
    const { managed, deletion, exists } = await setup({ provider: 'legacy_r2', account_id: 'c'.repeat(32), bucket: 'typeroll', key: legacyKey });
    const result = await deletion.purgeSiteMedia('acme', 's1');

    expect(result.failed).toEqual([]);
    expect(result.records_removed).toBe(1);
    // The current managed account, never the recorded one.
    expect(managed).toEqual([{ endpoint: `https://${platformAccount}.r2.cloudflarestorage.com`, bucket: 'typeroll', key: legacyKey }]);
    expect(await exists()).toBe(false);
  });

  it('refuses a legacy copy in another bucket and keeps the record', async () => {
    const { managed, deletion, exists } = await setup({ provider: 'legacy_r2', account_id: platformAccount, bucket: 'typeroll-old', key: legacyKey });
    const result = await deletion.purgeSiteMedia('acme', 's1');

    expect(result.records_retained).toBe(1);
    expect(result.failed).toEqual([expect.objectContaining({ media_id: 'm1', source: 'migration_source', key: legacyKey, reason: expect.stringMatching(/not this installation's managed platform storage/) })]);
    expect(result.failed[0]!.reason).toMatch(/legacy platform storage/);
    expect(result.failed[0]!.reason).not.toMatch(/Reconnect/);
    expect(managed).toEqual([]);
    expect(await exists()).toBe(true);
  });

  it('refuses a legacy copy when managed storage is not configured (self-hosting without it)', async () => {
    delete process.env.R2_SECRET_ACCESS_KEY;
    const { managed, deletion, exists } = await setup({ provider: 'legacy_r2', account_id: platformAccount, bucket: 'typeroll', key: legacyKey });
    const result = await deletion.purgeSiteMedia('acme', 's1');

    expect(result.failed).toEqual([expect.objectContaining({ source: 'migration_source', reason: expect.stringMatching(/legacy platform storage .* not configured/) })]);
    expect(managed).toEqual([]);
    expect(await exists()).toBe(true);
  });

  it('leaves a draft source to draft storage, as before', async () => {
    const { organization, managed, deletion } = await setup({ provider: 'draft_r2', account_id: platformAccount, bucket: 'typeroll-private', key: 'private/ab12cd34ef/uploads/u1/hero.jpg' });
    const result = await deletion.purgeSiteMedia('acme', 's1');

    expect(result.records_removed).toBe(1);
    expect(organization).toContainEqual({ provider: 'draft_r2', bucket: 'typeroll-private', key: 'private/ab12cd34ef/uploads/u1/hero.jpg' });
    expect(managed).toEqual([]);
  });

  it('keeps a legacy key another record still points at', async () => {
    const { managed, record, deletion } = await setup({ provider: 'legacy_r2', account_id: platformAccount, bucket: 'typeroll', key: legacyKey });
    const { existingClaims } = await import('../../lib/media/public-copies');
    const other = media({ id: 'm2', migration_source: { provider: 'legacy_r2', account_id: platformAccount, bucket: 'typeroll', key: legacyKey } });
    const claims = existingClaims([record, other], { prefix: 'ab12cd34ef', hosts: new Map(), website_hosts: new Set() }, new Set(['m1']));
    const result = await deletion.deleteMediaObjects('acme', record, { claims });

    expect(result.kept).toEqual([{ key: legacyKey, source: 'migration_source', referenced_by: 'm2' }]);
    expect(result.failed).toEqual([]);
    expect(managed).toEqual([]);
  });
});
