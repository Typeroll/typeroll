// What a finished or abandoned domain change leaves on a live Site's domain settings.
//
// A domain change records a candidate publication and the preparations of its hosts. They stay after the host went
// live, and while the candidate is still the Site's live publication they are current: they describe that
// publication's traffic switch (the DNS records an external DNS administrator applies, the switch rollback
// restores). Once a newer publication replaced the candidate, or the Site is live with a candidate that never was
// its publication, nothing can act on them any more: approval refuses a live Site, refresh applied only to a
// waiting candidate, and preparing again would republish. They are then stale and are cleared, by the next
// publication that goes live at the same address or by the guide's refresh action, without a build, a publication,
// a provider call or a DNS change.

import { paths, type DeployJob } from '@typeroll/shared';
import { getStore } from '../datastore';
import { ConnectionError } from './connections';
import { getSiteDomains, siteDomainConfigPath, type DomainConfiguration } from './domain-config';
import { readDomainCutover } from './domain-cutover-journal';

/**
 * The fields a domain change leaves behind. `approved_previous_host_preparations` is not one of them: later
 * publications at the live address read it to explain a previous address that still lacks its redirect.
 */
const LEFTOVER_FIELDS = ['candidate', 'preparation', 'media_preparation', 'redirect_preparations', 'previous_host_preparations', 'approved_preparation',
  'approved_media_preparation', 'approved_redirect_preparations', 'cutover_approved_revision', 'approved_validation_window', 'preparation_checked_at'] as const satisfies ReadonlyArray<keyof DomainConfiguration>;

/** Whether the settings carry a candidate or a preparation or approval of a domain change. */
export function hasPreparationLeftovers(config: DomainConfiguration): boolean {
  return LEFTOVER_FIELDS.some(field => {
    // When a waiting candidate was last re-read says nothing by itself; it is cleared with the rest.
    if (field === 'preparation_checked_at') return false;
    const value = config[field];
    return Array.isArray(value) ? value.length > 0 : value !== undefined && value !== null && value !== false;
  });
}

const PARKED_PHASE = 'awaiting domain cutover approval';

/** How the job of a candidate ends when the live Site's settings no longer carry it. */
export const SUPERSEDED_ON_LIVE_SITE = 'The site is live and this earlier domain change was no longer its publication, so it was closed without changing traffic. Nothing needs to be prepared again.';

/** Why the leftovers of a live Site are kept; null when they may be cleared. */
export type StalePreparationHold = 'not_live' | 'publication_in_progress' | 'rollback_available' | 'current_publication';

export interface StalePreparationStatus {
  /** The settings carry a candidate or a preparation of a domain change. */
  leftovers: boolean;
  /** They are stale: the Site is live and nothing can act on them any more. */
  stale: boolean;
  hold: StalePreparationHold | null;
  candidate_id: string | null;
  /**
   * Stale, and the change was never approved: its preparation still asks for an approval that a live Site cannot
   * give. Only this is shown as something to do (the guide's check and next_action refresh). A change that was
   * approved and finished is stale too once a newer publication replaced it, but it misleads nobody: it is cleared
   * by the next publication, or by a refresh that is asked for, without being announced.
   */
  unapproved: boolean;
}

/**
 * Whether a live Site's candidate and preparations are stale. They are kept while the Site is not live (a domain
 * change may still be approved, refreshed or prepared again), while a publication holds the Site's main target (it
 * settles them itself when it goes live), and while the candidate is the Site's live publication: with a journaled
 * traffic switch rollback restores it (`rollback_available`), and without one, as after a switch with external DNS,
 * its preparation is still the record of what that publication needs in DNS (`current_publication`). Reads only
 * the datastore.
 */
export async function stalePreparationStatus(orgId: string, siteId: string, config: DomainConfiguration): Promise<StalePreparationStatus> {
  const leftovers = hasPreparationLeftovers(config), candidate_id = config.candidate?.id ?? null;
  const status = (hold: StalePreparationHold | null): StalePreparationStatus => ({ leftovers, stale: leftovers && !hold, hold, candidate_id,
    unapproved: leftovers && !hold && !config.cutover_approved_revision && !config.approved_preparation });
  if (config.state !== 'live') return status('not_live');
  if (!leftovers) return status(null);
  const store = getStore();
  const target = await store.getDoc<{ job_id?: string | null; last_publication?: { publication_id?: string } | null }>(`${paths.site(orgId, siteId)}/publishing_targets/main`);
  // The job that holds the main target, as approval reads it. A candidate parked for an approval that a live Site
  // refuses has released the target and is not a publication in progress.
  const holder = target?.job_id ? await store.getDoc<DeployJob>(paths.deploy(orgId, siteId, target.job_id)) : null;
  if (holder && ['queued', 'running'].includes(String(holder.status)) && holder.phase !== PARKED_PHASE) return status('publication_in_progress');
  if (config.candidate && [target?.last_publication?.publication_id, config.published?.publication_id].includes(config.candidate.id)) {
    const journal = await readDomainCutover(orgId, siteId, config.candidate.id);
    return status(journal && journal.state !== 'rolled_back' ? 'rollback_available' : 'current_publication');
  }
  return status(null);
}

/**
 * The update that clears the leftovers. The choice to launch hidden from search engines lives on the candidate's
 * job (allow_noindex_launch); it is kept as `hidden_launch_accepted`, so clearing does not bring the noindex
 * check of a Site that was launched hidden on purpose back.
 */
export async function clearedPreparationFields(orgId: string, siteId: string, config: DomainConfiguration): Promise<Partial<DomainConfiguration>> {
  const job = config.candidate?.job_id ? await getStore().getDoc<DeployJob & { allow_noindex_launch?: boolean; publication_intent?: string }>(paths.deploy(orgId, siteId, config.candidate.job_id)) : null;
  const hidden = job?.allow_noindex_launch === true && job.publication_intent === 'domain_prepare';
  return { ...Object.fromEntries(LEFTOVER_FIELDS.map(field => [field, null])) as Partial<DomainConfiguration>, ...(hidden ? { hidden_launch_accepted: true } : {}) };
}

/**
 * For the publication that goes live at the Site's current address (not a domain change): the update that clears
 * a candidate this publication replaces, or nothing. The caller writes it with the publication's own state change.
 */
export async function supersededPreparationFields(orgId: string, siteId: string, config: DomainConfiguration, publicationId: string): Promise<Partial<DomainConfiguration> | null> {
  if (!hasPreparationLeftovers(config) || config.candidate?.id === publicationId) return null;
  return clearedPreparationFields(orgId, siteId, config);
}

/** The audit line of a clearing, by the guide's refresh or by the publication that replaced the candidate. */
export function logStalePreparationCleared(orgId: string, siteId: string, candidateId: string | null, by: 'refresh' | 'publication', publicationId?: string) {
  console.info(JSON.stringify({ event: 'domain_stale_preparation_cleared', org_id: orgId, site_id: siteId, candidate_id: candidateId, by, ...(publicationId ? { publication_id: publicationId } : {}) }));
}

export interface ClearStalePreparationResult {
  cleared: boolean;
  candidate_id: string | null;
  /** Why nothing was cleared although the settings carry a domain change: it belongs to the live publication. */
  kept?: 'current_publication';
}

/**
 * The guide's refresh on a live Site: clear a stale candidate and its preparations. Idempotent: a live Site with
 * nothing left answers `cleared: false`, and so does one whose candidate is its live publication (`kept`). `expected`
 * is what the caller last read: a `revision` or `candidate_id` that no longer matches refuses instead of clearing
 * something the caller has not seen. Never builds, publishes, calls the provider or changes DNS, and never changes
 * the domain revision, so a publication that finishes at the same time is not refused.
 */
export async function clearStalePreparation(orgId: string, siteId: string, expected: { revision?: unknown; candidate_id?: unknown } = {}): Promise<ClearStalePreparationResult> {
  const config = await getSiteDomains(orgId, siteId);
  if (config.state !== 'live') {
    throw new ConnectionError('Refresh applies to a domain change that is published and waits for approval, or to a live site that still carries an earlier domain change. Prepare the domain change instead.', 409, 'domain_refresh_not_applicable');
  }
  const conflict = () => new ConnectionError('Domain settings changed. Reload before refreshing.', 409, 'domain_revision_conflict');
  if (typeof expected.revision === 'string' && expected.revision !== config.revision) throw conflict();
  const status = await stalePreparationStatus(orgId, siteId, config);
  // Nothing left, as after an earlier clearing: the answer of a repeated call, whatever candidate it still names.
  if (!status.leftovers) return { cleared: false, candidate_id: null };
  if (typeof expected.candidate_id === 'string' && expected.candidate_id !== status.candidate_id) throw conflict();
  if (status.hold === 'publication_in_progress') {
    throw new ConnectionError('A publication of this site is in progress. Wait for it to finish: it clears an earlier domain change itself when it goes live. Refresh again afterwards if needed.', 409, 'publication_in_progress');
  }
  if (status.hold === 'rollback_available') {
    throw new ConnectionError('The traffic switch of the current publication can still be restored (rollback), so its preparation is kept. It is cleared when a newer publication replaces it.', 409, 'domain_rollback_available', { candidate_id: status.candidate_id });
  }
  if (status.hold === 'current_publication') return { cleared: false, candidate_id: status.candidate_id, kept: 'current_publication' };
  const store = getStore();
  const saved = await store.compareAndUpdateDoc<DomainConfiguration>(siteDomainConfigPath(orgId, siteId),
    current => current.state === 'live' && current.revision === config.revision && (current.candidate?.id ?? null) === status.candidate_id &&
      (current.published?.publication_id ?? null) === (config.published?.publication_id ?? null),
    await clearedPreparationFields(orgId, siteId, config) as Record<string, unknown>);
  if (!saved) throw conflict();
  // A candidate still parked for an approval that can no longer be given ends here, as when its settings change.
  if (config.candidate?.job_id) await store.compareAndUpdateDoc<any>(paths.deploy(orgId, siteId, config.candidate.job_id),
    job => job.status === 'running' && job.phase === PARKED_PHASE,
    { status: 'failed', phase: 'superseded', finished_at: new Date().toISOString(), error: SUPERSEDED_ON_LIVE_SITE });
  logStalePreparationCleared(orgId, siteId, status.candidate_id, 'refresh');
  return { cleared: true, candidate_id: status.candidate_id };
}
