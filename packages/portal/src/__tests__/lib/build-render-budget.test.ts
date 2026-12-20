import { describe, expect, it, vi } from 'vitest';
import { RUN_LIMITS, ARTIFACT_RESERVE_MS, DEFAULT_RENDER_MS_PER_PAGE, MIN_RENDER_PORTION, RENDER_STEP_GRACE_MS, RENDER_ESTIMATE_MARGIN, FRESH_RUN_OVERHEAD_MS, MEDIA_MATERIALIZATION_MS,
  runSafeEnd, renderStepBudget, measuredRenderRate, renderRate, measuredPreRenderMs, freshRunOverheadMs, planRender, planNextPortion, MIN_CONTINUED_PORTION, postRenderReserveMs, buildTimeBudget } from '../../lib/builds/build-budget.mjs';
import { runStep, stepFailureCode, publicationPageCount, claimedRenderRate, renderBudgetWarning, renderPortions, artifactFailureCode, CLAIM_CAPABILITIES } from '../../lib/builds/executor.mjs';
import { buildFailureMessage } from '../../lib/builds/failure-message';
import { sha256 } from '../../lib/builds/contract.mjs';
import { cloudflareBuildFiles } from '../../lib/builds/setup';
import { githubBuildFiles } from '../../lib/builds/github-source';

const minute = 60_000;
const marker = (failure: Record<string, unknown>) => `rendering\nTYPEROLL_BUILD_FAILURE ${JSON.stringify(failure)}\nError: Static renderer build failed: …`;

describe('failure classification', () => {
  it('names how the renderer ended instead of exit 1', () => {
    expect(stepFailureCode(marker({ step: 'astro', outcome: 'timeout', elapsed_ms: 600_100, limit_ms: 600_000, signal: 'SIGTERM', error: 'ETIMEDOUT' }))).toBe('build_render_timeout');
    expect(stepFailureCode(marker({ step: 'astro', outcome: 'killed', signal: 'SIGKILL' }))).toBe('build_render_killed');
    expect(stepFailureCode(marker({ step: 'astro', outcome: 'out_of_memory', signal: 'SIGABRT' }))).toBe('build_render_out_of_memory');
    expect(stepFailureCode(marker({ step: 'validation', outcome: 'timeout' }))).toBe('build_validation_timeout');
    expect(stepFailureCode(marker({ step: 'validation', outcome: 'out_of_memory' }))).toBe('build_validation_out_of_memory');
    // A plain non-zero exit keeps the generic code; so does a marker cut off mid-line.
    expect(stepFailureCode(marker({ step: 'astro', outcome: 'exit', status: 1 }))).toBeNull();
    expect(stepFailureCode('TYPEROLL_BUILD_FAILURE {"step":"astro","outc')).toBeNull();
    expect(stepFailureCode('<--- Last few GCs --->\nFATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory')).toBe('build_out_of_memory');
    expect(stepFailureCode('Error: something else')).toBeNull();
    // The last report wins: validation ran after a successful Astro.
    expect(stepFailureCode(marker({ step: 'astro', outcome: 'timeout' }) + '\n' + marker({ step: 'validation', outcome: 'killed' }))).toBe('build_validation_killed');
  });

  it('reports the renderer timeout code from a failed step and keeps the generic fallback', async () => {
    const signal = new AbortController().signal, options = { cwd: process.cwd(), env: { PATH: process.env.PATH }, timeout: 10000, signal };
    const report = JSON.stringify({ step: 'astro', outcome: 'timeout', elapsed_ms: 1, limit_ms: 1 });
    const timedOut = await runStep(process.execPath, ['-e', `console.error('TYPEROLL_BUILD_FAILURE ' + ${JSON.stringify(report)}); process.exit(1)`], options).catch(error => error);
    expect(timedOut.message).toBe('build_render_timeout');
    const oom = await runStep(process.execPath, ['-e', "console.error('FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory'); process.exit(134)"], options).catch(error => error);
    expect(oom.message).toBe('build_out_of_memory');
    const plain = await runStep(process.execPath, ['-e', "console.error('Error: nope'); process.exit(1)"], options).catch(error => error);
    expect(plain.message).toBe('build_process_exit_1');
  });

  it('keeps the new codes through sanitizing and gives each a readable message', () => {
    for (const code of ['build_render_timeout', 'build_render_killed', 'build_render_out_of_memory', 'build_validation_timeout', 'build_validation_out_of_memory', 'build_out_of_memory'])
      expect(artifactFailureCode(code)).toBe(code);
    expect(buildFailureMessage('rendering_build_render_timeout')).toMatch(/^The build failed while rendering the static pages: rendering the pages did not finish within the time this build run had left\. .*local build agent.*\(rendering_build_render_timeout\)$/);
    expect(buildFailureMessage('rendering_build_render_killed')).toMatch(/SIGKILL/);
    expect(buildFailureMessage('rendering_build_validation_timeout')).toMatch(/checking the built pages did not finish/);
    expect(buildFailureMessage('rendering_build_render_out_of_memory')).toMatch(/ran out of memory/);
    expect(buildFailureMessage('rendering_build_process_exit_1')).toMatch(/the step exited with code 1/);
  });
});

describe('budget arithmetic', () => {
  it('ends a provider run at its limit counted from before the process started', () => {
    expect(RUN_LIMITS.cloudflare.run_limit_ms).toBe(20 * minute);
    expect(runSafeEnd(RUN_LIMITS.cloudflare, 1_000_000)).toBe(1_000_000 - RUN_LIMITS.cloudflare.startup_ms + 20 * minute);
    expect(runSafeEnd(RUN_LIMITS.github, 0)).toBe(12 * minute);
    expect(runSafeEnd(RUN_LIMITS.agent, 0)).toBe(Infinity);
  });

  it('gives the render step the time before the earlier end, keeping the artifact reserve', () => {
    const now = 0;
    expect(renderStepBudget({ now, deadline: 45 * minute, runEnd: 19 * minute })).toEqual({ render_deadline: 19 * minute - ARTIFACT_RESERVE_MS, timeout_ms: 16 * minute + RENDER_STEP_GRACE_MS });
    expect(renderStepBudget({ now, deadline: 10 * minute, runEnd: Infinity }).render_deadline).toBe(7 * minute);
    // Nearly out of time: the renderer still gets a short window and reports its own timeout.
    expect(renderStepBudget({ now, deadline: 45 * minute, runEnd: minute }).render_deadline).toBe(30_000);
  });

  it('trusts a measured rate only from a full render of about as many routes', () => {
    expect(measuredRenderRate({ media: { rendering_ms: 656_320 } }, { total: 2051, mode: 'full' })).toEqual({ ms_per_page: 320, mode: 'full', routes: 2051 });
    expect(measuredRenderRate({ media: { rendering_ms: 0 } }, { total: 2051 })).toBeNull();
    expect(measuredRenderRate(undefined, { total: 1 })).toBeNull();
    expect(renderRate(null)).toEqual({ ms_per_page: DEFAULT_RENDER_MS_PER_PAGE, source: 'default' });
    // A full render of at least 80 % of the routes: as measured, scaled up when the site grew.
    expect(renderRate({ ms_per_page: 320, mode: 'full', routes: 2051 }, { pages: 2051 })).toEqual({ ms_per_page: 320, source: 'measured' });
    expect(renderRate({ ms_per_page: 320, mode: 'full', routes: 1700 }, { pages: 2000 })).toEqual({ ms_per_page: Math.ceil(320 * 2000 / 1700), source: 'measured' });
    expect(renderRate({ ms_per_page: 320, mode: 'full', routes: 2500 }, { pages: 2000 })).toEqual({ ms_per_page: 320, source: 'measured' });
    // A much smaller site, or no route count (an older coordinator): never below the default.
    expect(renderRate({ ms_per_page: 335, mode: 'full', routes: 900 }, { pages: 2043 })).toEqual({ ms_per_page: DEFAULT_RENDER_MS_PER_PAGE, source: 'measured_smaller' });
    expect(renderRate({ ms_per_page: 335, mode: 'full' }, { pages: 2043 })).toEqual({ ms_per_page: DEFAULT_RENDER_MS_PER_PAGE, source: 'measured_smaller' });
    expect(renderRate({ ms_per_page: 900, mode: 'full', routes: 100 }, { pages: 2043 })).toEqual({ ms_per_page: 900, source: 'measured_smaller' });
    // A partial render reused cached pages: never below the default, with or without a cache now.
    expect(renderRate({ ms_per_page: 30, mode: 'partial', routes: 2051 }, { pages: 2051 })).toEqual({ ms_per_page: DEFAULT_RENDER_MS_PER_PAGE, source: 'measured_partial' });
    // The coordinator's floor after a render ran out of time.
    expect(renderRate({ ms_per_page: 670, mode: 'full', after_timeout: true }, { pages: 2043 })).toEqual({ ms_per_page: 670, source: 'render_timeout' });
    expect(claimedRenderRate({ ms_per_page: 320, mode: 'full' })).toEqual({ ms_per_page: 320, mode: 'full' });
    expect(claimedRenderRate({ ms_per_page: 320, mode: 'full', routes: 2051, after_timeout: true })).toEqual({ ms_per_page: 320, mode: 'full', routes: 2051, after_timeout: true });
    expect(claimedRenderRate({ ms_per_page: 320, routes: -1, after_timeout: 'yes' })).toEqual({ ms_per_page: 320, mode: 'full' });
    expect(claimedRenderRate({ ms_per_page: -1 })).toBeNull();
  });

  it('renders in one run, in portions, in a fresh run or anyway, with a margin over the estimate', () => {
    const rate = { ms_per_page: 400, source: 'default' }, limit = RUN_LIMITS.cloudflare, base = { rate, now: 0, deadline: 45 * minute, limit };
    expect(planRender({ ...base, pages: 100, runEnd: 18 * minute })).toMatchObject({ decision: 'render', estimate_ms: 40_000, portion: null, margin: RENDER_ESTIMATE_MARGIN,
      required_ms: 50_000 + postRenderReserveMs(100) });
    // The 2,051-page site with 13 minutes left in its run: a portion now, sized with the margin, the rest later.
    const batch = planRender({ ...base, pages: 2051, runEnd: 13 * minute, portions: true });
    expect(batch.decision).toBe('batch');
    expect(batch.portion).toBe(Math.floor((10 * minute - postRenderReserveMs(2051)) / (400 * RENDER_ESTIMATE_MARGIN)));
    // The same site with a renderer that cannot render portions: a fresh run has more time.
    expect(planRender({ ...base, pages: 1200, runEnd: 10 * minute })).toMatchObject({ decision: 'checkpoint' });
    // Too little time for a worthwhile portion: a fresh run renders.
    expect(planRender({ ...base, pages: 2051, runEnd: 3 * minute + 5_000, portions: true })).toMatchObject({ decision: 'checkpoint' });
    // Nothing fits: warn and render anyway.
    const over = planRender({ ...base, pages: 5000, runEnd: 13 * minute });
    expect(over.decision).toBe('over_budget');
    expect(renderBudgetWarning(over, limit)).toMatch(/^TYPEROLL_BUILD_BUDGET warning: rendering 5000 pages is estimated at 33\.3 min/);
    // A batched publication continues with portions from its remaining routes.
    expect(planRender({ ...base, pages: 2051, remaining: 40, runEnd: 18 * minute, portions: true, batched: true })).toMatchObject({ decision: 'batch', remaining: 40, estimate_ms: 16_000 });
    expect(planRender({ ...base, pages: 10, remaining: 10, runEnd: 30_000, portions: true, batched: true }).portion).toBe(MIN_RENDER_PORTION);
    // A local agent has only the step deadline.
    expect(planRender({ ...base, pages: 5000, deadline: 90 * minute, runEnd: Infinity, limit: RUN_LIMITS.agent })).toMatchObject({ decision: 'render', fresh_run_ms: expect.any(Number) });
  });

  it('does not render in one run when the estimate fits only without the margin', () => {
    // Just under the time left: the estimate alone (700 s of 769 s) would have said `render`.
    const base = { pages: 2000, rate: { ms_per_page: 350, source: 'measured' }, now: 0, deadline: 6 * 60 * minute, runEnd: 769_000 + ARTIFACT_RESERVE_MS, limit: RUN_LIMITS.cloudflare };
    const plan = planRender({ ...base, portions: true });
    expect(plan).toMatchObject({ estimate_ms: 700_000, available_ms: 769_000, decision: 'batch' });
    expect(plan.required_ms).toBe(875_000 + postRenderReserveMs(2000));
    // The portion leaves Astro its time with the margin: portion × rate × margin ≤ available − post-render reserve.
    expect(plan.portion! * 350 * RENDER_ESTIMATE_MARGIN).toBeLessThanOrEqual(769_000 - postRenderReserveMs(2000));
    // With the margin it fits.
    expect(planRender({ ...base, pages: 1000 })).toMatchObject({ decision: 'render' });
  });

  it('batches the incident build instead of rendering it in one run', () => {
    // Workers Builds; the executor started at 0, rendering started 191 s later with 769 s left before the artifact reserve.
    const limit = RUN_LIMITS.cloudflare, runEnd = runSafeEnd(limit, 0), base = { pages: 2043, now: 191_000, deadline: 6 * 60 * minute, runEnd, limit, freshOverheadMs: 191_000, portions: true };
    // The coordinator of 0.3.130 sent the rate a smaller build measured, without its routes.
    const plan = planRender({ ...base, rate: renderRate({ ms_per_page: 335, mode: 'full' }, { pages: 2043 }) });
    expect(plan).toMatchObject({ ms_per_page: 400, rate_source: 'measured_smaller', estimate_ms: 817_200, available_ms: 769_000, decision: 'batch', portion: 1172 });
    // Even trusting 335 ms a page, the margin makes it a portion.
    expect(planRender({ ...base, rate: renderRate({ ms_per_page: 335, mode: 'full', routes: 2043 }, { pages: 2043 }) })).toMatchObject({ estimate_ms: 684_405, decision: 'batch', portion: 1400 });
    // The next run renders the remaining 871 routes in one portion and completes.
    expect(planRender({ ...base, remaining: 871, batched: true, rate: { ms_per_page: 400, source: 'measured_smaller' } }).portion).toBeGreaterThanOrEqual(871);
    // After a render ran out of time the coordinator's floor halves the portion.
    expect(planRender({ ...base, batched: true, rate: renderRate({ ms_per_page: 670, mode: 'full', after_timeout: true }) })).toMatchObject({ decision: 'batch', portion: 700 });
  });

  it('goes on in the same run at the rate it just measured, until the time is up', () => {
    const limit = RUN_LIMITS.cloudflare, runEnd = runSafeEnd(limit, 0), base = { pages: 2017, deadline: 6 * 60 * minute, runEnd, limit };
    // 1,509 pages took 3 minutes: the other 508 fit the same run.
    const next = planNextPortion({ ...base, remaining: 508, rendered: 1509, elapsedMs: 181_000, now: 5 * minute })!;
    expect(next).toMatchObject({ ms_per_page: 120, rate_source: 'this_run', decision: 'batch', remaining: 508 });
    expect(next.portion).toBeGreaterThanOrEqual(508);
    // A slow day: the rest does not fit, but a worthwhile part does.
    const slow = planNextPortion({ ...base, remaining: 1000, rendered: 400, elapsedMs: 400 * 900, now: 8 * minute })!;
    expect(slow.portion).toBeGreaterThanOrEqual(MIN_CONTINUED_PORTION);
    expect(slow.portion).toBeLessThan(1000);
    // Too little time for either: the next run takes over.
    expect(planNextPortion({ ...base, remaining: 1000, rendered: 400, elapsedMs: 400 * 900, now: 13 * minute })).toBeNull();
    // A few last pages continue even when they are fewer than a worthwhile portion.
    expect(planNextPortion({ ...base, remaining: 30, rendered: 400, elapsedMs: 400 * 900, now: 10 * minute })).not.toBeNull();
    expect(planNextPortion({ ...base, remaining: 30, rendered: 0, elapsedMs: 1000, now: 0 })).toBeNull();
    // A local agent has only the step's deadline.
    expect(planNextPortion({ ...base, deadline: 45 * minute, runEnd: Infinity, limit: RUN_LIMITS.agent, remaining: 508, rendered: 1509, elapsedMs: 181_000, now: 5 * minute })).not.toBeNull();
  });

  it('estimates what a fresh run spends before rendering', () => {
    expect(freshRunOverheadMs()).toEqual({ ms: FRESH_RUN_OVERHEAD_MS, source: 'default' });
    expect(freshRunOverheadMs({ mediaTotal: 1680 })).toEqual({ ms: FRESH_RUN_OVERHEAD_MS + 1680 * MEDIA_MATERIALIZATION_MS, source: 'media_estimate' });
    expect(freshRunOverheadMs({ mediaTotal: 10, measuredMs: 250_000 })).toEqual({ ms: 250_000, source: 'measured' });
    expect(freshRunOverheadMs({ mediaTotal: 1680, measuredMs: 60_000 }).source).toBe('media_estimate');
    expect(measuredPreRenderMs({ phases: { source: 5_000, sandbox: 10_000, dependencies: 40_000, media: 400_000, extension_assets: 1_000, rendering: 600_000 }, media: { materialization_ms: 120_000 } })).toBe(176_000);
    expect(measuredPreRenderMs({ phases: {} })).toBeNull();
    expect(measuredPreRenderMs(undefined)).toBeNull();
  });

  it('describes the budget before a build', () => {
    expect(buildTimeBudget({ provider: 'cloudflare', pages: 100 })).toMatchObject({ run_limit_ms: 20 * minute, page_count: 100, fits: true, runs: 1, estimated_render_ms: 40_000 });
    const large = buildTimeBudget({ provider: 'cloudflare', pages: 5000, rate: { ms_per_page: 320, source: 'measured' } });
    expect(large).toMatchObject({ fits: false, rate_source: 'measured', estimated_render_ms: 1_600_000 });
    expect(large.runs).toBeGreaterThan(1);
    expect(large.message).toMatch(/in portions and saves each one\. .* about \d+ runs at this rate/);
    expect(buildTimeBudget({ provider: 'agent', pages: 5000 })).toMatchObject({ run_limit_ms: null, fits: true });
    expect(buildTimeBudget({ provider: 'github', pages: null })).toMatchObject({ run_limit_ms: 15 * minute, fits: null, estimated_render_ms: null });
  });

  it('does not say the incident build fits one run before publishing', () => {
    const rate = renderRate({ ms_per_page: 335, mode: 'full' }, { pages: 2043 });
    const budget = buildTimeBudget({ provider: 'cloudflare', pages: 2043, rate, mediaTotal: 1680 });
    // Prepared media still costs every run time before rendering: 20 − 1 − (2 + 1680 × 50 ms) − 3 minutes.
    expect(budget).toMatchObject({ fits: false, runs: 2, pre_render_ms: 204_000, pre_render_source: 'media_estimate', render_limit_ms: 756_000, estimated_render_ms: 817_200,
      required_render_ms: Math.ceil(817_200 * RENDER_ESTIMATE_MARGIN) + postRenderReserveMs(2043) });
    expect(budget.message).not.toMatch(/fits one run/);
    expect(budget.message).toMatch(/about 2 runs at this rate/);
    expect(budget.message).toMatch(/copies the 1680 prepared files/);
    // Even at the rate the smaller build measured, it does not fit with the margin.
    expect(buildTimeBudget({ provider: 'cloudflare', pages: 2043, rate: { ms_per_page: 335, source: 'measured' }, mediaTotal: 1680 }).fits).toBe(false);
    // The last measured preparation counts when it was longer.
    expect(buildTimeBudget({ provider: 'cloudflare', pages: 100, preRenderMs: 300_000 })).toMatchObject({ pre_render_ms: 300_000, pre_render_source: 'measured', render_limit_ms: 11 * minute, fits: true });
  });

  it('counts frozen pages inline and in per-record files', () => {
    expect(publicationPageCount(JSON.stringify({ content_files: { pages: ['content/pages/a.json', 'content/pages/b.json'] } }))).toBe(2);
    expect(publicationPageCount(JSON.stringify({ pages: [{ id: 'a' }] }))).toBe(1);
    expect(publicationPageCount('{')).toBe(0);
  });

  it('ships the budget with every engine and declares render checkpoints', () => {
    expect(cloudflareBuildFiles('', '', '')['build-budget.mjs']).toContain('export function planRender');
    expect(githubBuildFiles('', '', '')['build-budget.mjs']).toContain('export function planRender');
    expect(githubBuildFiles('', '', '')['github-runner.mjs']).toContain('RUN_LIMITS.github');
    expect(CLAIM_CAPABILITIES).toMatchObject({ protocol: 1, render_checkpoint: true });
  });
});

describe('rendering in portions', () => {
  const first = { portion: 1500, decision: 'batch' };
  /** A renderer that renders `portion` routes of `total` and keeps them in its local cache. */
  function run(total: number, options: Record<string, any> = {}) {
    let rendered = 0, clock = 0;
    const calls: string[] = [], bodies: any[] = [];
    const io = {
      render: async (portion: number | null) => { const count = Math.min(portion ?? Infinity, total - rendered); rendered += count; clock += count * 100; calls.push(`render ${count}`); io.last = count; },
      last: 0,
      readResult: async () => ({ rendered: io.last, deferred: total - rendered, routes: total }),
      readCache: async (): Promise<Buffer | null> => Buffer.from(`cache ${rendered}`),
      upload: async (_bytes: Buffer, digest: string) => { calls.push('upload'); expect(digest).toBe(sha256(`cache ${rendered}`)); },
      checkpoint: async (body: any): Promise<any> => { calls.push(body.mode); bodies.push(body); return body.mode === 'saved' ? { saved: true } : { batching: true }; },
      planNext: (() => ({ portion: 300, decision: 'batch' })) as any, log: () => {}, now: () => clock, setStage: (stage: string) => calls.push(stage),
    };
    Object.assign(io, options);
    return { io, calls, bodies };
  }

  it('saves each portion and finishes in the same run when time allows', async () => {
    const { io, calls, bodies } = run(2000);
    expect(await renderPortions(first, io)).toBeNull();
    expect(calls).toEqual(['render 1500', 'artifact', 'upload', 'saved', 'rendering', 'render 300', 'artifact', 'upload', 'saved', 'rendering', 'render 200']);
    expect(bodies[0]).toEqual({ mode: 'saved', cache_sha256: sha256('cache 1500'), rendered: 1500, remaining: 500, routes: 2000, plan: { portion: 300, decision: 'batch' } });
  });

  it('gives the planner what this portion measured', async () => {
    const planNext = vi.fn(() => null);
    await renderPortions(first, run(2000, { planNext }).io);
    expect(planNext).toHaveBeenCalledWith({ rendered: 1500, deferred: 500, routes: 2000 }, 150_000);
  });

  it('hands over to the next run when time is up, or the coordinator cannot save while a run goes on', async () => {
    for (const planNext of [() => null, null]) {
      const { io, calls } = run(2000, { planNext });
      expect(await renderPortions(first, io)).toMatchObject({ rendered: 1500, remaining: 500, answer: { batching: true } });
      expect(calls).toEqual(['render 1500', 'artifact', 'upload', 'portion']);
    }
    const refused = run(2000, { checkpoint: async (body: any) => { refused.calls.push(body.mode); return body.mode === 'saved' ? { saved: false } : { batching: false }; } });
    expect(await renderPortions(first, refused.io)).toMatchObject({ answer: { batching: false } });
    expect(refused.calls).toEqual(['render 1500', 'artifact', 'upload', 'saved', 'portion']);
  });

  it('never goes on without progress or without a cache to go on from', async () => {
    const stuck = run(2000, { remaining: 500 });
    expect(await renderPortions(first, stuck.io)).toMatchObject({ remaining: 500 });
    expect(stuck.calls).not.toContain('saved');
    const large = run(2000, { readCache: async () => null });
    expect(await renderPortions(first, large.io)).toMatchObject({ cache_sha256: null });
    expect(large.calls).toEqual(['render 1500', 'artifact', 'portion']);
  });

  it('goes on when a portion could not be saved, but a failed handover fails the run', async () => {
    const offline = run(2000, { upload: async () => { throw Error('HTTP 503'); } });
    expect(await renderPortions(first, offline.io)).toBeNull();
    expect(offline.calls).not.toContain('portion');
    await expect(renderPortions(first, run(2000, { planNext: null, upload: async () => { throw Error('HTTP 503'); } }).io)).rejects.toThrow('HTTP 503');
  });
});
