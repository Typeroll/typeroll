// The latest render cache of each site and version is kept until the next one
// replaces it (lib/builds/render-cache.ts). Storage is an in-memory bucket.
import { beforeEach, expect, it, vi } from 'vitest';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { getStore } from '../../lib/datastore';
import { renderCachePath, type RenderCachePointer } from '../../lib/builds/state';
import { forgetRenderCaches, removeKeptRenderCaches, renderCacheObject, saveCachePointer, saveRenderCache } from '../../lib/builds/render-cache';

const bucket = vi.hoisted(() => ({ account: 'a'.repeat(32), objects: new Map<string, string>(), copyFails: false, removeFails: false, opened: 0 }));
vi.mock('../../lib/builds/storage', () => ({ buildStorage: async (_org: string, work: any) => {
  bucket.opened++;
  return work({ account: bucket.account,
    copy: async (from: string, to: string) => { if (bucket.copyFails || !bucket.objects.has(from)) throw new Error('copy refused'); bucket.objects.set(to, bucket.objects.get(from)!); },
    remove: async (keys: string[]) => {
      if (bucket.removeFails) return { deleted: [], failed: keys.map(key => ({ key, code: 'InternalError', reason: 'down' })) };
      for (const key of keys) bucket.objects.delete(key);
      return { deleted: keys, failed: [] };
    } });
} }));

const ORG = 'org', path = renderCachePath({ org_id: ORG, site_id: 'site', version_id: 'main' });
const lease = '11111111-1111-4111-8111-111111111111';
function build(digit: string, created_at: number, extra: Partial<RenderCachePointer> = {}): RenderCachePointer {
  const pointer = { key: digit.repeat(64), lease, sha256: digit.repeat(64), account: 'a'.repeat(32), created_at, site_id: 'site', ...extra };
  bucket.objects.set(renderCacheObject(path, pointer), `cache ${digit}`);
  return pointer;
}
const kept = () => [...bucket.objects.keys()].filter(key => key.startsWith(`builds/${ORG}/render-caches/`));
const stored = (at = path) => getStore().getDoc<RenderCachePointer>(at);

beforeEach(async () => {
  makeTmpFixtures(); await resetDatastore(); vi.spyOn(console, 'warn').mockImplementation(() => {});
  bucket.objects.clear(); bucket.account = 'a'.repeat(32); bucket.copyFails = bucket.removeFails = false; bucket.opened = 0;
});

it('keeps the latest file outside the prefixes that expire, and only that one', async () => {
  for (const [index, digit] of ['1', '2', '3'].entries()) {
    await saveRenderCache(path, build(digit, index + 1));
    const pointer = (await stored())!;
    expect(pointer).toMatchObject({ sha256: digit.repeat(64), kept: true });
    expect(kept()).toEqual([renderCacheObject(path, pointer)]);
    expect(bucket.objects.get(kept()[0]!)).toBe(`cache ${digit}`);
  }
});

it('keeps the file when a build saves the same content again', async () => {
  await saveRenderCache(path, build('1', 1));
  await saveRenderCache(path, build('1', 2));
  expect(await stored()).toMatchObject({ created_at: 2, kept: true });
  expect(kept()).toHaveLength(1);
});

it('lets a late older build neither replace the newer file nor leave its own', async () => {
  await saveRenderCache(path, build('2', 2));
  await saveRenderCache(path, build('1', 1));
  const pointer = (await stored())!;
  expect(pointer.sha256).toBe('2'.repeat(64));
  expect(kept()).toEqual([renderCacheObject(path, pointer)]);
});

it('falls back to the build\'s own file, for seven days, when the copy fails', async () => {
  await saveRenderCache(path, build('1', 1));
  bucket.copyFails = true;
  await saveRenderCache(path, build('2', 2));
  const pointer = (await stored())!;
  expect(pointer).toMatchObject({ sha256: '2'.repeat(64), kept: false });
  expect(renderCacheObject(path, pointer)).toBe(`builds/${ORG}/tasks/${'2'.repeat(64)}/${lease}/render-cache.json`);
  expect(kept()).toEqual([]);
});

it('makes no lasting copy in storage that belongs to another account', async () => {
  const pointer = build('1', 1);
  bucket.account = 'b'.repeat(32);
  await saveRenderCache(path, pointer);
  expect(await stored()).toMatchObject({ kept: false });
  expect(kept()).toEqual([]);
});

it('does not hand an agent\'s mark on to the engine\'s next pointer', async () => {
  await saveCachePointer(path, build('1', 1, { writer: { type: 'agent', agent_id: 'agent' }, writer_agent_id: 'agent' }));
  await saveCachePointer(path, build('2', 2));
  const pointer = (await stored())!;
  expect(pointer.writer ?? null).toBeNull();
  expect(pointer.writer_agent_id ?? null).toBeNull();
});

it('forgets one branch, or the whole site, and nothing else', async () => {
  const at = (site_id: string, version_id: string) => renderCachePath({ org_id: ORG, site_id, version_id });
  const save = async (site: string, version: string, digit: string) => {
    const pointer = { ...build(digit, 1), site_id: site };
    await saveRenderCache(at(site, version), pointer);
  };
  await save('site', 'main', '1'); await save('site', 'spring', '2'); await save('site', 'autumn', '3'); await save('other', 'main', '4');
  expect(kept()).toHaveLength(4);
  await forgetRenderCaches(ORG, 'site', 'spring');
  expect(await stored(at('site', 'spring'))).toBeNull();
  expect(kept()).toHaveLength(3);
  await forgetRenderCaches(ORG, 'site');
  for (const version of ['main', 'autumn']) expect(await stored(at('site', version))).toBeNull();
  expect(kept()).toEqual([renderCacheObject(at('other', 'main'), (await stored(at('other', 'main')))!)]);
});

it('forgets main of a site whose pointer does not name it, without opening storage', async () => {
  const { site_id: _site, ...older } = build('1', 1);
  await getStore().setDoc(path, older);
  await forgetRenderCaches(ORG, 'site');
  expect(await stored()).toBeNull();
  expect(bucket.opened).toBe(0);
});

it('keeps the pointer of a file storage would not delete, and never throws', async () => {
  await saveRenderCache(path, build('1', 1));
  bucket.removeFails = true;
  await forgetRenderCaches(ORG, 'site');
  expect(await stored()).toMatchObject({ kept: true });
  bucket.removeFails = false;
  expect([...await removeKeptRenderCaches(ORG, [{ path, pointer: (await stored())! }])]).toEqual([path]);
  expect(kept()).toEqual([]);
});
