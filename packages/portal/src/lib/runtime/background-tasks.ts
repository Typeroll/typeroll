import { AsyncLocalStorage } from 'node:async_hooks';
import { logWarning } from './error-log';
import { withoutRequestTiming } from './request-timing';

const background = new AsyncLocalStorage<(task: Promise<unknown>) => void>();

export function withBackgroundTasks<T>(waitUntil: (task: Promise<unknown>) => void, work: () => T): T {
  return background.run(waitUntil, work);
}

/** Let a task finish after the response where the runtime can; otherwise wait for it. */
export async function finishAfterResponse(task: Promise<unknown>): Promise<void> {
  const waitUntil = background.getStore();
  if (waitUntil) waitUntil(task);
  else await task;
}

/** Only optional maintenance belongs here, never content or authorization writes.
 * Workers keep it alive after the response; local tools await the same work.
 */
export async function runMaintenance(work: () => Promise<void>, failureMessage = 'revision pruning deferred until the next save'): Promise<void> {
  const task = withoutRequestTiming(work).catch(error => { logWarning('maintenance_failed', error, { consequence: failureMessage }); });
  await finishAfterResponse(task);
}
