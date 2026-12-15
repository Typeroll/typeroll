import { describe, expect, it } from 'vitest';
import { RUN_LIMITS, ARTIFACT_RESERVE_MS, DEFAULT_RENDER_MS_PER_PAGE, MIN_RENDER_PORTION, RENDER_STEP_GRACE_MS, runSafeEnd, renderStepBudget, measuredRenderRate, renderRate,
  planRender, postRenderReserveMs, buildTimeBudget } from '../../lib/builds/build-budget.mjs';
import { runStep, stepFailureCode, publicationPageCount, claimedRenderRate, renderBudgetWarning, artifactFailureCode, CLAIM_CAPABILITIES } from '../../lib/builds/executor.mjs';
import { buildFailureMessage } from '../../lib/builds/failure-message';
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

  it('plans from the measured rate, discounting partial renders without a cache', () => {
    expect(measuredRenderRate({ media: { rendering_ms: 656_320 } }, { total: 2051, mode: 'full' })).toEqual({ ms_per_page: 320, mode: 'full' });
    expect(measuredRenderRate({ media: { rendering_ms: 0 } }, { total: 2051 })).toBeNull();
    expect(measuredRenderRate(undefined, { total: 1 })).toBeNull();
    expect(renderRate(null)).toEqual({ ms_per_page: DEFAULT_RENDER_MS_PER_PAGE, source: 'default' });
    expect(renderRate({ ms_per_page: 320, mode: 'full' })).toEqual({ ms_per_page: 320, source: 'measured' });
    expect(renderRate({ ms_per_page: 30, mode: 'partial' })).toEqual({ ms_per_page: DEFAULT_RENDER_MS_PER_PAGE, source: 'measured_partial' });
    expect(renderRate({ ms_per_page: 30, mode: 'partial' }, { cacheAvailable: true })).toEqual({ ms_per_page: 30, source: 'measured' });
    expect(claimedRenderRate({ ms_per_page: 320, mode: 'full' })).toEqual({ ms_per_page: 320, mode: 'full' });
    expect(claimedRenderRate({ ms_per_page: -1 })).toBeNull();
  });

  it('renders in one run, in portions, in a fresh run or anyway', () => {
    const rate = { ms_per_page: 400, source: 'default' }, limit = RUN_LIMITS.cloudflare, base = { rate, now: 0, deadline: 45 * minute, limit };
    expect(planRender({ ...base, pages: 100, runEnd: 18 * minute })).toMatchObject({ decision: 'render', estimate_ms: 40_000, portion: null });
    // The 2,051-page site with 13 minutes left in its run: a portion now, the rest later.
    const batch = planRender({ ...base, pages: 2051, runEnd: 13 * minute, portions: true });
    expect(batch.decision).toBe('batch');
    expect(batch.portion).toBe(Math.floor((10 * minute - postRenderReserveMs(2051)) / 400));
    // The same site with a renderer that cannot render portions: a fresh run has more time.
    expect(planRender({ ...base, pages: 2051, runEnd: 13 * minute })).toMatchObject({ decision: 'checkpoint' });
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
    expect(planRender({ ...base, pages: 5000, runEnd: Infinity, limit: RUN_LIMITS.agent })).toMatchObject({ decision: 'render', fresh_run_ms: expect.any(Number) });
  });

  it('describes the budget before a build', () => {
    expect(buildTimeBudget({ provider: 'cloudflare', pages: 100 })).toMatchObject({ run_limit_ms: 20 * minute, page_count: 100, fits: true, runs: 1, estimated_render_ms: 40_000 });
    const large = buildTimeBudget({ provider: 'cloudflare', pages: 5000, rate: { ms_per_page: 320, source: 'measured' } });
    expect(large).toMatchObject({ fits: false, rate_source: 'measured', estimated_render_ms: 1_600_000 });
    expect(large.runs).toBeGreaterThan(1);
    expect(large.message).toMatch(/split over about \d+ runs/);
    expect(buildTimeBudget({ provider: 'agent', pages: 5000 })).toMatchObject({ run_limit_ms: null, fits: true });
    expect(buildTimeBudget({ provider: 'github', pages: null })).toMatchObject({ run_limit_ms: 15 * minute, fits: null, estimated_render_ms: null });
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
