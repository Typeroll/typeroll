import { postDeploy } from './liveDomainConfirmation';
import { publicationConfirmation, unsavedConfirmation } from './publishConfirmation';
import { confirmInPage } from '../lib/confirm-dialog';
import type { PublishingSetup } from './usePublishingReadiness';
import { ENGLISH, type CoreT } from './publishing-text';

export type StartedPublication =
  | { jobId: string }
  | { cancelled: true }
  | { setupRequired: true };

export interface StartPublicationOptions {
  /** Called once the person has confirmed, right before the request: show the control as busy from here. */
  onConfirmed?: () => void;
  /** The control that asked; focus returns there when the question closes. */
  returnFocus?: HTMLElement | null;
  /** The questions in the reader's language (`core.publish.`, `core.common.`); English without it. */
  t?: CoreT;
}

let asking = false;

/**
 * Ask for what must be confirmed, in the page, and start a publication of the
 * saved site. Every Publish control calls this, so they all ask the same
 * question: where the site is published and what happens.
 * Throws with the server's message when it could not start.
 */
export async function startPublication(siteId: string, setup: PublishingSetup, options: StartPublicationOptions = {}): Promise<StartedPublication> {
  // A second tap while the question is open (or a second control) does not ask twice.
  // The guard holds until the publication has started or been refused, so a
  // double click cannot ask again and post a second deploy.
  if (asking) return { cancelled: true };
  asking = true;
  try { return await askAndStart(siteId, setup, options); } finally { asking = false; }
}

async function askAndStart(siteId: string, setup: PublishingSetup, options: StartPublicationOptions): Promise<StartedPublication> {
  const t = options.t ?? ENGLISH;
  const confirmed = await confirmInPage(publicationConfirmation(setup.publication, t), options.returnFocus);
  if (!confirmed) return { cancelled: true };
  const live = setup.publication?.production ? setup.publication : null;
  options.onConfirmed?.();
  const body = { environment: 'production' as const, ...(live ? { confirm_live_domains: true } : {}) };
  const confirmLive = (targets: Parameters<typeof publicationConfirmation>[0]) => confirmInPage(publicationConfirmation(targets, t), options.returnFocus);
  let { res, data, cancelled } = await postDeploy(siteId, body, confirmLive);
  if (cancelled) return { cancelled: true };
  if (!res.ok && data.code === 'unsaved_content') {
    if (!await confirmInPage(unsavedConfirmation(Array.isArray(data.unsaved) ? data.unsaved : [], t), options.returnFocus)) return { cancelled: true };
    ({ res, data, cancelled } = await postDeploy(siteId, { ...body, allow_unsaved: true }, confirmLive));
    if (cancelled) return { cancelled: true };
  }
  if (!res.ok && data.code === 'publishing_setup_required') return { setupRequired: true };
  const jobId = (data.jobId ?? data.job_id) as string | undefined;
  if (!res.ok || !jobId) throw new Error(data.error ?? t('core.publish.start_failed'));
  return { jobId };
}
