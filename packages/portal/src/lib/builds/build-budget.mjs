/**
 * How much time a build run has, and whether rendering fits in it.
 *
 * A build step runs inside a provider run with a hard time limit. The
 * renderer used to have fixed limits of its own (Astro 10 minutes, the render
 * step 12 minutes) that knew nothing of that limit: a large site was stopped
 * either by Astro's limit, reported only as "exit 1", or by the provider,
 * which leaves no result at all. The executor now gives rendering the time
 * that is left before the earlier of the step's deadline and the provider
 * run's end, keeps a reserve for handing over the artifact, and before
 * rendering checks whether the pages are likely to fit at all.
 *
 * This file runs on build engines (copied next to executor.mjs) and in the
 * portal. It has no imports.
 */

/**
 * Provider run limits. `startup_ms` is how long the provider usually works
 * before the executor process starts (clone, setup), which counts against its
 * limit too.
 *
 * - Cloudflare Workers Builds stops every build after 20 minutes, on the Free
 *   and Paid plans: https://developers.cloudflare.com/workers/ci-cd/builds/limits-and-pricing/
 * - The generated GitHub Actions workflow sets `timeout-minutes: 15` and runs
 *   checkout, Node.js setup, the uploader install and the sandbox preparation
 *   before the executor starts (github-source.ts).
 * - A local build agent has no provider limit; only the step's deadline applies.
 */
export const RUN_LIMITS = Object.freeze({
  cloudflare: Object.freeze({ provider: 'cloudflare', run_limit_ms: 20 * 60_000, startup_ms: 60_000 }),
  github: Object.freeze({ provider: 'github', run_limit_ms: 15 * 60_000, startup_ms: 3 * 60_000 }),
  agent: Object.freeze({ provider: 'agent', run_limit_ms: null, startup_ms: 0 }),
});

/**
 * Rendering time per page when no earlier publication of the site measured
 * one: the whole render step (Astro, postprocessing, share images and the
 * publication validation) divided by its pages. Measured builds of large
 * sites took about 320 ms per page; the default is above that on purpose.
 */
export const DEFAULT_RENDER_MS_PER_PAGE = 400;
/** Kept after rendering for reading the output, the static upload and completing the step. */
export const ARTIFACT_RESERVE_MS = 3 * 60_000;
/**
 * What a fresh run spends before rendering when its media is already prepared
 * (dependencies, sandbox, media materialization), when nothing measured it.
 */
export const FRESH_RUN_OVERHEAD_MS = 2 * 60_000;
/** A render step always gets at least this long, even when the run is nearly over. */
export const MIN_RENDER_STEP_MS = 30_000;
/** The render step outlives the renderer's own deadline by this much, so the renderer reports its own timeout. */
export const RENDER_STEP_GRACE_MS = 30_000;
/** The environment variable carrying the absolute render deadline (epoch milliseconds) to the renderer. */
export const RENDER_DEADLINE_ENV = 'TYPEROLL_BUILD_RENDER_DEADLINE';

const positive = value => typeof value === 'number' && Number.isFinite(value) && value > 0;

/** When the provider run ends at the latest, or Infinity without a provider limit. */
export function runSafeEnd(limit, processStartedAt) {
  if (!limit || !positive(limit.run_limit_ms) || !Number.isFinite(processStartedAt)) return Infinity;
  return processStartedAt - (limit.startup_ms ?? 0) + limit.run_limit_ms;
}

/**
 * The render step's limits: the absolute moment rendering must be done by,
 * handed to the renderer, and the step's own timeout, slightly later.
 */
export function renderStepBudget({ now, deadline, runEnd, reserveMs = ARTIFACT_RESERVE_MS }) {
  const end = Math.min(Number.isFinite(deadline) ? deadline : Infinity, runEnd ?? Infinity);
  const renderDeadline = Number.isFinite(end) ? Math.max(now + MIN_RENDER_STEP_MS, end - reserveMs) : null;
  return { render_deadline: renderDeadline, timeout_ms: renderDeadline === null ? null : renderDeadline - now + RENDER_STEP_GRACE_MS };
}

/**
 * The rendering rate an earlier completed build measured: its whole render
 * step divided by its routes. Null when the reports do not have both.
 */
export function measuredRenderRate(buildReport, renderReport) {
  const ms = buildReport?.media?.rendering_ms, total = renderReport?.total;
  if (!Number.isSafeInteger(ms) || ms <= 0 || !Number.isSafeInteger(total) || total <= 0) return null;
  const perPage = Math.ceil(ms / total);
  if (perPage > 60_000) return null;
  return { ms_per_page: perPage, mode: renderReport.mode === 'partial' ? 'partial' : 'full' };
}

/**
 * The rate to plan with. A measurement from a partial render (unchanged pages
 * reused from the render cache) says little about a build without that cache,
 * so it is used as it is only when this build has a render cache; otherwise
 * the default is the floor.
 */
export function renderRate(measured, { cacheAvailable = false } = {}) {
  const value = measured && positive(measured.ms_per_page) && measured.ms_per_page <= 60_000 ? measured : null;
  if (!value) return { ms_per_page: DEFAULT_RENDER_MS_PER_PAGE, source: 'default' };
  if (value.mode === 'partial' && !cacheAvailable) return { ms_per_page: Math.max(value.ms_per_page, DEFAULT_RENDER_MS_PER_PAGE), source: 'measured_partial' };
  return { ms_per_page: Math.ceil(value.ms_per_page), source: 'measured' };
}

/** A batched run renders at least this many routes; less is not worth a run. */
export const MIN_RENDER_PORTION = 25;

/**
 * What follows Astro in the renderer (postprocessing, share images, the
 * publication validation): about a minute plus 60 ms a page, at most 8
 * minutes. The frozen renderer (build.mjs) keeps the same reserve.
 */
export const postRenderReserveMs = pages => Math.min(8 * 60_000, 60_000 + Math.max(0, pages) * 60);

/**
 * Whether to render now, render a portion, continue in a fresh provider run,
 * or render anyway.
 *
 * - `render`: the estimate fits the time left in this run.
 * - `batch`: it does not, and the frozen renderer can render a portion of the
 *   routes and save them in the render cache as a checkpoint
 *   (`portions`). `portion` routes fit this run with room for the work after
 *   rendering if they turn out to be the last ones. A publication that is
 *   already batched (`batched`) always continues this way: the renderer
 *   completes the publication as soon as the rest fits its portion.
 * - `checkpoint`: too little time is left in this run, but a fresh run, which
 *   starts rendering right after its (shorter) preparation because media is
 *   done, would fit the estimate or a worthwhile portion.
 * - `over_budget`: nothing fits. The estimate alone never fails a build: the
 *   caller logs a warning and renders.
 *
 * `remaining` (routes left after earlier portions) replaces `pages` for the
 * estimate when known. `freshOverheadMs` is what a fresh run would spend
 * before rendering.
 */
export function planRender({ pages, remaining = null, rate, now, deadline, runEnd, limit, portions = false, batched = false,
  freshOverheadMs = FRESH_RUN_OVERHEAD_MS, reserveMs = ARTIFACT_RESERVE_MS }) {
  const count = Number.isSafeInteger(pages) && pages > 0 ? pages : 0;
  const left = Number.isSafeInteger(remaining) && remaining >= 0 ? remaining : count;
  const msPerPage = positive(rate?.ms_per_page) ? Math.ceil(rate.ms_per_page) : DEFAULT_RENDER_MS_PER_PAGE;
  const estimate = left * msPerPage;
  const finiteDeadline = Number.isFinite(deadline) ? deadline : Infinity;
  const available = Math.min(finiteDeadline, runEnd ?? Infinity) - reserveMs - now;
  const overhead = Math.max(0, freshOverheadMs);
  const freshByLimit = limit && positive(limit.run_limit_ms) ? limit.run_limit_ms - (limit.startup_ms ?? 0) - overhead - reserveMs : Infinity;
  // A fresh run keeps this step's deadline (the queue adds back only the time it waits).
  const fresh = Math.min(freshByLimit, finiteDeadline - now - overhead - reserveMs);
  const portionIn = ms => Number.isFinite(ms) ? Math.floor((ms - postRenderReserveMs(count)) / msPerPage) : Infinity;
  let decision, portion = null;
  if (portions && batched) { decision = 'batch'; portion = Math.max(MIN_RENDER_PORTION, portionIn(available)); }
  else if (estimate <= available) decision = 'render';
  else if (portions && portionIn(available) >= MIN_RENDER_PORTION) { decision = 'batch'; portion = portionIn(available); }
  else if (portions ? portionIn(fresh) >= MIN_RENDER_PORTION : estimate <= fresh) decision = 'checkpoint';
  else decision = 'over_budget';
  if (portion !== null && !Number.isFinite(portion)) portion = null;
  const finite = value => Number.isFinite(value) ? Math.max(0, Math.round(value)) : null;
  return { pages: count, remaining: left, ms_per_page: msPerPage, rate_source: rate?.source ?? 'default', estimate_ms: estimate,
    available_ms: finite(available), fresh_run_ms: finite(fresh), decision, portion };
}

const minutes = ms => Math.max(1, Math.round(ms / 60_000));

/**
 * The time budget a publication would build in, for a dry run, the
 * publication plan and progress: the provider's run limit, the pages, the
 * estimated rendering time, whether it fits one run and otherwise about how
 * many runs batched rendering takes. Read-only; it never blocks a publication.
 */
export function buildTimeBudget({ provider, pages = null, rate = null, mediaTotal = 0 }) {
  const limit = RUN_LIMITS[provider] ?? RUN_LIMITS.cloudflare;
  const count = Number.isSafeInteger(pages) && pages >= 0 ? pages : null;
  const used = rate && positive(rate.ms_per_page) ? rate : { ms_per_page: DEFAULT_RENDER_MS_PER_PAGE, source: 'default' };
  const estimate = count === null ? null : count * Math.ceil(used.ms_per_page);
  const renderLimit = limit.run_limit_ms === null ? null : limit.run_limit_ms - limit.startup_ms - FRESH_RUN_OVERHEAD_MS - ARTIFACT_RESERVE_MS;
  const fits = estimate === null ? null : renderLimit === null ? true : estimate <= renderLimit;
  // Each run renders what fits after keeping room for the work that follows rendering.
  const perRun = renderLimit === null || count === null ? null : Math.max(1, renderLimit - postRenderReserveMs(count));
  const runs = fits === false && perRun ? Math.ceil(estimate / perRun) : fits ? 1 : null;
  const where = provider === 'github' ? 'A GitHub Actions build run' : provider === 'agent' ? 'A local build agent' : 'A Cloudflare Workers Builds run';
  const runText = limit.run_limit_ms === null ? `${where} has no provider time limit; only the step's deadline applies.` : `${where} stops after ${minutes(limit.run_limit_ms)} minutes.`;
  const media = mediaTotal > 0 ? ' Images are prepared in separate runs that save their progress, so media does not count against rendering.' : '';
  let message;
  if (estimate === null) message = `${runText} The page count is not known yet, so rendering time was not estimated.${media}`;
  else if (fits) message = `${runText} Rendering ${count} pages takes about ${minutes(estimate)} minutes, which fits one run.${media}`;
  else message = `${runText} Rendering ${count} pages takes about ${minutes(estimate)} minutes, more than the about ${minutes(Math.max(0, renderLimit))} minutes one run leaves for rendering, so it is split over about ${runs} runs that each save the pages they rendered. This needs a build engine from Core 0.3.130 or later; an older engine renders in one run and may stop at the time limit. A local build agent has no such limit.${media}`;
  return { provider: limit.provider, run_limit_ms: limit.run_limit_ms, page_count: count, ms_per_page: Math.ceil(used.ms_per_page), rate_source: used.source ?? 'default',
    estimated_render_ms: estimate, render_limit_ms: renderLimit, fits, runs, message };
}
