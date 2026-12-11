// purge_site_media handled 20 records per call and still timed out: every
// object went in its own DeleteObject request and every 30 URLs in their own
// cache purge. Deletes are now batched per bucket and the cache is purged per
// media host by the site's prefix, so what a record costs is its listings.
// This counts the storage and cache requests of one full call, which is what
// SITE_MEDIA_PURGE_BATCH is sized against (a Worker allows 1000 subrequests).

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { paths, type Media } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';

const ORG = 'orgone';
const SITE = 'site-one';
const PREFIX = 'media/abcdefghij';
const ORG_HOST = 'media.orgone.test';
const SITE_HOST = 'media.site-one.test';
const sha = (index: number) => index.toString(16).padStart(16, '0') + 'c'.repeat(48);

function record(index: number): Media {
  const name = `photo-${index}.jpg`;
  const base = `${PREFIX}/${sha(index).slice(0, 16)}-${name}`;
  return {
    id: `m${String(index).padStart(3, '0')}`, filename: name, sha256: sha(index), mime_type: 'image/jpeg', created_at: '2026-01-01T00:00:00.000Z',
    cdn_url: `https://portal.example.test/api/sites/${SITE}/media/m${index}/content`,
    storage: { provider: 'organization_r2', account_id: 'a'.repeat(32), bucket: 'org-private', key: `private/${PREFIX}/originals/${sha(index)}/${name}`, generation: '1', state: 'ready', grant_expires_at: '' },
    published_url: `https://${ORG_HOST}/${base}`,
    source_aliases: [`https://${ORG_HOST}/${base}`, `https://${SITE_HOST}/${sha(index).slice(0, 16)}-${name}`],
  } as Media;
}

const counts = { list: 0, removeMany: 0, removedKeys: 0, privateRequests: 0, privateKeys: 0, filePurges: 0, prefixPurges: 0 };

beforeEach(async () => {
  vi.resetModules();
  for (const key of Object.keys(counts) as Array<keyof typeof counts>) counts[key] = 0;
  makeTmpFixtures();
  await resetDatastore();
});

describe('one purge_site_media call', () => {
  it('handles SITE_MEDIA_PURGE_BATCH records with batched deletes and one prefix purge per media host', async () => {
    vi.doMock('../../lib/publishing/media-storage', () => ({
      storageClient: async () => ({ send: async (command: { kind: string; input: { Delete?: { Objects: unknown[] } } }) => {
        counts.privateRequests++;
        expect(command.kind).toBe('delete_objects');
        counts.privateKeys += command.input.Delete!.Objects.length;
        return { Errors: [] };
      } }),
    }));

    const { getStore } = await import('../../lib/datastore');
    const store = getStore();
    await store.setDoc(paths.site(ORG, SITE), { name: 'Site one', media_id: 'abcdefghij', lifecycle: { status: 'archived', archived_at: '2026-11-01T00:00:00Z', archived_by: 'owner' } });
    const { organizationDomainConfigPath, siteDomainConfigPath } = await import('../../lib/publishing/domain-config');
    await store.setDoc(organizationDomainConfigPath(ORG), { revision: 'r', default_domain: null, sites_domain: 'sites.orgone.test', media_host: ORG_HOST, dns_mode: 'automatic', verified_at: null });
    await store.setDoc(siteDomainConfigPath(ORG, SITE), { revision: 'r', dns_mode: 'automatic', state: 'live', media_aliases: [],
      desired: { website_host: 'site-one.test', media_host: SITE_HOST, media_path_prefix: '' }, active: { website_host: 'site-one.test', media_host: SITE_HOST, media_path_prefix: '' } });
    const { SITE_MEDIA_PURGE_BATCH, purgeSiteMedia } = await import('../../lib/media-deletion');
    const records = Array.from({ length: SITE_MEDIA_PURGE_BATCH + 5 }, (_, index) => record(index));
    for (const item of records) await store.setDoc(`${paths.media(ORG, SITE)}/${item.id}`, item);
    // Each record's published copies: the file and a dozen variants and receipts on the organization host key.
    const objects = new Set(records.flatMap(item => {
      const base = `${PREFIX}/${item.sha256!.slice(0, 16)}-${item.filename}`;
      return [base, ...['w320', 'w640', 'w960', 'w1280', 'original'].flatMap(slot => ['webp', 'avif'].map(format => `${base}.v2.${slot}.${item.sha256!.slice(0, 16)}.${format}`)),
        `${base}.v2.w320.${item.sha256!.slice(0, 16)}.webp.receipt.json`];
    }));

    const { publicCopyRuntime } = await import('../../lib/media/public-copies');
    publicCopyRuntime.storage = async () => ({
      public_bucket: 'org-public', original_bucket: 'org-private',
      list: async (bucket, prefix) => { counts.list++; return bucket === 'org-public' ? [...objects].filter(key => key.startsWith(prefix)) : []; },
      removeMany: async (_bucket, keys) => { counts.removeMany++; counts.removedKeys += keys.length; for (const key of keys) objects.delete(key); return { deleted: keys, failed: [] }; },
    });
    publicCopyRuntime.purger = async () => ({
      purge: async () => { counts.filePurges++; },
      purgePrefixes: async () => { counts.prefixPurges++; },
    });
    const result = await purgeSiteMedia(ORG, SITE, { limit: SITE_MEDIA_PURGE_BATCH });

    expect(SITE_MEDIA_PURGE_BATCH).toBe(50);
    expect(result).toMatchObject({ records: 50, records_removed: 50, remaining: 5, failed: [] });
    // Every private original of the batch in one DeleteObjects request.
    expect(counts).toMatchObject({ privateRequests: 1, privateKeys: 50 });
    // Every published copy of the batch in one batch call per bucket.
    expect(counts.removeMany).toBe(1);
    expect(counts.removedKeys).toBe(50 * 12);
    // One prefix purge per media host instead of a purge per 30 URLs.
    expect(counts).toMatchObject({ filePurges: 0, prefixPurges: 2 });
    // Listings: per record its published names on each host key, its website-host copies and three prepared prefixes.
    expect(counts.list).toBeLessThanOrEqual(50 * 7);
    const storageAndCache = counts.list + counts.removeMany + counts.privateRequests + counts.filePurges + counts.prefixPurges;
    console.info(`purge_site_media: ${storageAndCache} storage and cache requests for ${result.records} records (${counts.list} listings)`);
    // Well under a Worker's 1000 subrequests, with room for the datastore (one delete per record) and the cache zone lookups.
    expect(storageAndCache + result.records).toBeLessThan(500);
  });
});

describe('batched record objects', () => {
  it('keeps a content-addressed original another record claims out of the batch, and deletes the rest in one request', async () => {
    const sent: string[][] = [];
    vi.doMock('../../lib/publishing/media-storage', () => ({
      storageClient: async () => ({ send: async (command: { input: { Delete: { Objects: Array<{ Key: string }> } } }) => { sent.push(command.input.Delete.Objects.map(object => object.Key)); return { Errors: [] }; } }),
    }));
    const { deleteRecordsObjects } = await import('../../lib/media-deletion');
    const shared = record(1);
    const twin = { ...record(2), storage: { ...shared.storage! } } as Media;
    const own = record(3);
    const claims = { private_keys: new Map([[shared.storage!.key, 'keeper']]) };
    const results = await deleteRecordsObjects(ORG, [twin, own], { claims });
    expect(results.get(twin.id)).toEqual({ deleted: 0, failed: [], kept: [{ key: shared.storage!.key, source: 'storage', referenced_by: 'keeper' }] });
    expect(results.get(own.id)).toEqual({ deleted: 1, failed: [], kept: [] });
    expect(sent).toEqual([[own.storage!.key]]);
  });

  it('fails every key of a location that cannot be reached, with the reason, and keeps the others going', async () => {
    vi.doMock('../../lib/publishing/media-storage', () => ({
      storageClient: async (_org: string, location: { provider: string }) => {
        if (location.provider === 'draft_r2') throw new Error('Private draft storage is unavailable.');
        return { send: async () => ({ Errors: [] }) };
      },
    }));
    const { deleteRecordsObjects } = await import('../../lib/media-deletion');
    const draft = { ...record(4), storage: { ...record(4).storage!, provider: 'draft_r2' } } as Media;
    const results = await deleteRecordsObjects(ORG, [draft, record(5)]);
    expect(results.get(draft.id)!.failed).toEqual([{ key: draft.storage!.key, source: 'storage', reason: 'Private draft storage is unavailable.' }]);
    expect(results.get(record(5).id)).toMatchObject({ deleted: 1, failed: [] });
  });
});
