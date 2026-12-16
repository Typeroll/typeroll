// A short lease renewed while its work runs: renewed on every beat, never
// after it was refused or stopped, and a stop waits for a renewal in flight.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { LEASE_RENEW_MS, RENEWED_LEASE_MS, renewWhileRunning } from '../../lib/runtime/lease-renewal';

beforeEach(() => { vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] }); });
afterEach(() => { vi.useRealTimers(); });

it('renews three times per lease while the work runs, and not after it stopped', async () => {
  expect(RENEWED_LEASE_MS / LEASE_RENEW_MS).toBe(3);
  const renew = vi.fn(async () => true);
  const stop = renewWhileRunning(renew);
  await vi.advanceTimersByTimeAsync(6 * LEASE_RENEW_MS);
  expect(renew).toHaveBeenCalledTimes(6);
  await stop();
  await vi.advanceTimersByTimeAsync(6 * LEASE_RENEW_MS);
  expect(renew).toHaveBeenCalledTimes(6);
});

it('stops renewing once a renewal is refused, and reports the lost lease once', async () => {
  const renew = vi.fn(async () => renew.mock.calls.length < 2);
  const lost = vi.fn();
  const stop = renewWhileRunning(renew, LEASE_RENEW_MS, lost);
  await vi.advanceTimersByTimeAsync(5 * LEASE_RENEW_MS);
  expect(renew).toHaveBeenCalledTimes(2);
  expect(lost).toHaveBeenCalledOnce();
  await stop();
});

it('keeps beating after a failed renewal write, and stop waits for the renewal in flight', async () => {
  let release!: () => void;
  const renew = vi.fn()
    .mockRejectedValueOnce(new Error('store unavailable'))
    .mockImplementationOnce(() => new Promise<boolean>(resolve => { release = () => resolve(true); }));
  const stop = renewWhileRunning(renew);
  await vi.advanceTimersByTimeAsync(2 * LEASE_RENEW_MS);
  expect(renew).toHaveBeenCalledTimes(2);
  let stopped = false;
  const stopping = stop().then(() => { stopped = true; });
  await Promise.resolve();
  expect(stopped).toBe(false);
  release();
  await stopping;
  expect(stopped).toBe(true);
});
