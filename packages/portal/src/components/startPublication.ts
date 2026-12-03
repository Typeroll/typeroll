import { liveDomainConfirmMessage, postDeploy } from './liveDomainConfirmation';
import type { PublishingSetup } from './usePublishingReadiness';

export type StartedPublication =
  | { jobId: string; alreadyRunning: boolean }
  | { cancelled: true }
  | { setupRequired: true };

/**
 * Ask for what must be confirmed and start a publication of the saved site.
 * Throws with the server's message when it could not start.
 */
export async function startPublication(siteId: string, setup: PublishingSetup, message: string): Promise<StartedPublication> {
  const live = setup.publication?.production ? setup.publication : null;
  if (!confirm(live ? liveDomainConfirmMessage(live) : message)) return { cancelled: true };
  const body = { environment: 'production' as const, ...(live ? { confirm_live_domains: true } : {}) };
  let { res, data, cancelled } = await postDeploy(siteId, body);
  if (cancelled) return { cancelled: true };
  if (!res.ok && data.code === 'unsaved_content') {
    const targets = (data.unsaved ?? []).map((target: { kind: string; id: string }) => `${target.kind}: ${target.id}`).join('\n');
    if (!confirm(`These edits are not saved:\n${targets}\n\nPublish saved content only? Unsaved edits will remain untouched.`)) return { cancelled: true };
    ({ res, data, cancelled } = await postDeploy(siteId, { ...body, allow_unsaved: true }));
    if (cancelled) return { cancelled: true };
  }
  if (!res.ok && data.code === 'publishing_setup_required') return { setupRequired: true };
  const jobId = (data.jobId ?? data.job_id) as string | undefined;
  if (!res.ok || !jobId) throw new Error(data.error ?? 'Failed to start deploy');
  return { jobId, alreadyRunning: data.already_running === true };
}
