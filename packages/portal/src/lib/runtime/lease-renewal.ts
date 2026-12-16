// Short leases renewed while their work runs.
//
// A lease that must outlast the slowest step of its work, held without
// renewal, keeps the work blocked for that long after the process holding it
// died. A short lease renewed by a heartbeat frees it within one lease
// instead, while a live holder keeps it however long the work takes.

/** How long a renewed lease lasts. */
export const RENEWED_LEASE_MS = 60_000;
/** How often the holder renews it: three times per lease, so one slow write does not lose it. */
export const LEASE_RENEW_MS = 20_000;

/**
 * Call `renew` every `intervalMs` until the returned stop function is called.
 * `renew` must apply only while this holder still holds an unexpired lease and
 * return whether it did; after the first refusal it is not called again.
 * The stop function waits for a renewal in flight, so the caller's release
 * never races it. Errors of one renewal leave the next beat to try again.
 */
export function renewWhileRunning(renew: () => Promise<boolean>, intervalMs = LEASE_RENEW_MS, onLost?: () => void): () => Promise<void> {
  let renewal: Promise<void> = Promise.resolve(), held = true;
  const timer = setInterval(() => {
    if (!held) return;
    renewal = renewal.then(async () => {
      if (!held || await renew()) return;
      held = false;
      onLost?.();
    }).catch(() => { /* the next beat tries again while the lease is unexpired */ });
  }, intervalMs);
  (timer as { unref?: () => void }).unref?.();
  return async () => {
    held = false;
    clearInterval(timer);
    await renewal;
  };
}
