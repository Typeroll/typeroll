import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { buildMediaLookup, paths, transformBodyForSeo, type Media, type Partial as PartialDoc } from '@typeroll/shared';

vi.mock('@typeroll/shared', async original => {
  const actual = await original<typeof import('@typeroll/shared')>();
  return { ...actual, buildMediaLookup: vi.fn(actual.buildMediaLookup) };
});

let root: string;
const media = (id: string, width = 640): Media => ({ id, filename: `${id}.jpg`, mime_type: 'image/jpeg', created_at: '',
  cdn_url: `https://media.example/${id}.jpg`, width, height: 480, variants: [] });
function writeMedia(value: Media) {
  const collection = path.join(root, paths.media('org', 'site'));
  mkdirSync(collection, { recursive: true });
  writeFileSync(path.join(collection, `${value.id}.json`), JSON.stringify(value));
}
async function load(production: boolean) {
  vi.stubEnv('PROD', production);
  const content = await import('../../../../site-template/src/lib/content');
  const { getStore } = await import('../../../../site-template/src/lib/datastore');
  return { content, read: vi.spyOn(getStore(), 'listDocs') };
}
beforeEach(() => {
  vi.resetModules(); vi.clearAllMocks();
  root = mkdtempSync(path.join(tmpdir(), 'typeroll-media-build-cache-'));
  vi.stubEnv('TYPEROLL_FIXTURES_DIR', root); vi.stubEnv('TYPEROLL_ORG_ID', 'org'); vi.stubEnv('TYPEROLL_SITE_ID', 'site');
  writeMedia(media('one')); writeMedia(media('two'));
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); rmSync(root, { recursive: true, force: true }); });

it('loads the immutable library and constructs its pure lookup once for concurrent static routes', async () => {
  // Development preserves the former uncached read/index path for comparison.
  const uncached = await load(false);
  await Promise.all(Array.from({ length: 10 }, () => uncached.content.getMediaLookup()));
  expect(uncached.read).toHaveBeenCalledTimes(10); expect(buildMediaLookup).toHaveBeenCalledTimes(10);
  vi.restoreAllMocks(); vi.resetModules(); vi.clearAllMocks();
  const { content, read } = await load(true);
  const results = await Promise.all(Array.from({ length: 10 }, async () => ({ media: await content.getAllMedia(), lookup: await content.getMediaLookup() })));
  expect(read).toHaveBeenCalledExactlyOnceWith(paths.media('org', 'site'));
  expect(buildMediaLookup).toHaveBeenCalledTimes(1);
  for (const result of results) {
    expect(result.media).toBe(results[0].media); expect(result.lookup).toBe(results[0].lookup);
  }
  expect(results[0].lookup.byUrl.get(media('one').cdn_url)?.width).toBe(640);
});

it('reads edits and reconstructs the lookup on every development request', async () => {
  const { content, read } = await load(false);
  const before = await content.getMediaLookup();
  expect((await content.getAllMedia()).find(item => item.id === 'one')?.width).toBe(640);
  writeMedia(media('one', 1024));
  const after = await content.getMediaLookup();
  expect((await content.getAllMedia()).find(item => item.id === 'one')?.width).toBe(1024);
  expect(before.byUrl.get(media('one').cdn_url)?.width).toBe(640);
  expect(after.byUrl.get(media('one').cdn_url)?.width).toBe(1024);
  expect(after).not.toBe(before); expect(read).toHaveBeenCalledTimes(4); expect(buildMediaLookup).toHaveBeenCalledTimes(2);
});

it('retries a rejected shared library read without caching failure or constructing an incomplete index', async () => {
  const { content, read } = await load(true), failure = new Error('synthetic read failure');
  read.mockRejectedValueOnce(failure);
  const failed = await Promise.allSettled([content.getMediaLookup(), content.getAllMedia(), content.getMediaLookup()]);
  expect(failed).toEqual(Array(3).fill({ status: 'rejected', reason: failure }));
  expect(read).toHaveBeenCalledTimes(1); expect(buildMediaLookup).not.toHaveBeenCalled();
  const recovered = await content.getMediaLookup();
  expect(recovered.byUrl.size).toBe(2); expect(await content.getMediaLookup()).toBe(recovered);
  expect(read).toHaveBeenCalledTimes(2); expect(buildMediaLookup).toHaveBeenCalledTimes(1);
});

it('retries an index-construction failure without rereading the valid immutable library', async () => {
  const { content, read } = await load(true), failure = new Error('synthetic index failure');
  vi.mocked(buildMediaLookup).mockImplementationOnce(() => { throw failure; });
  await expect(content.getMediaLookup()).rejects.toBe(failure);
  expect((await content.getMediaLookup()).byUrl.size).toBe(2);
  expect(read).toHaveBeenCalledTimes(1); expect(buildMediaLookup).toHaveBeenCalledTimes(2);
});

it('keeps build snapshots separate and does not reuse an index after the build cache is reset', async () => {
  const { content, read } = await load(true), original = await content.getMediaLookup();
  writeMedia(media('one', 1024));
  content._resetBuildCachesForTests();
  const next = await content.getMediaLookup();
  expect(original.byUrl.get(media('one').cdn_url)?.width).toBe(640);
  expect(next.byUrl.get(media('one').cdn_url)?.width).toBe(1024);
  expect(next).not.toBe(original); expect(read).toHaveBeenCalledTimes(2); expect(buildMediaLookup).toHaveBeenCalledTimes(2);
});

it('shares only the pure index while concurrent routes keep independent exact media receipts', async () => {
  const { content, read } = await load(true);
  const { captureDependencies, trackedMediaLookup, dependenciesMatch } = await import('../../../../site-template/src/lib/publication-dependencies.mjs');
  const render = (id: string) => captureDependencies(async () => {
    const lookup = trackedMediaLookup(await content.getMediaLookup());
    await Promise.resolve();
    return transformBodyForSeo(`<img src="${media(id).cdn_url}">`, lookup);
  });
  const [one, two] = await Promise.all([render('one'), render('two')]);
  for (const [result, id] of [[one, 'one'], [two, 'two']] as const) {
    expect(result.dependencies.length).toBeGreaterThan(0);
    expect(result.dependencies.every((entry: { kind: string; url: string }) => ['media', 'media_variant'].includes(entry.kind) && entry.url === media(id).cdn_url)).toBe(true);
  }
  expect(dependenciesMatch(one.dependencies, { media: buildMediaLookup([media('one'), media('two', 1000), media('unrelated')]) })).toBe(true);
  expect(dependenciesMatch(two.dependencies, { media: buildMediaLookup([media('one'), media('two', 1000)]) })).toBe(false);
  expect(read).toHaveBeenCalledTimes(1);
});

it('transforms HTML partials with the same build lookup and route-local image receipts', async () => {
  vi.stubEnv('TYPEROLL_RENDER_CACHE_WORK', 'synthetic-cache-work');
  const { content, read } = await load(true);
  const { captureDependencies } = await import('../../../../site-template/src/lib/publication-dependencies.mjs');
  const partial = { id: 'header', name: 'Header', kind: 'header', status: 'published', content_mode: 'html',
    html_content: `<img src="${media('one').cdn_url}">`, created_at: '' } as PartialDoc;
  const results = await Promise.all(Array.from({ length: 3 }, () => captureDependencies(() => content.renderPartialHtml(partial))));
  for (const result of results) {
    expect(result.value).toContain('width="640"');
    expect(result.dependencies.some((entry: { kind: string; url: string }) => entry.kind === 'media' && entry.url === media('one').cdn_url)).toBe(true);
    expect(result.dependencies.some((entry: { kind: string; url: string }) => entry.kind === 'media' && entry.url === media('two').cdn_url)).toBe(false);
  }
  expect(read.mock.calls.filter(([collection]) => collection === paths.media('org', 'site'))).toHaveLength(1);
  expect(buildMediaLookup).toHaveBeenCalledTimes(1);
});
