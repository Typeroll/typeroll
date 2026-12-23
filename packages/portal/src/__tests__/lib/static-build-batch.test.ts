import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { getStore } from '../../lib/datastore';
import { verifyStaticBatch } from '../../lib/builds/publication';

const mocked = vi.hoisted(() => ({ checks: [] as any[], verify: vi.fn() }));
vi.mock('../../lib/builds/storage', () => ({ buildStorage: async (_org: string, work: any) => work({ read: async () => Buffer.from(JSON.stringify(mocked.checks)) }) }));
vi.mock('../../lib/builds/verification', async original => ({ ...await original<object>(), verifyStaticResponse: mocked.verify }));
const job = 'organizations/org/sites/site/deploys/job';
const inspect = async () => (await getStore().listDocs(`${job}/build_verifications`))[0];
const check = () => verifyStaticBatch('org', job, 'builds/org/checks/frozen.json', 'https://site.example.com');

beforeEach(async () => {
  makeTmpFixtures(); await resetDatastore(); vi.clearAllMocks();
  mocked.checks = Array.from({ length: 14 }, (_, i) => ({ route: `/page-${i}/`, status: 200, sha256: 'a'.repeat(64) }));
  mocked.verify.mockResolvedValue(true);
  await getStore().setDoc(job, { status: 'running' });
});
afterEach(() => vi.restoreAllMocks());

it('verifies a healthy small publication in one observation', async () => {
  expect(await check()).toBe(true);
  expect(mocked.verify).toHaveBeenCalledTimes(14);
  expect(await inspect()).toMatchObject({ cursor: 14, complete: true });
});

it('resets progress when later response bytes or a deleted route disagree', async () => {
  mocked.checks[10] = { route: '/removed/', status: 404 };
  mocked.verify.mockImplementation(async (_origin, item) => item.route !== '/removed/');
  expect(await check()).toBe(false);
  expect(await inspect()).toMatchObject({ cursor: 0, complete: false });
  mocked.verify.mockResolvedValue(true);
  expect(await check()).toBe(true);
});

it('bounds large publications and resumes the persisted cursor', async () => {
  mocked.checks = Array.from({ length: 2135 }, (_, i) => ({ route: `/media/image-${i}.avif`, status: 200 }));
  expect(await check()).toBe(false);
  expect(await inspect()).toMatchObject({ cursor: 1024, complete: false });
  expect(await check()).toBe(false);
  expect(await inspect()).toMatchObject({ cursor: 2048, complete: false });
  expect(await check()).toBe(true);
  expect(mocked.verify).toHaveBeenCalledTimes(2135);
});

it('keeps verification concurrency bounded while draining a large healthy batch', async () => {
  mocked.checks = Array.from({ length: 1001 }, (_, i) => ({ route: `/media/${i}.webp`, status: 200 }));
  let active = 0, peak = 0;
  mocked.verify.mockImplementation(async () => {
    active++; peak = Math.max(peak, active);
    await new Promise(resolve => setTimeout(resolve, 1));
    active--; return true;
  });
  expect(await check()).toBe(true);
  expect(await inspect()).toMatchObject({ cursor: 1001, complete: true });
  expect(peak).toBe(8);
  expect(active).toBe(0);
});

it('yields after the time budget while retaining verified progress', async () => {
  let now = 0; vi.spyOn(Date, 'now').mockImplementation(() => now);
  mocked.verify.mockImplementation(async () => { now += 3000; return true; });
  expect(await check()).toBe(false);
  expect(await inspect()).toMatchObject({ cursor: 8, complete: false });
  mocked.verify.mockResolvedValue(true);
  expect(await check()).toBe(true);
  expect(mocked.verify).toHaveBeenCalledTimes(14);
});

it('records the failed route and response status without any response body', async () => {
  mocked.checks = [{ route: '/removed/', status: 404 }];
  mocked.verify.mockImplementation(async (_origin, _check, options) => {
    options.observe({ route: '/removed/', expected_status: 404, actual_status: 200, reason: 'status_mismatch', cf_ray: 'a38654d0f853c124-ARN',
      final_path: '/', redirect_chain: [{ status: 301, from_path: '/removed/', to_path: '/', same_origin: true }],
      response_headers: { cf_cache_status: 'DYNAMIC' }, body_sample: { sha256: 'a'.repeat(64), bytes: 4096, scope: 'prefix' } });
    return false;
  });
  expect(await check()).toBe(false);
  expect(await getStore().getDoc(job)).toMatchObject({ static_probe: { origin: 'https://site.example.com', route: '/removed/', actual_status: 200, expected_status: 404,
    final_path: '/', redirect_chain: [{ status: 301, from_path: '/removed/', to_path: '/', same_origin: true }],
    response_headers: { cf_cache_status: 'DYNAMIC' }, body_sample: { sha256: 'a'.repeat(64), bytes: 4096, scope: 'prefix' } }, verification_message: expect.stringContaining('HTTP 200 at /removed/') });
  mocked.verify.mockResolvedValue(true);
  expect(await check()).toBe(true);
  expect(await getStore().getDoc(job)).toMatchObject({ static_probe: null, verification_message: null });
});

it('reports removed content-addressed files an edge cache still serves, once, as a warning', async () => {
  mocked.checks = [{ route: '/_assets/share/share-21511b30bb39f2992024.jpg', status: 404 }];
  mocked.verify.mockImplementation(async (_origin: string, check: any, options: any) => {
    options.onRetained?.({ route: check.route, cf_ray: 'a55a9bf08ba4f52a-CDG', sha256: '21511b30bb39f2992024'.padEnd(64, '0'), response_headers: { cf_cache_status: 'HIT' } });
    return true;
  });
  await getStore().setDoc(job, { warnings: ['earlier'] });
  expect(await check()).toBe(true);
  const saved = await getStore().getDoc<any>(job);
  expect(saved.retained_immutable).toEqual([expect.objectContaining({ origin: 'https://site.example.com', route: '/_assets/share/share-21511b30bb39f2992024.jpg', cf_ray: 'a55a9bf08ba4f52a-CDG' })]);
  expect(saved.warnings).toHaveLength(2);
  expect(saved.warnings[1]).toContain('still served from Cloudflare');
});

const verifiedPages = { project: 'release-check', deployment_id: 'deployment', candidate_verified_id: 'deployment', static_checks_key: 'checks',
  deployment_receipt: { id: 'deployment', url: 'https://abc.release-check.pages.dev', uses_functions: false, latest_stage: { name: 'deploy', status: 'success' } } };

it('completes a verified Pages publication with durable, non-secret cache-retention warnings', async () => {
  mocked.checks = [{ route: '/removed/', status: 404 }];
  mocked.verify.mockImplementation(async (_origin, check, options) => {
    if (!options.pagesRetention) return false;
    options.onRetainedRemoval({ route: check.route, actual_status: 200, expected_status: 404, uncached_status: 404,
      cf_ray: 'a619b6442d61ee6c-MXP', response_headers: { age: 137000, cf_cache_status: 'DYNAMIC' } });
    return true;
  });
  await getStore().updateDoc(job, { git_publication: verifiedPages, warnings: ['earlier'] });
  expect(await verifyStaticBatch('org', job, 'checks', 'https://site.example.com', true, true)).toBe(true);
  const saved = await getStore().getDoc<any>(job);
  expect(saved.pages_cache_retention).toEqual([expect.objectContaining({ origin: 'https://site.example.com', route: '/removed/', actual_status: 200, uncached_status: 404 })]);
  expect(saved.warnings).toEqual(['earlier', expect.stringContaining('immediate public removal is not confirmed')]);
  expect(saved.static_probe).toBeNull();
  // Simulate a Worker stopping after its complete checkpoint but before the
  // owner-visible warning was committed. Resumption must replay that evidence.
  await getStore().updateDoc(job, { pages_cache_retention: [], warnings: ['earlier'] });
  mocked.verify.mockClear();
  expect(await verifyStaticBatch('org', job, 'checks', 'https://site.example.com', true, true)).toBe(true);
  expect(mocked.verify).not.toHaveBeenCalled();
  expect((await getStore().getDoc<any>(job)).warnings).toHaveLength(2);
  // Re-observation must not duplicate warnings or claim that public 404 was verified.
  expect(await verifyStaticBatch('org', job, 'rechecked', 'https://site.example.com', true, true)).toBe(true);
  expect((await getStore().getDoc<any>(job)).warnings).toHaveLength(2);
});

it('never enables Pages retention on a candidate or without exact static candidate proof', async () => {
  mocked.checks = [{ route: '/removed/', status: 404 }];
  mocked.verify.mockImplementation(async (_origin, _check, options) => options.pagesRetention);
  const invalid = [
    {},
    { ...verifiedPages, candidate_verified_id: 'different' },
    { ...verifiedPages, static_checks_key: undefined },
    { ...verifiedPages, deployment_receipt: { ...verifiedPages.deployment_receipt, id: 'different' } },
    { ...verifiedPages, deployment_receipt: { ...verifiedPages.deployment_receipt, uses_functions: true } },
    { ...verifiedPages, deployment_receipt: { ...verifiedPages.deployment_receipt, latest_stage: { name: 'deploy', status: 'failure' } } },
    { ...verifiedPages, deployment_receipt: { ...verifiedPages.deployment_receipt, url: 'https://unrelated.example.com' } },
  ];
  for (const [i, pub] of invalid.entries()) {
    // Replaced whole: an update keeps the fields a proof lacks.
    await getStore().updateDoc(job, { git_publication: null });
    await getStore().updateDoc(job, { git_publication: pub });
    expect(await verifyStaticBatch('org', job, `invalid-${i}`, 'https://site.example.com', true, true)).toBe(false);
  }
  await getStore().updateDoc(job, { git_publication: verifiedPages });
  expect(await verifyStaticBatch('org', job, 'candidate', verifiedPages.deployment_receipt.url, true, true)).toBe(false);
  expect(await verifyStaticBatch('org', job, 'strict', 'https://site.example.com', true)).toBe(false);
});
