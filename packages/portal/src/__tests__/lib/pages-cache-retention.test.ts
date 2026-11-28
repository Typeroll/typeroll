import { beforeEach, expect, it, vi } from 'vitest';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { getStore } from '../../lib/datastore';
import { sha256 } from '../../lib/builds/contract.mjs';
import { verifyStaticBatch } from '../../lib/builds/publication';

const fixture = vi.hoisted(() => ({ response: vi.fn(), checks: [] as any[] }));
vi.mock('../../lib/builds/storage', () => ({ buildStorage: async (_org: string, work: any) => work({
  read: async () => Buffer.from(JSON.stringify(fixture.checks)),
}) }));
vi.mock('../../lib/deploy/public-response', () => ({ publicationResponse: async (url: URL) => {
  const response = await fixture.response(url);
  return { response, close: async () => { if (!response.body?.locked) await response.body?.cancel(); } };
} }));

const job = 'organizations/org/sites/site/deploys/job';
const candidate = 'https://abc.release-check.pages.dev', publicOrigin = 'https://site.example.com';
const publication = { project: 'release-check', deployment_id: 'deployment', candidate_verified_id: 'deployment', static_checks_key: 'checks',
  deployment_receipt: { id: 'deployment', url: candidate, uses_functions: false, latest_stage: { name: 'deploy', status: 'success' } } };

beforeEach(async () => {
  makeTmpFixtures(); await resetDatastore(); fixture.response.mockReset();
  fixture.checks = [{ route: '/', status: 200, sha256: sha256('new page'), size: 8 }, { route: '/removed/', status: 404 }];
  fixture.response.mockImplementation(async (url: URL) => {
    if (url.pathname === '/') return new Response('new page');
    if (url.origin === candidate || url.searchParams.has('typeroll-cache-check')) return new Response(null, { status: 404 });
    return new Response('old deleted content', { headers: { 'cf-cache-status': 'DYNAMIC', age: '137000', 'cf-ray': 'a619b6442d61ee6c-MXP' } });
  });
  await getStore().setDoc(job, { status: 'running', git_publication: publication });
});

it('verifies the candidate, current public bytes and retained-removal evidence without requiring global cache eviction', async () => {
  expect(await verifyStaticBatch('org', job, 'candidate-checks', candidate, true)).toBe(true);
  expect(await verifyStaticBatch('org', job, 'public-checks', publicOrigin, true, true)).toBe(true);
  const saved = await getStore().getDoc<any>(job);
  expect(saved.pages_cache_retention).toEqual([expect.objectContaining({ origin: publicOrigin, route: '/removed/',
    actual_status: 200, expected_status: 404, uncached_status: 404, cf_ray: 'a619b6442d61ee6c-MXP' })]);
  expect(saved.warnings).toEqual([expect.stringContaining('immediate public removal is not confirmed')]);
  expect(JSON.stringify(saved)).not.toContain('old deleted content');
  expect(fixture.response.mock.calls.filter(([url]) => url.origin === candidate).every(([url]) => !url.search)).toBe(true);
});

it('still fails an incorrect current page even if removed URLs qualify for retention', async () => {
  const response = fixture.response.getMockImplementation()!;
  fixture.response.mockImplementation(async (url: URL) => url.origin === publicOrigin && url.pathname === '/'
    ? new Response('old page', { headers: { age: '137000' } }) : response(url));
  expect(await verifyStaticBatch('org', job, 'public-checks', publicOrigin, true, true)).toBe(false);
  expect(await getStore().getDoc(job)).toMatchObject({ static_probe: { route: '/', reason: 'content_mismatch' } });
  expect((await getStore().getDoc<any>(job)).pages_cache_retention).toBeUndefined();
});

it('still fails a removed file present on the exact candidate, even with retention requested', async () => {
  const response = fixture.response.getMockImplementation()!;
  fixture.response.mockImplementation(async (url: URL) => url.origin === candidate && url.pathname === '/removed/' && !url.search
    ? new Response('unexpected file', { headers: { age: '10' } }) : response(url));
  expect(await verifyStaticBatch('org', job, 'candidate-checks', candidate, true, true)).toBe(false);
  expect(await getStore().getDoc(job)).toMatchObject({ static_probe: { route: '/removed/', expected_status: 404, actual_status: 200 } });
  expect(fixture.response.mock.calls.every(([url]) => !url.search)).toBe(true);
});

it('keeps public removal strict without the exact verified deployment identity', async () => {
  await getStore().updateDoc(job, { git_publication: { ...publication, candidate_verified_id: 'another-deployment' } });
  expect(await verifyStaticBatch('org', job, 'public-checks', publicOrigin, true, true)).toBe(false);
  expect((await getStore().getDoc<any>(job)).pages_cache_retention).toBeUndefined();
});
