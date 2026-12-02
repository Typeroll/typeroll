import { expect, it, vi } from 'vitest';
import {
  measurePublicationStep, withPublicationCoordinatorTiming,
  type PublicationCoordinatorTimingReport, type PublicationStep,
} from '../../lib/publishing/coordinator-timing';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

it('preserves the result and separates repeated measured steps from unattributed time', async () => {
  let clock = 0;
  const reports: PublicationCoordinatorTimingReport[] = [];
  const result = { secret: 'private response body' };
  const returned = await withPublicationCoordinatorTiming('job_A-123', async () => {
    clock += 5;
    await measurePublicationStep('load_job', async () => { clock += 10; return 'private job data'; });
    await measurePublicationStep('load_job', async () => { clock += 7; });
    clock += 3;
    return result;
  }, { now: () => clock, log: report => reports.push(report) });
  expect(returned).toBe(result);
  expect(reports).toHaveLength(1);
  expect(reports[0]).toEqual({
    event: 'publication_coordinator_timing', invocation_id: expect.any(String), job_id: 'job_A-123',
    total_ms: 25, measured_ms: 17, unattributed_ms: 8,
    steps: { load_job: { count: 2, ms: 17, max_ms: 10, errors: 0 } },
  });
  expect(reports[0]!.invocation_id).toMatch(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/);
  expect(JSON.stringify(reports)).not.toMatch(/secret|private|response body/);
});

it('distinguishes an executed zero-duration step from a step that never ran', async () => {
  let clock = 0;
  const reports: PublicationCoordinatorTimingReport[] = [];
  await withPublicationCoordinatorTiming('zero', async () => {
    await measurePublicationStep('load_job', async () => {});
    clock = 4;
  }, { now: () => clock, log: report => reports.push(report) });
  expect(reports[0]).toMatchObject({ total_ms: 4, measured_ms: 0, unattributed_ms: 4,
    steps: { load_job: { count: 1, ms: 0, max_ms: 0, errors: 0 } } });
  expect(reports[0]!.steps.deployment_lookup).toBeUndefined();
});

it('counts parallel intervals once while retaining each call duration', async () => {
  let clock = 0;
  const reports: PublicationCoordinatorTimingReport[] = [];
  await withPublicationCoordinatorTiming('parallel', async () => {
    clock = 2;
    const first = deferred();
    const a = measurePublicationStep('media_prepare', () => first.promise);
    clock = 10;
    const second = deferred();
    const b = measurePublicationStep('media_prepare', () => second.promise);
    clock = 20; first.resolve(); await a;
    clock = 30; second.resolve(); await b;
    clock = 40;
  }, { now: () => clock, log: report => reports.push(report) });
  expect(reports[0]).toMatchObject({ total_ms: 40, measured_ms: 28, unattributed_ms: 12,
    steps: { media_prepare: { count: 2, ms: 38, max_ms: 20, errors: 0 } } });
});

it('merges nested intervals and retains gaps between separate measured regions', async () => {
  let clock = 0;
  const reports: PublicationCoordinatorTimingReport[] = [];
  await withPublicationCoordinatorTiming('nested', async () => {
    await measurePublicationStep('snapshot_read', async () => {
      clock = 2;
      await measurePublicationStep('media_prepare', async () => { clock = 6; });
      clock = 10;
    });
    clock = 15;
    await measurePublicationStep('candidate_checks', async () => { clock = 18; });
    clock = 20;
  }, { now: () => clock, log: report => reports.push(report) });
  expect(reports[0]).toMatchObject({ total_ms: 20, measured_ms: 13, unattributed_ms: 7,
    steps: {
      snapshot_read: { count: 1, ms: 10, max_ms: 10, errors: 0 },
      media_prepare: { count: 1, ms: 4, max_ms: 4, errors: 0 },
      candidate_checks: { count: 1, ms: 3, max_ms: 3, errors: 0 },
    } });
});

it('isolates concurrent coordinator invocations even when they overlap in time', async () => {
  let clock = 0;
  const reports: PublicationCoordinatorTimingReport[] = [];
  const options = { now: () => clock, log: (report: PublicationCoordinatorTimingReport) => reports.push(report) };
  const first = deferred(), second = deferred();
  const a = withPublicationCoordinatorTiming('job_a', async () => {
    await measurePublicationStep('snapshot_read', () => first.promise);
    return 'a';
  }, options);
  clock = 5;
  const b = withPublicationCoordinatorTiming('job_b', async () => {
    await measurePublicationStep('public_static_checks', () => second.promise);
    return 'b';
  }, options);
  clock = 10; first.resolve(); expect(await a).toBe('a');
  clock = 20; second.resolve(); expect(await b).toBe('b');
  expect(reports).toHaveLength(2);
  expect(reports[0]).toMatchObject({ job_id: 'job_a', total_ms: 10, measured_ms: 10,
    steps: { snapshot_read: { count: 1, ms: 10 } } });
  expect(reports[1]).toMatchObject({ job_id: 'job_b', total_ms: 15, measured_ms: 15,
    steps: { public_static_checks: { count: 1, ms: 15 } } });
  expect(reports[0]!.steps.public_static_checks).toBeUndefined();
  expect(reports[1]!.steps.snapshot_read).toBeUndefined();
  expect(reports[0]!.invocation_id).not.toBe(reports[1]!.invocation_id);
});

it('gives each invocation of the same job a fresh identity and emits an empty-step summary', async () => {
  const reports: PublicationCoordinatorTimingReport[] = [];
  for (let i = 0; i < 2; i++) await withPublicationCoordinatorTiming('same_job', async () => {}, {
    now: () => 10, log: report => reports.push(report),
  });
  expect(reports).toHaveLength(2);
  expect(reports[0]).toMatchObject({ job_id: 'same_job', total_ms: 0, measured_ms: 0, unattributed_ms: 0, steps: {} });
  expect(reports[0]!.invocation_id).not.toBe(reports[1]!.invocation_id);
});

it('does not count pending detached spans or mutate the summary after closing', async () => {
  let clock = 0;
  const reports: PublicationCoordinatorTimingReport[] = [];
  const pending = deferred();
  let detached!: Promise<void>;
  await withPublicationCoordinatorTiming('detached', async () => {
    await measurePublicationStep('load_job', async () => { clock = 2; });
    clock = 5;
    detached = measurePublicationStep('media_prepare', () => pending.promise).then(async () => {
      await measurePublicationStep('cleanup_access', async () => { clock += 20; });
    });
    clock = 10;
  }, { now: () => clock, log: report => reports.push(report) });
  expect(reports[0]).toMatchObject({ total_ms: 10, measured_ms: 2, unattributed_ms: 8,
    steps: { load_job: { count: 1, ms: 2 } } });
  const originalReport = JSON.stringify(reports);
  clock = 50; pending.resolve(); await detached;
  expect(JSON.stringify(reports)).toBe(originalReport);
  expect(reports[0]!.steps.media_prepare).toBeUndefined();
  expect(reports[0]!.steps.cleanup_access).toBeUndefined();
});

it('records failed spans and preserves the exact thrown value without logging its content', async () => {
  let clock = 0;
  const reports: PublicationCoordinatorTimingReport[] = [];
  const error = { private_message: 'Bearer never-log-this', provider_response: 'private path' };
  await expect(withPublicationCoordinatorTiming('failed', async () => {
    await measurePublicationStep('candidate_checks', async () => { clock = 7; throw error; });
  }, { now: () => clock, log: report => reports.push(report) })).rejects.toBe(error);
  expect(reports).toHaveLength(1);
  expect(reports[0]).toMatchObject({ total_ms: 7, measured_ms: 7, unattributed_ms: 0,
    steps: { candidate_checks: { count: 1, ms: 7, max_ms: 7, errors: 1 } } });
  expect(JSON.stringify(reports)).not.toMatch(/private|Bearer|provider_response|never-log/);
});

it('retains failed-step counts when the coordinator catches an error and succeeds', async () => {
  let clock = 0;
  const reports: PublicationCoordinatorTimingReport[] = [];
  const result = await withPublicationCoordinatorTiming('handled', async () => {
    try { await measurePublicationStep('cleanup_wake', async () => { clock = 3; throw null; }); } catch { /* Handled by the coordinator. */ }
    await measurePublicationStep('cleanup_wake', async () => { clock = 5; });
    return 17;
  }, { now: () => clock, log: report => reports.push(report) });
  expect(result).toBe(17);
  expect(reports[0]!.steps.cleanup_wake).toEqual({ count: 2, ms: 5, max_ms: 3, errors: 1 });
});

it('does not change success or the exact business error when the logger throws', async () => {
  const result = {};
  const options = { log: () => { throw new Error('log sink unavailable'); } };
  expect(await withPublicationCoordinatorTiming('success', async () => result, options)).toBe(result);
  const error = new Error('publication failed');
  await expect(withPublicationCoordinatorTiming('failure', async () => {
    return measurePublicationStep('load_job', () => { throw error; });
  }, options)).rejects.toBe(error);
});

it.each(['', 'x'.repeat(129), 'site/path', 'id?token=hidden', 'id\n', '\0', undefined])(
  'runs invalid job IDs without reporting or attributing their steps: %s', async jobId => {
    const reports: PublicationCoordinatorTimingReport[] = [];
    let calls = 0;
    const result = await withPublicationCoordinatorTiming(jobId as string, async () => {
      return measurePublicationStep('snapshot_read', async () => { calls++; return 42; });
    }, { log: report => reports.push(report) });
    expect(result).toBe(42);
    expect(calls).toBe(1);
    expect(reports).toEqual([]);
  },
);

it('accepts the exact internal ID length boundary and suppresses invalid nested attribution', async () => {
  let clock = 0;
  const reports: PublicationCoordinatorTimingReport[] = [];
  const options = { now: () => clock, log: (report: PublicationCoordinatorTimingReport) => reports.push(report) };
  const jobId = 'A_0-'.repeat(32);
  await withPublicationCoordinatorTiming(jobId, async () => {
    await withPublicationCoordinatorTiming('invalid/path', async () => {
      await measurePublicationStep('media_prepare', async () => { clock = 4; });
    }, options);
    await measurePublicationStep('load_job', async () => { clock = 5; });
  }, options);
  expect(reports).toHaveLength(1);
  expect(reports[0]).toMatchObject({ job_id: jobId, total_ms: 5, measured_ms: 1, unattributed_ms: 4 });
  expect(reports[0]!.steps.media_prepare).toBeUndefined();
});

it('rejects runtime label injection without changing work or exposing the label', async () => {
  const reports: PublicationCoordinatorTimingReport[] = [];
  let calls = 0;
  await withPublicationCoordinatorTiming('labels', async () => {
    for (const name of ['private-token-xyz', '__proto__']) await measurePublicationStep(name as PublicationStep, async () => { calls++; });
  }, { now: () => 0, log: report => reports.push(report) });
  expect(calls).toBe(2);
  expect(reports[0]!.steps).toEqual({});
  expect(JSON.stringify(reports)).not.toMatch(/private-token|__proto__/);
});

it('records the fixed redirect verification label', async () => {
  const reports: PublicationCoordinatorTimingReport[] = [];
  await withPublicationCoordinatorTiming('redirect', async () => {
    await measurePublicationStep('redirect_verify', async () => {});
  }, { now: () => 0, log: report => reports.push(report) });
  expect(reports[0]!.steps.redirect_verify).toEqual({ count: 1, ms: 0, max_ms: 0, errors: 0 });
});

it('emits exactly one fixed-label JSON line through the default logger', async () => {
  const logger = vi.spyOn(console, 'info').mockImplementation(() => {});
  try {
    await withPublicationCoordinatorTiming('default_log', async () => {});
    expect(logger).toHaveBeenCalledTimes(1);
    expect(logger.mock.calls[0]).toHaveLength(1);
    expect(JSON.parse(logger.mock.calls[0]![0] as string)).toMatchObject({
      event: 'publication_coordinator_timing', job_id: 'default_log', steps: {},
    });
  } finally { logger.mockRestore(); }
});

it('keeps telemetry numeric and business results intact if a clock fails or moves backwards', async () => {
  const reports: PublicationCoordinatorTimingReport[] = [];
  const values = [10, 12, 8, Number.NaN, Number.POSITIVE_INFINITY];
  let call = 0;
  const result = await withPublicationCoordinatorTiming('clock', async () => {
    await measurePublicationStep('load_job', async () => {});
    await measurePublicationStep('snapshot_read', async () => {});
    return true;
  }, { now: () => { if (call === values.length) throw new Error('clock failed'); return values[call++]!; },
    log: report => reports.push(report) });
  expect(result).toBe(true);
  expect(reports[0]).toMatchObject({ total_ms: 2, measured_ms: 0, unattributed_ms: 2 });
  expect(JSON.stringify(reports)).not.toMatch(/NaN|Infinity|clock failed/);
});


it('unions the named source and checkpoint spans with their nested I/O waits', async () => {
  let clock = 0;
  const reports: PublicationCoordinatorTimingReport[] = [];
  await withPublicationCoordinatorTiming('early_steps', async () => {
    await measurePublicationStep('source_tree', async () => {
      await measurePublicationStep('snapshot_read', async () => { clock = 4; });
      clock = 12;
    });
    await measurePublicationStep('git_publish', async () => { clock = 17; });
    await measurePublicationStep('checkpoint_save', async () => {
      clock = 18;
      await measurePublicationStep('continuation_schedule', async () => { clock = 20; });
    });
  }, { now: () => clock, log: report => reports.push(report) });
  expect(reports[0]).toMatchObject({ total_ms: 20, measured_ms: 20, unattributed_ms: 0,
    steps: { source_tree: { count: 1, ms: 12 }, snapshot_read: { count: 1, ms: 4 },
      git_publish: { count: 1, ms: 5 }, checkpoint_save: { count: 1, ms: 3 },
      continuation_schedule: { count: 1, ms: 2 } } });
});
