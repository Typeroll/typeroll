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
 * Prepared media still has to be copied into every run before rendering:
 * `freshRunOverheadMs` adds MEDIA_MATERIALIZATION_MS a file to this.
 */
export const FRESH_RUN_OVERHEAD_MS = 2 * 60_000;
/**
 * Materializing one prepared media file in a fresh run. A Workers Builds run
 * of a 2,043-page site with about 1,700 prepared images started rendering
 * about 3.2 minutes after the executor started, not 2.
 */
export const MEDIA_MATERIALIZATION_MS = 50;
/**
 * Rendering everything in one run must fit with this margin over the
 * estimate. A run that renders too much loses the whole run (up to 20
 * minutes); one more portion costs only a fresh run's preparation. A
 * Workers Builds run whose estimate (2,043 pages at a measured 335 ms) was
 * 11 % below the time it had left still ran out of time at the last routes.
 */
export const RENDER_ESTIMATE_MARGIN = 1.25;
/** A measured rate is trusted as it is only when it measured a full render of at least this share of the routes being built now. */
export const TRUSTED_MEASUREMENT_SHARE = 0.8;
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
 * step divided by its routes, with the number of routes it rendered or
 * reused (`routes`). Null when the reports do not have both.
 */
export function measuredRenderRate(buildReport, renderReport) {
  const ms = buildReport?.media?.rendering_ms, total = renderReport?.total;
  if (!Number.isSafeInteger(ms) || ms <= 0 || !Number.isSafeInteger(total) || total <= 0) return null;
  const perPage = Math.ceil(ms / total);
  if (perPage > 60_000) return null;
  return { ms_per_page: perPage, mode: renderReport.mode === 'partial' ? 'partial' : 'full', routes: total };
}

/**
 * The rate to plan with.
 *
 * A measured rate is used as it is only when it measured a full render of at
 * least TRUSTED_MEASUREMENT_SHARE of the pages built now. Per-page cost grows
 * with the site (listing pages list more records, every page links more), so
 * a trusted rate is scaled up by pages / measured routes when the site grew.
 * Any other measurement (a partial render that reused cached pages, a much
 * smaller site, or a measurement without a route count) is never below the
 * default: `max(measured, DEFAULT_RENDER_MS_PER_PAGE)`. Overestimating costs
 * at most one more portion; a portion only limits the routes that changed.
 *
 * `after_timeout` marks the rate a coordinator sends after a render ran out of
 * time (twice the rate that run planned with): it is a floor, never lowered.
 */
export function renderRate(measured, { pages = null } = {}) {
  const value = measured && positive(measured.ms_per_page) && measured.ms_per_page <= 60_000 ? measured : null;
  if (!value) return { ms_per_page: DEFAULT_RENDER_MS_PER_PAGE, source: 'default' };
  const floor = Math.max(Math.ceil(value.ms_per_page), DEFAULT_RENDER_MS_PER_PAGE);
  if (value.after_timeout === true) return { ms_per_page: floor, source: 'render_timeout' };
  if (value.mode === 'partial') return { ms_per_page: floor, source: 'measured_partial' };
  const count = Number.isSafeInteger(pages) && pages > 0 ? pages : null, routes = Number.isSafeInteger(value.routes) && value.routes > 0 ? value.routes : null;
  if (routes === null || (count !== null && routes < count * TRUSTED_MEASUREMENT_SHARE)) return { ms_per_page: floor, source: 'measured_smaller' };
  return { ms_per_page: Math.ceil(value.ms_per_page * Math.max(1, count === null ? 1 : count / routes)), source: 'measured' };
}

/**
 * What an earlier completed run spent before rendering that a fresh run
 * repeats: source, sandbox, dependencies, Extension assets and copying the
 * prepared media (not preparing it). Null without phase times.
 */
export function measuredPreRenderMs(buildReport) {
  const phases = buildReport?.phases;
  const keys = ['source', 'sandbox', 'dependencies', 'extension_assets'];
  if (!phases || typeof phases !== 'object' || !keys.some(key => Number.isSafeInteger(phases[key]))) return null;
  const part = value => Number.isSafeInteger(value) && value > 0 ? value : 0;
  return keys.reduce((total, key) => total + part(phases[key]), 0) + part(buildReport.media?.materialization_ms);
}

/**
 * What a fresh run spends before rendering: FRESH_RUN_OVERHEAD_MS plus
 * copying `mediaTotal` prepared files, or what an earlier run measured
 * (measuredPreRenderMs) when that is more.
 */
export function freshRunOverheadMs({ mediaTotal = 0, measuredMs = null } = {}) {
  const media = Number.isSafeInteger(mediaTotal) && mediaTotal > 0 ? mediaTotal : 0;
  const estimate = FRESH_RUN_OVERHEAD_MS + media * MEDIA_MATERIALIZATION_MS;
  const measured = positive(measuredMs) ? Math.round(measuredMs) : null;
  if (measured !== null && measured > estimate) return { ms: measured, source: 'measured' };
  return { ms: estimate, source: media ? 'media_estimate' : 'default' };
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
 * The rate is a whole-render-step rate (Astro, postprocessing, share images
 * and the publication validation), and the renderer gives Astro the render
 * deadline less postRenderReserveMs(pages). So rendering everything in this
 * run needs `estimate × margin + postRenderReserveMs(pages)` (`required_ms`)
 * within the time left (`available_ms`): Astro then has the estimate plus the
 * margin even if the measured step was mostly Astro. A portion is sized the
 * same way: `(available − post reserve) / (rate × margin)` routes.
 *
 * - `render`: that fits the time left in this run.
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
 * before rendering; the executor passes what this run spent before rendering,
 * less media preparation a fresh run does not repeat.
 */
export function planRender({ pages, remaining = null, rate, now, deadline, runEnd, limit, portions = false, batched = false,
  freshOverheadMs = FRESH_RUN_OVERHEAD_MS, reserveMs = ARTIFACT_RESERVE_MS, margin = RENDER_ESTIMATE_MARGIN }) {
  const count = Number.isSafeInteger(pages) && pages > 0 ? pages : 0;
  const left = Number.isSafeInteger(remaining) && remaining >= 0 ? remaining : count;
  const msPerPage = positive(rate?.ms_per_page) ? Math.ceil(rate.ms_per_page) : DEFAULT_RENDER_MS_PER_PAGE;
  const factor = positive(margin) && margin >= 1 ? margin : RENDER_ESTIMATE_MARGIN;
  const estimate = left * msPerPage;
  const postReserve = postRenderReserveMs(count);
  const required = Math.ceil(estimate * factor) + postReserve;
  const finiteDeadline = Number.isFinite(deadline) ? deadline : Infinity;
  const available = Math.min(finiteDeadline, runEnd ?? Infinity) - reserveMs - now;
  const overhead = Math.max(0, freshOverheadMs);
  const freshByLimit = limit && positive(limit.run_limit_ms) ? limit.run_limit_ms - (limit.startup_ms ?? 0) - overhead - reserveMs : Infinity;
  // A fresh run keeps this step's deadline (the queue adds back only the time it waits).
  const fresh = Math.min(freshByLimit, finiteDeadline - now - overhead - reserveMs);
  const portionIn = ms => Number.isFinite(ms) ? Math.floor((ms - postReserve) / (msPerPage * factor)) : Infinity;
  let decision, portion = null;
  if (portions && batched) { decision = 'batch'; portion = Math.max(MIN_RENDER_PORTION, portionIn(available)); }
  else if (required <= available) decision = 'render';
  else if (portions && portionIn(available) >= MIN_RENDER_PORTION) { decision = 'batch'; portion = portionIn(available); }
  else if (portions ? portionIn(fresh) >= MIN_RENDER_PORTION : required <= fresh) decision = 'checkpoint';
  else decision = 'over_budget';
  if (portion !== null && !Number.isFinite(portion)) portion = null;
  const finite = value => Number.isFinite(value) ? Math.max(0, Math.round(value)) : null;
  return { pages: count, remaining: left, ms_per_page: msPerPage, rate_source: rate?.source ?? 'default', estimate_ms: estimate,
    available_ms: finite(available), fresh_run_ms: finite(fresh), decision, portion, margin: factor, required_ms: required, fresh_overhead_ms: Math.round(overhead) };
}

/** A run that cannot finish the rest renders another portion only when it holds at least this many routes; otherwise the next run takes over. */
export const MIN_CONTINUED_PORTION = 100;

/**
 * After a portion: the plan for another one in the same run, or null when the
 * next run should take over. The rate is what this run just measured (the
 * whole portion divided by its routes), so it fits this site, this machine and
 * today; no earlier publication is used. The run continues when the remaining
 * routes fit the time left with the usual margin, or when a worthwhile portion
 * of them does.
 */
export function planNextPortion({ pages, remaining, rendered, elapsedMs, now, deadline, runEnd, limit, freshOverheadMs }) {
  if (!Number.isSafeInteger(remaining) || remaining <= 0 || !Number.isSafeInteger(rendered) || rendered <= 0 || !positive(elapsedMs)) return null;
  const rate = { ms_per_page: Math.min(60_000, Math.ceil(elapsedMs / rendered)), source: 'this_run' };
  const plan = planRender({ pages, remaining, rate, now, deadline, runEnd, limit, freshOverheadMs, portions: true, batched: true });
  const fits = plan.available_ms === null || plan.required_ms <= plan.available_ms;
  return fits || (plan.portion ?? 0) >= MIN_CONTINUED_PORTION ? plan : null;
}

const minutes = ms => Math.max(1, Math.round(ms / 60_000));

/**
 * The time budget a publication would build in, for a dry run, the
 * publication plan and progress: the provider's run limit, the pages, the
 * estimated rendering time, whether it fits one run and otherwise about how
 * many runs batched rendering takes. Read-only; it never blocks a publication.
 *
 * A run has `render_limit_ms` for rendering: the run limit less the
 * provider's startup, what a run spends before rendering (`pre_render_ms`,
 * freshRunOverheadMs: prepared media still has to be copied into every run)
 * and the artifact reserve. It `fits` one run only as planRender would render
 * it in one: `estimate × margin + post-render reserve ≤ render_limit_ms`.
 */
export function buildTimeBudget({ provider, pages = null, rate = null, mediaTotal = 0, preRenderMs = null }) {
  const limit = RUN_LIMITS[provider] ?? RUN_LIMITS.cloudflare;
  const count = Number.isSafeInteger(pages) && pages >= 0 ? pages : null;
  const used = rate && positive(rate.ms_per_page) ? rate : { ms_per_page: DEFAULT_RENDER_MS_PER_PAGE, source: 'default' };
  const estimate = count === null ? null : count * Math.ceil(used.ms_per_page);
  const overhead = freshRunOverheadMs({ mediaTotal, measuredMs: preRenderMs });
  const renderLimit = limit.run_limit_ms === null ? null : limit.run_limit_ms - limit.startup_ms - overhead.ms - ARTIFACT_RESERVE_MS;
  const required = estimate === null ? null : Math.ceil(estimate * RENDER_ESTIMATE_MARGIN) + postRenderReserveMs(count);
  const fits = estimate === null ? null : renderLimit === null ? true : required <= renderLimit;
  // Each run renders what fits after keeping room for the work that follows rendering, with the margin.
  const perRun = renderLimit === null || count === null ? null : Math.max(1, renderLimit - postRenderReserveMs(count));
  const runs = fits === false && perRun ? Math.max(2, Math.ceil(estimate * RENDER_ESTIMATE_MARGIN / perRun)) : fits ? 1 : null;
  const where = provider === 'github' ? 'A GitHub Actions build run' : provider === 'agent' ? 'A local build agent' : 'A Cloudflare Workers Builds run';
  const runText = limit.run_limit_ms === null ? `${where} has no provider time limit; only the step's deadline applies.` : `${where} stops after ${minutes(limit.run_limit_ms)} minutes.`;
  const media = mediaTotal > 0 ? ` Images are prepared in separate runs that save their progress, but every run still copies the ${mediaTotal} prepared files before it renders; with the rest of its preparation that takes about ${minutes(overhead.ms)} minutes of each run, already subtracted from the time for rendering.` : '';
  let message;
  if (estimate === null) message = `${runText} The page count is not known yet, so rendering time was not estimated.${media}`;
  else if (fits) message = `${runText} Rendering ${count} pages takes about ${minutes(estimate)} minutes, which fits one run with a safety margin.${media}`;
  else message = `${runText} Rendering ${count} pages takes about ${minutes(estimate)} minutes. One run leaves about ${minutes(Math.max(0, renderLimit))} minutes for rendering, and rendering everything in one run needs about ${minutes(required)} minutes with a ${Math.round((RENDER_ESTIMATE_MARGIN - 1) * 100)} % safety margin and the checks after rendering, so it renders in portions and saves each one. A run continues with the next portion while it has time left, so this takes about ${runs} runs at this rate and fewer when rendering is faster. This needs a build engine from Core 0.3.130 or later; an older engine renders in one run and may stop at the time limit. A local build agent has no such limit.${media}`;
  return { provider: limit.provider, run_limit_ms: limit.run_limit_ms, page_count: count, ms_per_page: Math.ceil(used.ms_per_page), rate_source: used.source ?? 'default',
    estimated_render_ms: estimate, render_limit_ms: renderLimit, fits, runs, message,
    margin: RENDER_ESTIMATE_MARGIN, required_render_ms: required, pre_render_ms: overhead.ms, pre_render_source: overhead.source };
}
