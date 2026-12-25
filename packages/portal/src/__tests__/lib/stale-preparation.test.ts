// A live Site that still carries the candidate and preparations of a finished or abandoned domain change:
// when they are stale, and that clearing them touches nothing but those fields.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { paths } from '@typeroll/shared';
import { getStore } from '../../lib/datastore';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { approveDomainCutover, getSiteDomains, saveSiteDomains, siteDomainConfigPath, type DomainConfiguration } from '../../lib/publishing/domain-config';
import { requestDomainRollback } from '../../lib/publishing/domain-cutover-journal';
import { clearStalePreparation, hasPreparationLeftovers, stalePreparationStatus, supersededPreparationFields } from '../../lib/publishing/stale-preparation';
import { hiddenLaunchAccepted } from '../../lib/publishing/launch-robots';

// The website host may be an apex, a www name or any other subdomain, also one several levels below the zone.
const HOSTS = ['example.com', 'www.example.com', 'blog.example.com', 'docs.eu.example.com'];
const CONFIG = siteDomainConfigPath('org', 'site');
const TARGET = `${paths.site('org', 'site')}/publishing_targets/main`;
const JOURNAL = (candidate: string) => `${paths.site('org', 'site')}/domain_cutovers/${candidate}`;
const preparation = (host: string) => ({ hostname: host, provider_status: 'active', certificate_ready: true, dns_fingerprint: 'reviewed', action: 'approve_cutover' as const, has_existing_traffic: true,
  requirements: [{ phase: 'traffic' as const, type: 'CNAME' as const, name: host, content: 'project.pages.dev', proxied: true, status: 'required' as const }] });

/** A live Site on `host` whose settings still carry an old candidate; a later publication `current` is what it serves. */
async function liveWithLeftovers(host: string, change: Record<string, unknown> = {}) {
  const hosts = { website_host: host, media_host: null, media_path_prefix: '' };
  await getStore().setDoc(CONFIG, { revision: 'rev', desired: hosts, active: hosts, active_dns_mode: 'automatic', dns_mode: 'automatic', media_aliases: [], state: 'live',
    published: { hosts, dns_mode: 'automatic', publication_id: 'current', job_id: 'current-job' },
    candidate: { id: 'old', job_id: 'old-job', revision: 'rev', commit: 'c', deployment_id: 'd', verified_at: '2026-11-01T00:00:00.000Z' },
    preparation: preparation(host), preparation_checked_at: '2026-11-01T00:00:00.000Z', cutover_approved_revision: null, approved_preparation: null,
    serving_check: { status: 'serving', publication_id: 'current', website_host: host, job_id: 'current-job', live_at: '2026-11-02T00:00:00.000Z', checked_at: '2026-12-01T00:00:00.000Z', next_check_at: null, hosts: [] },
    ...change });
  await getStore().setDoc(TARGET, { job_id: null, lease_id: null, lease_until: 0, last_publication: { publication_id: 'current', snapshot_job_id: 'current-job' } });
  await getStore().setDoc(paths.deploy('org', 'site', 'old-job'), { version_id: 'main', status: 'failed', phase: 'superseded', publication_intent: 'domain_prepare' });
  await getStore().setDoc(paths.deploy('org', 'site', 'current-job'), { version_id: 'main', status: 'succeeded', phase: 'live' });
}
const config = () => getStore().getDoc<DomainConfiguration>(CONFIG) as Promise<DomainConfiguration>;

beforeEach(async () => {
  makeTmpFixtures(); await resetDatastore();
  await getStore().setDoc(paths.site('org', 'site'), { name: 'Site', publishing_mode: 'customer_git' });
});

describe('clearStalePreparation', () => {
  it.each(HOSTS)('clears the candidate and preparation of a live site on %s and leaves everything else as it was', async host => {
    await liveWithLeftovers(host, { approved_previous_host_preparations: [{ host: 'old.example.net', target_host: host, message: 'kept' }], previous_hosts: [{ host: 'old.example.net' }] });
    const before = await config();
    expect(await stalePreparationStatus('org', 'site', before)).toEqual({ leftovers: true, stale: true, hold: null, candidate_id: 'old', unapproved: true });
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    expect(await clearStalePreparation('org', 'site')).toEqual({ cleared: true, candidate_id: 'old' });
    const after = await config();
    expect(after).toMatchObject({ state: 'live', revision: 'rev', candidate: null, preparation: null, media_preparation: null, redirect_preparations: null, previous_host_preparations: null,
      approved_preparation: null, approved_media_preparation: null, approved_redirect_preparations: null, cutover_approved_revision: null, approved_validation_window: null, preparation_checked_at: null });
    // Hosts, the publication, the serving check and what later publications read about previous addresses are untouched.
    for (const field of ['desired', 'active', 'published', 'dns_mode', 'active_dns_mode', 'media_aliases', 'serving_check', 'previous_hosts', 'approved_previous_host_preparations'] as const) {
      expect(after[field]).toEqual(before[field]);
    }
    expect(hasPreparationLeftovers(after)).toBe(false);
    // Nothing was published, queued or changed on the target.
    expect((await getStore().listDocs(paths.deploys('org', 'site'))).map(job => job.id).sort()).toEqual(['current-job', 'old-job']);
    expect(await getStore().getDoc(TARGET)).toMatchObject({ job_id: null, last_publication: { publication_id: 'current' } });
    expect(await getStore().getDoc(paths.deploy('org', 'site', 'old-job'))).toMatchObject({ status: 'failed', phase: 'superseded' });
    // The caller's own read is accepted when it still matches.
    await liveWithLeftovers(host);
    expect(await clearStalePreparation('org', 'site', { revision: 'rev', candidate_id: 'old' })).toEqual({ cleared: true, candidate_id: 'old' });
    // Audited like the alarms of the serving check: one structured log line.
    expect(info.mock.calls.map(([line]) => JSON.parse(String(line)))).toContainEqual({ event: 'domain_stale_preparation_cleared', org_id: 'org', site_id: 'site', candidate_id: 'old', by: 'refresh' });
    info.mockRestore();
  });

  it('is idempotent: a second call, and a live site with nothing pending, clear nothing', async () => {
    await liveWithLeftovers('blog.example.com');
    expect((await clearStalePreparation('org', 'site')).cleared).toBe(true);
    const once = await config();
    expect(await clearStalePreparation('org', 'site')).toEqual({ cleared: false, candidate_id: null });
    expect(await config()).toEqual(once);
    expect(await stalePreparationStatus('org', 'site', once)).toEqual({ leftovers: false, stale: false, hold: null, candidate_id: null, unapproved: false });
  });

  // After a switch with external DNS there is no journal, and the candidate is the live publication: its preparation
  // is what read_publishing_domains and Publishing show as the DNS records to apply. It is current, not stale.
  it.each(['external', 'automatic'] as const)('keeps a candidate that is the live publication without a journaled switch (%s DNS), with its DNS instructions', async dns_mode => {
    const hosts = { website_host: 'blog.example.com', media_host: null, media_path_prefix: '' };
    const redirects = [{ host: 'www.blog.example.com', requirements: [{ phase: 'traffic', type: 'CNAME', name: 'www.blog.example.com', content: 'blog.example.com', proxied: true, status: 'required' }] }];
    await liveWithLeftovers('blog.example.com', { dns_mode, active_dns_mode: dns_mode, published: { hosts, dns_mode, publication_id: 'old', job_id: 'old-job' },
      redirect_preparations: redirects, cutover_approved_revision: 'rev', approved_preparation: preparation('blog.example.com') });
    await getStore().updateDoc(TARGET, { last_publication: { publication_id: 'old', snapshot_job_id: 'old-job' } });
    const before = await config();
    expect(await stalePreparationStatus('org', 'site', before)).toEqual({ leftovers: true, stale: false, hold: 'current_publication', candidate_id: 'old', unapproved: false });
    expect(await clearStalePreparation('org', 'site')).toEqual({ cleared: false, candidate_id: 'old', kept: 'current_publication' });
    expect(await config()).toEqual(before);
    expect((await config()).preparation!.requirements).toHaveLength(1);
    // The same when only one of the two records of the live publication names it.
    await getStore().updateDoc(TARGET, { last_publication: { publication_id: 'other', snapshot_job_id: 'other-job' } });
    expect(await stalePreparationStatus('org', 'site', before)).toMatchObject({ stale: false, hold: 'current_publication' });
    // A newer publication is what makes it stale; it was approved, so nothing is announced.
    await getStore().updateDoc(CONFIG, { published: { hosts, dns_mode, publication_id: 'current', job_id: 'current-job' } });
    expect(await stalePreparationStatus('org', 'site', await config())).toEqual({ leftovers: true, stale: true, hold: null, candidate_id: 'old', unapproved: false });
    expect((await clearStalePreparation('org', 'site')).cleared).toBe(true);
  });

  it('refuses a caller whose revision or candidate is not what is stored, and stays repeatable after a clearing', async () => {
    await liveWithLeftovers('blog.example.com');
    const before = await config();
    await expect(clearStalePreparation('org', 'site', { revision: 'earlier', candidate_id: 'old' })).rejects.toMatchObject({ status: 409, code: 'domain_revision_conflict' });
    await expect(clearStalePreparation('org', 'site', { revision: 'rev', candidate_id: 'another' })).rejects.toMatchObject({ status: 409, code: 'domain_revision_conflict' });
    expect(await config()).toEqual(before);
    expect((await clearStalePreparation('org', 'site', { revision: 'rev', candidate_id: 'old' })).cleared).toBe(true);
    // The same call again, still naming the cleared candidate, finds nothing and says so.
    expect(await clearStalePreparation('org', 'site', { revision: 'rev', candidate_id: 'old' })).toEqual({ cleared: false, candidate_id: null });
  });

  it('leaves nothing for approve or rollback to act on right after a clearing', async () => {
    await liveWithLeftovers('blog.example.com');
    await getStore().setDoc(JOURNAL('old'), { revision: 'rev', candidate_id: 'old', state: 'live', deadline_at: 0, entries: [], previous_active: null });
    expect((await clearStalePreparation('org', 'site')).cleared).toBe(true);
    const cleared = await config();
    const jobs = async () => (await getStore().listDocs(paths.deploys('org', 'site'))).map(job => [job.id, (job as any).status, (job as any).phase]).sort();
    const before = await jobs();
    await expect(approveDomainCutover('org', 'site', { revision: 'rev', candidate_id: 'old' }, { owner: true })).rejects.toMatchObject({ status: 409, code: 'domain_revision_conflict' });
    await expect(requestDomainRollback('org', 'site', cleared, { revision: 'rev', candidate_id: 'old' })).rejects.toMatchObject({ status: 409, code: 'domain_revision_conflict' });
    // Neither changed the settings, the target or a job: the site stays live as it is.
    expect(await config()).toEqual(cleared);
    expect(await jobs()).toEqual(before);
    expect(await getStore().getDoc(TARGET)).toMatchObject({ job_id: null, last_publication: { publication_id: 'current' } });
  });

  it.each(['unconfigured', 'declared', 'preparing', 'ready_to_switch', 'distributing', 'failed', 'outdated'] as const)('refuses a site that is %s: its domain change may still be acted on', async state => {
    await liveWithLeftovers('blog.example.com', { state });
    const before = await config();
    expect(await stalePreparationStatus('org', 'site', before)).toMatchObject({ stale: false, hold: 'not_live' });
    await expect(clearStalePreparation('org', 'site')).rejects.toMatchObject({ status: 409, code: 'domain_refresh_not_applicable' });
    expect(await config()).toEqual(before);
  });

  it('refuses while the candidate is the current publication and its journaled switch can still be restored', async () => {
    await liveWithLeftovers('blog.example.com', { cutover_approved_revision: 'rev', approved_preparation: preparation('blog.example.com') });
    await getStore().updateDoc(TARGET, { last_publication: { publication_id: 'old', snapshot_job_id: 'old-job' } });
    await getStore().setDoc(JOURNAL('old'), { revision: 'rev', candidate_id: 'old', state: 'live', deadline_at: 0, entries: [], previous_active: null });
    const before = await config();
    expect(await stalePreparationStatus('org', 'site', before)).toMatchObject({ stale: false, hold: 'rollback_available', candidate_id: 'old' });
    await expect(clearStalePreparation('org', 'site')).rejects.toMatchObject({ status: 409, code: 'domain_rollback_available', details: { candidate_id: 'old' } });
    expect(await config()).toEqual(before);
    // Once a newer publication replaced it, that switch can no longer be restored and the leftovers are stale.
    await getStore().updateDoc(TARGET, { last_publication: { publication_id: 'current', snapshot_job_id: 'current-job' } });
    expect((await clearStalePreparation('org', 'site')).cleared).toBe(true);
    // A switch that was rolled back leaves nothing to restore either.
    await liveWithLeftovers('blog.example.com');
    await getStore().updateDoc(TARGET, { last_publication: { publication_id: 'old', snapshot_job_id: 'old-job' } });
    await getStore().setDoc(JOURNAL('old'), { revision: 'rev', candidate_id: 'old', state: 'rolled_back', deadline_at: 0, entries: [], previous_active: null });
    expect(await stalePreparationStatus('org', 'site', await config())).toMatchObject({ stale: false, hold: 'current_publication' });
    expect(await clearStalePreparation('org', 'site')).toMatchObject({ cleared: false, kept: 'current_publication' });
  });

  it.each(['queued', 'running'])('refuses while a %s publication holds the main target', async status => {
    await liveWithLeftovers('blog.example.com');
    await getStore().setDoc(paths.deploy('org', 'site', 'next-job'), { version_id: 'main', status, phase: 'building' });
    await getStore().updateDoc(TARGET, { job_id: 'next-job' });
    const before = await config();
    expect(await stalePreparationStatus('org', 'site', before)).toMatchObject({ stale: false, hold: 'publication_in_progress' });
    await expect(clearStalePreparation('org', 'site')).rejects.toMatchObject({ status: 409, code: 'publication_in_progress' });
    expect(await config()).toEqual(before);
    // When it has finished, the same call clears.
    await getStore().updateDoc(paths.deploy('org', 'site', 'next-job'), { status: 'succeeded', phase: 'live' });
    await getStore().updateDoc(TARGET, { job_id: null });
    expect((await clearStalePreparation('org', 'site')).cleared).toBe(true);
  });

  it('refuses when the settings change between the read and the write', async () => {
    await liveWithLeftovers('blog.example.com');
    const store = getStore();
    const update = store.compareAndUpdateDoc.bind(store);
    vi.spyOn(store, 'compareAndUpdateDoc').mockImplementationOnce(async (path: string, predicate: any, data: any) => {
      // A domain change is saved in between: a new revision and no longer live.
      await store.updateDoc(CONFIG, { revision: 'next', state: 'declared' });
      return update(path, predicate, data);
    });
    await expect(clearStalePreparation('org', 'site')).rejects.toMatchObject({ status: 409, code: 'domain_revision_conflict' });
    expect(await config()).toMatchObject({ revision: 'next', state: 'declared', candidate: { id: 'old' }, preparation: { action: 'approve_cutover' } });
    vi.restoreAllMocks();
  });

  it('keeps the choice to launch hidden from search engines until the next domain change', async () => {
    await liveWithLeftovers('blog.example.com');
    await getStore().updateDoc(paths.deploy('org', 'site', 'old-job'), { allow_noindex_launch: true });
    expect(await hiddenLaunchAccepted('org', 'site', await config())).toBe(true);
    await clearStalePreparation('org', 'site');
    expect(await config()).toMatchObject({ candidate: null, hidden_launch_accepted: true });
    expect(await hiddenLaunchAccepted('org', 'site', await config())).toBe(true);
    // A new domain change starts without it.
    const saved = await saveSiteDomains('org', 'site', { revision: 'rev', website_host: 'docs.example.com', dns_mode: 'automatic' });
    expect(saved.hidden_launch_accepted ?? null).toBeNull();
    expect(await hiddenLaunchAccepted('org', 'site', await getSiteDomains('org', 'site'))).toBe(false);
  });
});

describe('supersededPreparationFields', () => {
  it('clears a candidate that the publication going live replaces, and keeps the candidate that is going live', async () => {
    await liveWithLeftovers('blog.example.com');
    const current = await config();
    expect(await supersededPreparationFields('org', 'site', current, 'old')).toBeNull();
    expect(await supersededPreparationFields('org', 'site', current, 'newer')).toMatchObject({ candidate: null, preparation: null, cutover_approved_revision: null });
    await clearStalePreparation('org', 'site');
    expect(await supersededPreparationFields('org', 'site', await config(), 'newer')).toBeNull();
  });
});
