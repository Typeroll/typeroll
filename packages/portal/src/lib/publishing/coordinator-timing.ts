import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';

// Labels are fixed: never include routes, payloads, provider responses or errors.
const PUBLICATION_STEPS = [
  'load_job', 'acquire_target', 'resume_preflight', 'deployment_lookup',
  'managed_project_check', 'resource_claim', 'project_read',
  'source_resolve', 'runtime_resolve', 'source_project', 'source_validate', 'derivation_prepare', 'derivation_run',
  'extension_markup', 'media_manifest', 'impact_capture', 'compression_prepare', 'font_prepare', 'renderer_freeze',
  'snapshot_save', 'source_tree', 'repository_prepare', 'github_auth', 'project_prepare',
  'git_publish', 'engine_prepare', 'runner_prewarm', 'build_enqueue', 'media_status', 'build_status',
  'checkpoint_save', 'continuation_schedule', 'build_wait', 'condition_wait',
  'build_receipt', 'static_verification_prepare', 'static_checks_save', 'verification_plan_save', 'snapshot_read',
  'media_prepare', 'media_receipt_record', 'redirect_plan', 'redirect_prepare', 'redirect_verify',
  'deployment_finalize', 'serving_observation', 'candidate_marker', 'candidate_checks',
  'domain_prepare', 'bulk_activate', 'public_marker', 'public_static_checks',
  'finish_serving', 'finish_origin', 'finish_media_ledger', 'finish_media_check', 'finish_live_lists',
  'finish_status', 'cleanup_cost', 'cleanup_access', 'cleanup_lease', 'cleanup_wake',
  'cleanup_retention', 'preview_cleanup',
] as const;

export type PublicationStep = typeof PUBLICATION_STEPS[number];
export interface PublicationStepTiming {
  count: number;
  ms: number;
  max_ms: number;
  errors: number;
}
export interface PublicationCoordinatorTimingReport {
  event: 'publication_coordinator_timing';
  invocation_id: string;
  job_id: string;
  total_ms: number;
  measured_ms: number;
  unattributed_ms: number;
  steps: Partial<Record<PublicationStep, PublicationStepTiming>>;
}

interface Interval { start: number; end: number }
interface Trace {
  now: () => number;
  start: number;
  last: number;
  closed: boolean;
  intervals: Interval[];
  steps: Partial<Record<PublicationStep, PublicationStepTiming>>;
}
const labels = new Set<string>(PUBLICATION_STEPS);
const timing = new AsyncLocalStorage<Trace | undefined>();

function readClock(now: () => number, fallback: number): number {
  try {
    const value = now();
    return Number.isFinite(value) ? Math.max(fallback, value) : fallback;
  } catch {
    return fallback;
  }
}

function tick(trace: Trace): number {
  return trace.last = readClock(trace.now, trace.last);
}

/** Merge completed intervals so parallel and nested waits count only once. */
function recordInterval(trace: Trace, start: number, end: number): void {
  if (end <= start) return;
  let first = 0;
  while (first < trace.intervals.length && trace.intervals[first]!.end < start) first++;
  let last = first;
  while (last < trace.intervals.length && trace.intervals[last]!.start <= end) {
    start = Math.min(start, trace.intervals[last]!.start);
    end = Math.max(end, trace.intervals[last]!.end);
    last++;
  }
  trace.intervals.splice(first, last - first, { start, end });
}

/** Only spans completed before this invocation closes contribute to its report. */
export async function measurePublicationStep<T>(name: PublicationStep, work: () => Promise<T>): Promise<T> {
  const trace = timing.getStore();
  if (!trace || trace.closed || !labels.has(name)) return work();
  const start = tick(trace);
  let failed = false;
  try {
    return await work();
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    if (!trace.closed) {
      const end = tick(trace);
      const ms = end - start;
      const metric = trace.steps[name] ??= { count: 0, ms: 0, max_ms: 0, errors: 0 };
      metric.count++;
      metric.ms += ms;
      metric.max_ms = Math.max(metric.max_ms, ms);
      if (failed) metric.errors++;
      recordInterval(trace, start, end);
    }
  }
}

function round(value: number): number {
  return Math.round(Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, value)) * 10) / 10;
}

/** One log per coordinator invocation, including failures; telemetry never writes state. */
export async function withPublicationCoordinatorTiming<T>(jobId: string, work: () => Promise<T>, options: {
  now?: () => number;
  log?: (report: PublicationCoordinatorTimingReport) => void;
} = {}): Promise<T> {
  // Isolate invalid/nested invocations too: their steps must not attach to an outer job.
  if (typeof jobId !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(jobId)) return timing.run(undefined, work);
  const now = options.now ?? (() => performance.now());
  const start = readClock(now, 0);
  const trace: Trace = { now, start, last: start, closed: false, intervals: [], steps: {} };
  const invocationId = randomUUID();
  return timing.run(trace, async () => {
    try {
      return await work();
    } finally {
      trace.closed = true;
      const elapsed = tick(trace) - trace.start;
      const measured = Math.min(elapsed, trace.intervals.reduce((sum, interval) => sum + interval.end - interval.start, 0));
      const totalMs = round(elapsed);
      const measuredMs = round(measured);
      const report: PublicationCoordinatorTimingReport = {
        event: 'publication_coordinator_timing', invocation_id: invocationId, job_id: jobId,
        total_ms: totalMs, measured_ms: measuredMs, unattributed_ms: round(totalMs - measuredMs),
        steps: Object.fromEntries(Object.entries(trace.steps).map(([name, metric]) => [name, {
          count: metric.count, ms: round(metric.ms), max_ms: round(metric.max_ms), errors: metric.errors,
        }])),
      };
      try {
        (options.log ?? (value => console.info(JSON.stringify(value))))(report);
      } catch {
        // A log sink failure must not change publication success or its exact error.
      }
    }
  });
}
