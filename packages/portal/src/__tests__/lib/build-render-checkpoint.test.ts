import { beforeEach, expect, it, vi } from 'vitest';
import { paths } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { getStore } from '../../lib/datastore';
import { connectionPath } from '../../lib/publishing/connections';
import { OrganizationBuildQueue, buildTasksPath, buildAttemptLimit, MAX_RENDER_CONTINUATIONS, MAX_ATTEMPTS, type BuildTask } from '../../lib/builds/queue';
import { engineConfigurationPath, buildInputPath, renderCachePath } from '../../lib/builds/state';
import { enginePath } from '../../lib/builds/cloudflare';
import { runnerRequest } from '../../lib/builds/runner-http';
import { encodeSource, sha256, BUILD_PROTOCOL, BUILD_RUNTIME } from '../../lib/builds/contract.mjs';
import { buildTimeProgress, renderProgress, renderRecovery } from '../../lib/builds/public-progress';
import { buildFailureMessage } from '../../lib/builds/failure-message';
import { rendererFailureCode } from '../../lib/builds/diagnostics.mjs';
import { buildAttemptParts } from '../../lib/builds/activity';
import { refreshBuildFailure } from '../../lib/builds/failure-status';

const storage = vi.hoisted(() => ({ objects: new Map<string, Buffer>(), grants: vi.fn(async (key: string, write = false) => `https://storage.invalid/${key}?write=${write}`) }));
vi.mock('../../lib/builds/storage', () => ({ buildStorage: async (_org: string, fn: any) => fn({ account: 'a'.repeat(32), read: async (key: string) => { const bytes = storage.objects.get(key); if (!bytes) throw Error('missing'); return bytes; },
  stream: async function* (key: string) { const bytes = storage.objects.get(key); if (!bytes) throw Error('missing'); yield bytes; }, grant: storage.grants }) }));
vi.mock('../../lib/publishing/r2-build-credentials', () => ({ customerBuildMediaAccess: vi.fn() }));
vi.mock('../../lib/rate-limit', () => ({ rateLimit: () => ({ allowed: true, remaining: 1, resetAt: 0 }) }));
vi.mock('../../lib/publishing/cloudflare-oauth', () => ({ cloudflareClient: async () => vi.fn() }));
vi.mock('../../lib/deploy/queue', () => ({ getDeployQueue: () => ({ enqueue: vi.fn(async () => {}) }) }));

const runnerToken = 'r'.repeat(43), org = 'org', revision = 'engine-1';
const identity = { org_id: org, site_id: 'site', version_id: 'main', job_id: 'job', publication_id: 'b'.repeat(64), commit: 'c'.repeat(40), branch: 'main', protocol: BUILD_PROTOCOL, node_version: BUILD_RUNTIME, source_sha256: '' };
const request = (action: string, token = runnerToken, data = {}) => runnerRequest(new Request('https://app.example.invalid/api/builds/runner/org/' + action,
  { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ revision, ...data }) }), org, action);
const claimBody = { protocol: 1, render_cache: true, render_checkpoint: true };
const plan = { pages: 2051, remaining: 2051, ms_per_page: 400, rate_source: 'default', estimate_ms: 820400, available_ms: 600000, fresh_run_ms: 840000, decision: 'batch', portion: 1042 };
const taskOf = (key: string) => getStore().getDoc<BuildTask>(`${buildTasksPath(org)}/${key}`) as Promise<BuildTask>;

async function prepare(mediaTotal = 0) {
  const source = encodeSource({ 'publication.json': JSON.stringify({ publication_id: identity.publication_id }) });
  const frozen = { ...identity, source_sha256: sha256(source) };
  const queued = await new OrganizationBuildQueue().enqueue(frozen, revision, mediaTotal);
  storage.objects.set('builds/org/sources/source.json', source);
  await getStore().setDoc(buildInputPath(org, queued.key), { validation_source_sha256: 'd'.repeat(64), validation_configuration_sha256: 'e'.repeat(64), source_key: 'builds/org/sources/source.json', kind: 'publication', storage_account_id: 'a'.repeat(32) });
  await getStore().setDoc(engineConfigurationPath(org), { revision, status: 'ready', account_id: 'a'.repeat(32), installation_id: 'installation', token_hash: sha256(runnerToken) });
  await getStore().setDoc(paths.deploy(org, 'site', 'job'), { status: 'running', version_id: 'main', environment: 'production',
    git_publication: { publication_id: frozen.publication_id, commit: frozen.commit, build_task_key: queued.key } });
  return { frozen, key: queued.key };
}
const claim = async () => (await request('claim', runnerToken, claimBody)).json();

beforeEach(async () => {
  makeTmpFixtures(); await resetDatastore(); storage.objects.clear(); storage.grants.mockClear();
  await getStore().setDoc(connectionPath(org, 'cloudflare'), { status: 'connected', cloudflare: { account_id: 'a'.repeat(32) } });
  await getStore().setDoc(connectionPath(org, 'github'), { status: 'connected', github: { installation_id: 'installation' } });
  await getStore().setDoc(enginePath(org), { revision: 'public-revision', enabled: false, state: 'qualification_required' });
});

it('continues a batched render from its own checkpoint in a fresh run, never from or into the site baseline', async () => {
  const { frozen, key } = await prepare();
  // The site's last good baseline from an earlier publication.
  await getStore().setDoc(renderCachePath(frozen), { key: 'f'.repeat(64), lease: '00000000-0000-4000-8000-000000000000', sha256: '1'.repeat(64), account: 'a'.repeat(32), created_at: 1 });
  const first = await claim();
  expect(first.render_checkpoint_supported).toBe(true);
  expect(first.render_progress).toBeUndefined();
  expect(first.render_cache.sha256).toBe('1'.repeat(64));
  const attempt = { key, lease_id: first.lease_id };
  expect(await (await request('render-checkpoint', first.token, { ...attempt, mode: 'plan', plan })).json()).toMatchObject({ ok: true, checkpointed: false });
  expect((await taskOf(key)).render_plan).toMatchObject({ pages: 2051, decision: 'batch', portion: 1042 });
  const before = await taskOf(key);
  const answer = await (await request('render-checkpoint', first.token, { ...attempt, mode: 'portion', cache_sha256: '2'.repeat(64), rendered: 1042, remaining: 1009, routes: 2060, plan })).json();
  expect(answer).toMatchObject({ ok: true, checkpointed: true, batching: true });
  const queued = await taskOf(key);
  expect(queued).toMatchObject({ status: 'queued', lease_id: null, token_hash: null, render_remaining: 1009, render_routes: 2060, render_continuations: 1,
    render_checkpoint: { lease: first.lease_id, sha256: '2'.repeat(64) } });
  // A planned continuation, not a retry: the attempt limit grows with it.
  expect(buildAttemptLimit(queued)).toBe(buildAttemptLimit(before) + 1);
  expect(queued.deadline).toBeGreaterThanOrEqual(before.deadline);
  // The revoked lease can do nothing more.
  expect((await request('render-checkpoint', first.token, { ...attempt, mode: 'restart', plan })).status).toBe(409);
  // The site's baseline is unchanged.
  expect(await getStore().getDoc(renderCachePath(frozen))).toMatchObject({ sha256: '1'.repeat(64) });

  const second = await claim();
  expect(second.render_progress).toEqual({ remaining: 1009, routes: 2060 });
  expect(second.render_batching).toBeUndefined();
  expect(second.render_cache.sha256).toBe('2'.repeat(64));
  expect(storage.grants).toHaveBeenCalledWith(`builds/org/tasks/${key}/${first.lease_id}/render-cache.json`);
  expect(buildAttemptParts(await taskOf(key))).toEqual({ media_continuations: 0, render_continuations: 1, retries: 0 });
  expect(renderProgress(await taskOf(key))).toEqual({ routes: 2060, completed: 1051, remaining: 1009, continuations: 1 });

  // A portion that leaves as many routes as before made no progress: batching stops, the last good checkpoint stays.
  const stuck = await (await request('render-checkpoint', second.token, { key, lease_id: second.lease_id, mode: 'portion', cache_sha256: '3'.repeat(64), rendered: 20, remaining: 1009, routes: 2060, plan })).json();
  expect(stuck).toMatchObject({ checkpointed: true, batching: false });
  expect(await taskOf(key)).toMatchObject({ render_batching_disabled: true, render_checkpoint: { sha256: '2'.repeat(64) } });
  const third = await claim();
  expect(third.render_batching).toBe(false);
  expect(third.render_cache.sha256).toBe('2'.repeat(64));
});

const nextPlan = { ...plan, remaining: 1009, ms_per_page: 120, rate_source: 'this_run', estimate_ms: 121080, portion: 2400 };
const expireLease = (key: string) => getStore().updateDoc(`${buildTasksPath(org)}/${key}`, { lease_until: Date.now() - 1 });

it('saves a portion while the same run goes on, and a lost run continues from it', async () => {
  const { frozen, key } = await prepare();
  const first = await claim();
  expect(first.render_save_supported).toBe(true);
  const attempt = { key, lease_id: first.lease_id }, sha = '2'.repeat(64);
  const grant = await (await request('render-cache-upload', first.token, { ...attempt, checkpoint_sha256: sha })).json();
  expect(grant.url).toContain(`builds/org/tasks/${key}/${first.lease_id}/render-checkpoint-${sha}.json?write=true`);
  // The finished render cache of the same run keeps its own object.
  expect((await (await request('render-cache-upload', first.token, attempt)).json()).url).toContain(`/${first.lease_id}/render-cache.json?write=true`);
  expect((await request('render-cache-upload', first.token, { ...attempt, checkpoint_sha256: '../x' })).status).toBe(400);
  const answer = await (await request('render-checkpoint', first.token, { ...attempt, mode: 'saved', by_digest: true, cache_sha256: sha, rendered: 1042, remaining: 1009, routes: 2060, plan: nextPlan })).json();
  expect(answer).toMatchObject({ ok: true, saved: true, deadline: expect.any(Number) });
  const running = await taskOf(key);
  expect(running).toMatchObject({ status: 'running', lease_id: first.lease_id, render_remaining: 1009, render_routes: 2060,
    render_checkpoint: { lease: first.lease_id, sha256: sha, by_digest: true }, render_plan: { rate_source: 'this_run', ms_per_page: 120 } });
  expect(running.render_continuations ?? 0).toBe(0);
  expect(await getStore().getDoc(renderCachePath(frozen))).toBeNull();
  // No progress since the last one: the run must hand over instead.
  expect(await (await request('render-checkpoint', first.token, { ...attempt, mode: 'saved', by_digest: true, cache_sha256: '3'.repeat(64), rendered: 5, remaining: 1009, routes: 2060, plan: nextPlan })).json()).toMatchObject({ saved: false });
  expect((await taskOf(key)).render_checkpoint).toMatchObject({ sha256: sha });

  // The run disappears while it renders the next portion.
  await expireLease(key);
  const second = await claim();
  expect(second).toMatchObject({ key, render_progress: { remaining: 1009, routes: 2060 }, render_cache: { sha256: sha } });
  expect(second.render_cache.url).toContain(`/${first.lease_id}/render-checkpoint-${sha}.json`);
  expect(buildAttemptParts(await taskOf(key))).toEqual({ media_continuations: 0, retries: 1 });
  // A run that is lost before it saved anything itself fails as before.
  await expireLease(key);
  expect(await claim()).toBeNull();
  expect(await taskOf(key)).toMatchObject({ status: 'failed', error_code: 'build_connection_lost' });
});

it('an engine never continues from a portion a local build agent saved', async () => {
  const { key } = await prepare();
  const first = await claim();
  await getStore().updateDoc(`${buildTasksPath(org)}/${key}`, { runner: { type: 'agent', agent_id: 'agent', name: 'Mac' } });
  await new OrganizationBuildQueue().saveRender(org, key, first.lease_id, first.token, { cache_sha256: '2'.repeat(64), remaining: 90, routes: 200, plan: { ...nextPlan, at: Date.now() } });
  expect((await taskOf(key)).render_checkpoint).toMatchObject({ from_agent: true });
  await expireLease(key);
  const engine = await claim();
  expect(engine.key).toBe(key);
  expect(engine.render_progress).toBeUndefined();
  expect(engine.render_cache).toBeFalsy();
  expect(await taskOf(key)).toMatchObject({ render_checkpoint: null, render_remaining: null });
});

it('a status read queues a lost run again from its saved portion, within the attempt limit', async () => {
  const { key } = await prepare();
  const job = { id: 'job', version_id: 'main', environment: 'production', started_at: '', ...(await getStore().getDoc<any>(paths.deploy(org, 'site', 'job'))) };
  for (let run = 1; run <= MAX_ATTEMPTS; run++) {
    const current = await claim();
    expect(await (await request('render-checkpoint', current.token, { key, lease_id: current.lease_id, mode: 'saved', by_digest: true, cache_sha256: String(run).repeat(64), rendered: 10, remaining: 100 - run, routes: 200, plan: nextPlan })).json()).toMatchObject({ saved: true });
    await expireLease(key);
    const read = await refreshBuildFailure(org, 'site', job);
    if (run < MAX_ATTEMPTS) { expect(read.status).toBe('running'); expect(await taskOf(key)).toMatchObject({ status: 'queued', render_remaining: 100 - run, error_code: 'rendering_build_connection_lost' }); }
    else { expect(read.status).toBe('failed'); expect(await taskOf(key)).toMatchObject({ status: 'failed', error_code: 'build_connection_lost' }); }
  }
});

it('a portion after a saved one that ran out of time keeps the saved pages and halves the next portion', async () => {
  const { key } = await prepare();
  const first = await claim(), attempt = { key, lease_id: first.lease_id };
  await request('render-checkpoint', first.token, { ...attempt, mode: 'saved', by_digest: true, cache_sha256: '2'.repeat(64), rendered: 1042, remaining: 1009, routes: 2060, plan: nextPlan });
  expect((await request('fail', first.token, { ...attempt, ...timeout })).status).toBe(200);
  expect(await taskOf(key)).toMatchObject({ status: 'queued', render_rate_floor: 240, render_remaining: 1009 });
  expect(await claim()).toMatchObject({ render_progress: { remaining: 1009 }, render_cache: { sha256: '2'.repeat(64) }, render_rate: { ms_per_page: 240, after_timeout: true } });
});

it('gives rendering to a fresh run at most once, and only once media is complete', async () => {
  const { key } = await prepare(3);
  const first = await claim();
  // Media preparation is not finished.
  expect((await request('render-checkpoint', first.token, { key, lease_id: first.lease_id, mode: 'restart', plan })).status).toBe(409);
  await getStore().updateDoc(`${buildTasksPath(org)}/${key}`, { media_cursor: 3 });
  expect(await (await request('render-checkpoint', first.token, { key, lease_id: first.lease_id, mode: 'restart', plan: { ...plan, decision: 'checkpoint', portion: null } })).json()).toMatchObject({ checkpointed: true });
  expect(await taskOf(key)).toMatchObject({ status: 'queued', render_restarted: true, render_continuations: 1 });
  const second = await claim();
  expect(second.media_cursor).toBe(3);
  expect(await (await request('render-checkpoint', second.token, { key, lease_id: second.lease_id, mode: 'restart', plan })).json()).toMatchObject({ checkpointed: false });
  expect((await taskOf(key)).status).toBe('running');
});

it('refuses malformed render checkpoints and other kinds of steps', async () => {
  const { key } = await prepare();
  const first = await claim();
  const attempt = { key, lease_id: first.lease_id };
  for (const body of [{ mode: 'portion', cache_sha256: 'x', rendered: 1, remaining: 2, routes: 3 }, { mode: 'portion', cache_sha256: '2'.repeat(64), rendered: 1, remaining: 0, routes: 3 },
    { mode: 'portion', cache_sha256: '2'.repeat(64), rendered: 1, remaining: 20001, routes: 3 }, { mode: 'saved', cache_sha256: null, rendered: 1, remaining: 2, routes: 3, plan }, { mode: 'saved', cache_sha256: '2'.repeat(64), rendered: 1, remaining: 2, routes: 3 }, { mode: 'later' }, { mode: 'plan', plan: { decision: 'render' } }])
    expect((await request('render-checkpoint', first.token, { ...attempt, ...body })).status).toBe(400);
  expect((await taskOf(key)).status).toBe('running');
});

it('stops batching at the checkpoint limit so the rest renders in one run', async () => {
  const { key } = await prepare();
  await getStore().updateDoc(`${buildTasksPath(org)}/${key}`, { render_continuations: MAX_RENDER_CONTINUATIONS, render_checkpoint: { lease: '00000000-0000-4000-8000-000000000001', sha256: '4'.repeat(64) }, render_remaining: 10, render_routes: 100 });
  const first = await claim();
  expect(first.render_batching).toBe(false);
  expect(first.render_progress).toEqual({ remaining: 10, routes: 100 });
});

it('older runners that do not declare render checkpoints get the response they had', async () => {
  await prepare();
  const response = await (await request('claim', runnerToken, { protocol: 1, render_cache: true })).json();
  expect(response.render_checkpoint_supported).toBeUndefined();
  expect(response.render_progress).toBeUndefined();
});

it('shows the run limit and the last render plan in progress', () => {
  const at = Date.parse('2026-12-15T10:00:00Z');
  expect(buildTimeProgress({ render_plan: null }, 'cloudflare')).toBeNull();
  const progress = buildTimeProgress({ render_plan: { ...plan, available_ms: 600000, fresh_run_ms: 840000, portion: 1042, at } }, 'cloudflare')!;
  expect(progress).toMatchObject({ provider: 'cloudflare', run_limit_ms: 20 * 60_000, page_count: 2051, estimated_render_ms: 820400, fits: false, decision: 'batch', planned_at: '2026-12-15T10:00:00.000Z' });
  expect(progress.message).toMatch(/renders up to 1042 of them, saves them and continues in the same run while time is left/);
  expect(buildTimeProgress({ render_plan: { ...plan, decision: 'render', portion: null, at }, runner: { type: 'agent', agent_id: 'a', name: 'Mac' } }, 'cloudflare')).toMatchObject({ provider: 'agent', run_limit_ms: null, fits: true });
  expect(buildTimeProgress({ render_plan: { ...plan, decision: 'render', portion: null, at } }, 'github')).toMatchObject({ provider: 'github', run_limit_ms: 15 * 60_000 });
  expect(renderProgress({})).toBeNull();
});

const timeout = { code: 'build_render_timeout', stage: 'rendering', diagnostic: { cause: 'Error: Static renderer build failed: Astro did not finish rendering 2043 pages within its time limit (586 s, stopped after 586 s).',
  lines: ['TYPEROLL_BUILD_FAILURE {"step":"astro","outcome":"timeout","elapsed_ms":586000,"limit_ms":586000,"pages":2043}'] } };
const incidentPlan = { pages: 2043, remaining: 2043, ms_per_page: 335, rate_source: 'measured', estimate_ms: 684405, available_ms: 769000, fresh_run_ms: 769000, decision: 'render', portion: null };

it('queues a render that ran out of time again in portions, then halves the portion, within the attempt limit', async () => {
  const { key } = await prepare();
  const first = await claim();
  // The incident: the run planned to render everything at 335 ms a page and ran out of time.
  await request('render-checkpoint', first.token, { key, lease_id: first.lease_id, mode: 'plan', plan: incidentPlan });
  const before = await taskOf(key);
  expect((await request('fail', first.token, { key, lease_id: first.lease_id, ...timeout })).status).toBe(200);
  const queued = await taskOf(key);
  expect(queued).toMatchObject({ status: 'queued', error_code: 'rendering_build_render_timeout', render_batching_forced: true, render_timeouts: 1, render_rate_floor: 670 });
  expect(queued.deadline).toBeGreaterThanOrEqual(before.deadline);
  expect(renderRecovery(queued)).toMatchObject({ forced_batching: true, render_timeouts: 1, ms_per_page_floor: 670 });

  // Every engine with checkpoints (also 0.3.130) now renders a portion at twice the rate: render_progress before any checkpoint, and the rate floor.
  const second = await claim();
  expect(second.render_progress).toEqual({ remaining: 2043, routes: null });
  expect(second.render_rate).toEqual({ ms_per_page: 670, mode: 'full', after_timeout: true });
  expect(second.render_batching).toBeUndefined();
  // That portion ran out of time too: the next one is half again.
  await request('render-checkpoint', second.token, { key, lease_id: second.lease_id, mode: 'plan', plan: { ...incidentPlan, ms_per_page: 670, rate_source: 'render_timeout', decision: 'batch', portion: 874 } });
  await request('fail', second.token, { key, lease_id: second.lease_id, ...timeout });
  expect(await taskOf(key)).toMatchObject({ status: 'queued', render_timeouts: 2, render_rate_floor: 1340 });
  const third = await claim();
  expect(third.render_rate).toEqual({ ms_per_page: 1340, mode: 'full', after_timeout: true });
  expect(buildAttemptParts(await taskOf(key))).toEqual({ media_continuations: 0, retries: 2 });
  // The attempt limit still bounds it.
  await request('render-checkpoint', third.token, { key, lease_id: third.lease_id, mode: 'plan', plan: { ...incidentPlan, ms_per_page: 1340, decision: 'batch', portion: 437 } });
  await request('fail', third.token, { key, lease_id: third.lease_id, ...timeout });
  expect(await taskOf(key)).toMatchObject({ status: 'failed', error_code: 'rendering_build_render_timeout', render_timeouts: 2 });
});

it('forces batching once: a forced run that still rendered everything fails', async () => {
  const { key } = await prepare();
  const first = await claim();
  await request('render-checkpoint', first.token, { key, lease_id: first.lease_id, mode: 'plan', plan: incidentPlan });
  await request('fail', first.token, { key, lease_id: first.lease_id, ...timeout, code: 'build_validation_timeout' });
  expect(await taskOf(key)).toMatchObject({ status: 'queued', render_batching_forced: true });
  const second = await claim();
  // A renderer without portions planned to render everything again.
  await request('render-checkpoint', second.token, { key, lease_id: second.lease_id, mode: 'plan', plan: { ...incidentPlan, ms_per_page: 670 } });
  await request('fail', second.token, { key, lease_id: second.lease_id, ...timeout });
  expect(await taskOf(key)).toMatchObject({ status: 'failed', render_timeouts: 1 });
});

it('fails a render that ran out of time as before without render checkpoints', async () => {
  const { key } = await prepare();
  const old = await (await request('claim', runnerToken, { protocol: 1, render_cache: true })).json();
  // An engine from before 0.3.130 reports the renderer's timeout only as exit 1; its failure asks for an engine update.
  await request('fail', old.token, { key, lease_id: old.lease_id, ...timeout, code: 'build_process_exit_1' });
  const failed = await taskOf(key);
  expect(failed).toMatchObject({ status: 'failed', error_code: 'rendering_build_render_timeout' });
  expect(failed.render_batching_forced).toBeUndefined();
  expect(buildFailureMessage(failed.error_code!)).toMatch(/update it in Publishing → Builds/);
});

it('fails a render that ran out of time after batching stopped', async () => {
  const { key } = await prepare();
  await getStore().updateDoc(`${buildTasksPath(org)}/${key}`, { render_batching_disabled: true });
  const run = await claim();
  await request('fail', run.token, { key, lease_id: run.lease_id, ...timeout });
  expect(await taskOf(key)).toMatchObject({ status: 'failed', error_code: 'rendering_build_render_timeout' });
});

it('does not retry other renderer failures or other stages', async () => {
  const { key } = await prepare();
  const first = await claim();
  await request('fail', first.token, { key, lease_id: first.lease_id, ...timeout, code: 'build_render_killed' });
  expect(await taskOf(key)).toMatchObject({ status: 'failed', error_code: 'rendering_build_render_killed' });
  expect(renderRecovery(await taskOf(key))).toBeNull();
});

it('asks for an engine update when a render ran out of time and was not retried', () => {
  // What is left after automatic retries, or on an engine without render checkpoints: update the engine.
  expect(buildFailureMessage('rendering_build_render_timeout')).toMatch(/older than Core 0\.3\.130, update it in Publishing → Builds/);
  expect(buildFailureMessage('rendering_build_validation_timeout')).toMatch(/older than Core 0\.3\.130, update it/);
});

it('recognizes the renderer report of an engine that only says exit 1', () => {
  const lines = ['TYPEROLL_BUILD_FAILURE {"step":"astro","outcome":"timeout","elapsed_ms":586000,"limit_ms":586000,"pages":2043}', 'Error: Static renderer build failed: Astro did not finish rendering 2043 pages'];
  expect(rendererFailureCode('rendering', 'build_process_exit_1', { cause: lines[1], lines })).toBe('build_render_timeout');
  expect(rendererFailureCode('rendering', 'build_process_exit_1', { cause: null, lines: [lines[0].replace('astro', 'validation')] })).toBe('build_validation_timeout');
  // Only the renderer's own exit in the rendering stage; other codes and stages are unchanged.
  expect(rendererFailureCode('rendering', 'build_process_exit_1', { cause: 'Error: nope', lines: ['Error: nope'] })).toBe('build_process_exit_1');
  expect(rendererFailureCode('rendering', 'build_process_timeout', { cause: null, lines })).toBe('build_process_timeout');
  expect(rendererFailureCode('media', 'build_process_exit_1', { cause: null, lines })).toBe('build_process_exit_1');
  expect(rendererFailureCode('rendering', 'build_process_exit_1', { cause: null, lines: ['TYPEROLL_BUILD_FAILURE {"step":"astro","outc'] })).toBe('build_process_exit_1');
});
