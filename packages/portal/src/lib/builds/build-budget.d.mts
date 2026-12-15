export interface RunLimit { provider: 'cloudflare' | 'github' | 'agent'; run_limit_ms: number | null; startup_ms: number }
export const RUN_LIMITS: Readonly<Record<'cloudflare' | 'github' | 'agent', RunLimit>>;
export const DEFAULT_RENDER_MS_PER_PAGE: number;
export const ARTIFACT_RESERVE_MS: number;
export const FRESH_RUN_OVERHEAD_MS: number;
export const MIN_RENDER_STEP_MS: number;
export const RENDER_STEP_GRACE_MS: number;
export const RENDER_DEADLINE_ENV: string;
export interface MeasuredRenderRate { ms_per_page: number; mode: 'full' | 'partial' }
export interface RenderRate { ms_per_page: number; source: string }
export function runSafeEnd(limit: RunLimit | null | undefined, processStartedAt: number): number;
export function renderStepBudget(args: { now: number; deadline: number; runEnd?: number; reserveMs?: number }): { render_deadline: number | null; timeout_ms: number | null };
export function measuredRenderRate(buildReport: unknown, renderReport: unknown): MeasuredRenderRate | null;
export function renderRate(measured: MeasuredRenderRate | null | undefined, options?: { cacheAvailable?: boolean }): RenderRate;
export const MIN_RENDER_PORTION: number;
export function postRenderReserveMs(pages: number): number;
export interface RenderPlan { pages: number; remaining: number; ms_per_page: number; rate_source: string; estimate_ms: number; available_ms: number | null; fresh_run_ms: number | null;
  decision: 'render' | 'batch' | 'checkpoint' | 'over_budget'; portion: number | null }
export function planRender(args: { pages: number; remaining?: number | null; rate?: RenderRate | null; now: number; deadline: number; runEnd?: number; limit?: RunLimit | null;
  portions?: boolean; batched?: boolean; freshOverheadMs?: number; reserveMs?: number }): RenderPlan;
export interface BuildTimeBudget { provider: RunLimit['provider']; run_limit_ms: number | null; page_count: number | null; ms_per_page: number; rate_source: string;
  estimated_render_ms: number | null; render_limit_ms: number | null; fits: boolean | null; runs: number | null; message: string }
export function buildTimeBudget(args: { provider: string; pages?: number | null; rate?: RenderRate | null; mediaTotal?: number }): BuildTimeBudget;
