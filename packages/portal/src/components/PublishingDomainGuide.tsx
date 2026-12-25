import PublishingDomainOnboarding from './PublishingDomainOnboarding';
import { useEffect, useState } from 'react';
import { withoutToolReferences as forPeople } from '../lib/publishing/customer-messages';
import { dangerConfirmation, confirmInPage } from '../lib/confirm-dialog';

type Guide = { previous_hosts?: Array<{ host: string; target_host: string; mode: 'redirect' | 'noindex'; status: string; message: string; issue?: { code: string; remedy: string } | null }>; title: string; revision: string; state: string; current_phase: string; traffic_live: boolean; next_action: string; can_prepare?: boolean; published_main?: boolean; elapsed_seconds?: number | null; candidate?: { id: string }; cutover?: { state: string; errors: string[] } | null; checks: Array<{ id: string; status: string; message: string; details?: { status?: string } }>;
  preparation?: { validation_blocker?: { resolution: string } }; switch_summary: { interruption: string; rollback: string; validation_timeout_minutes: number; previous_host?: { message: string } | null }; };

export const DOMAIN_NO_PUBLISH_TEXT = 'Publishing for the new domain and switching or restoring its traffic need the publish permission. Ask someone who can publish this site.';

/** A single visible journey; polling only refreshes status and never advances a traffic action. */
export default function PublishingDomainGuide({ siteId, canPublish = true }: { siteId: string; canPublish?: boolean }) {
  const endpoint = `/api/sites/${encodeURIComponent(siteId)}/publishing/domain-guide`;
  const [guide, setGuide] = useState<Guide | null>(null), [error, setError] = useState(''), [busy, setBusy] = useState(false), [notice, setNotice] = useState('');
  const [review, setReview] = useState(false), [accept, setAccept] = useState(false);
  async function load() {
    const response = await fetch(endpoint, { cache: 'no-store' }), body = await response.json();
    if (!response.ok) throw new Error(body.error || 'Could not check domain migration.');
    if (!Array.isArray(body.checks)) throw new Error('The domain checklist could not be loaded. Reload and try again.');
    setGuide(body);
  }
  useEffect(() => { let cancelled = false; void load().catch(err => { if (!cancelled) setError(err.message); }); return () => { cancelled = true; }; }, [endpoint]);
  useEffect(() => {
    const changed = () => { void load().catch(err => setError(err.message)); };
    window.addEventListener('typeroll:site-domains-changed', changed);
    return () => window.removeEventListener('typeroll:site-domains-changed', changed);
  }, [endpoint]);
  useEffect(() => {
    if (!guide || !['preparing', 'distributing'].includes(guide.state)) return;
    const timer = setInterval(() => { void load().catch(err => setError(err.message)); }, 15000);
    return () => clearInterval(timer);
  }, [endpoint, guide?.state]);
  async function action(action: string, extra: Record<string, unknown> = {}) {
    if (!guide) return;
    setBusy(true); setError(''); setNotice('');
    try {
      let result: { stale_preparation?: { cleared: boolean; kept?: string }; reused_candidate?: boolean; already_running?: boolean; repaired?: string[]; remaining?: unknown[]; implicit_redirects?: Array<{ status: string }> } = {};
      if (action !== 'check') {
        const response = await fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action, revision: guide.revision, candidate_id: guide.candidate?.id, ...(action === 'approve' ? { accept_validation_window: accept } : {}), ...extra }) });
        const body = await response.json(); if (!response.ok) throw new Error(body.error || 'The domain action failed.');
        result = body;
      }
      await load(); setReview(false); setAccept(false);
      setNotice(action === 'check' ? 'Checks refreshed. Review the current status below.' : action === 'refresh' ? result.stale_preparation ? result.stale_preparation.cleared ? 'The earlier domain change was cleared from the domain settings. No build, publication or DNS change was started.' : result.stale_preparation.kept ? 'The site is live and its domain settings belong to the current publication, so nothing was cleared.' : 'The site is live and nothing was left to clear.' : 'Domain setup checked again with Cloudflare. No build or DNS change was started.' : action === 'prepare' ? result.reused_candidate ? 'Domain setup refreshed. The same main publication is retained; no build or DNS change was started.' : result.already_running ? 'Publication is already in progress. Follow its status here; no duplicate build was started.' : 'Publishing for the new domain started. This replaces the site at its current address. DNS is unchanged.' : action === 'rollback' ? 'Restoration requested. Typeroll checks for intervening DNS edits before restoring.' : action === 'retry_validation' ? 'Cloudflare Pages validation was checked and retried where needed. Review the current status below.' : action === 'repair_previous_host_redirects' ? (result.remaining?.length || result.implicit_redirects?.some(item => item.status !== 'verified') ? 'Some previous or www addresses still have no redirect. Follow the steps shown for each one, then repair again.' : 'Previous and www addresses now redirect to the website. No build or DNS change was made.') : 'Switch approved. This is not live until public verification succeeds.');
    } catch (err) { setError(err instanceof Error ? err.message : 'The domain action failed.'); }
    finally { setBusy(false); }
  }
  /** Release a domain that moved elsewhere: a dry run shows what the live checks found, then the person confirms the host. */
  async function releaseDomain() {
    setBusy(true); setError(''); setNotice('');
    const release = `/api/sites/${encodeURIComponent(siteId)}/publishing/domains/release`;
    const post = async (body: Record<string, unknown>) => {
      const response = await fetch(release, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const result = await response.json(); if (!response.ok) throw new Error(result.error || 'The domain could not be released.');
      return result as { message: string; would_release?: string[]; evidence?: { website_hosts: string[] } };
    };
    try {
      const check = await post({ dry_run: true });
      const host = check.evidence?.website_hosts[0];
      if (!host || !check.would_release?.length) { setNotice(check.message); return; }
      if (!await confirmInPage(dangerConfirmation(`Release ${check.would_release.join(', ')} from this site?`, `Typeroll checked that this site no longer serves ${host}. The site's domain settings are cleared and it publishes at its generated address again. Nothing is changed at Cloudflare.`, 'Release domain'))) return;
      const done = await post({ confirm_website_host: host });
      window.dispatchEvent(new Event('typeroll:site-domains-changed'));
      await load(); setNotice(done.message);
    } catch (err) { setError(err instanceof Error ? err.message : 'The domain could not be released.'); }
    finally { setBusy(false); }
  }
  const canRelease = guide?.next_action === 'remove_other_host' || !!guide?.checks.some(check => check.id.startsWith('pages_domain:') && check.details?.status === 'missing');
  const needsWindow = guide?.preparation?.validation_blocker?.resolution === 'accept_validation_window';
  return <section className="stack" aria-labelledby="domain-guide-title" style={{ border: '1px solid var(--color-border)', padding: '1.25rem', borderRadius: 'var(--radius-lg, 12px)' }}>
    <h3 id="domain-guide-title">{guide?.title ?? 'Move your site to a domain'}</h3>
    <p role="status"><strong>{guide?.traffic_live ? 'Live and verified' : 'Traffic has not been confirmed live'}</strong>{guide && <> · {guide.current_phase}</>}</p>
    {guide && ['preparing', 'distributing'].includes(guide.state) && <p className="muted">{guide.elapsed_seconds != null ? `${Math.floor(guide.elapsed_seconds / 60)} min elapsed. ` : ''}The completion time depends on the build and provider checks; this page updates automatically.</p>}
    {error && <p role="alert">{error}</p>}{notice && <p role="status">{notice}</p>}
    <ol className="stack" style={{ paddingInlineStart: '1.25rem', overflowWrap: 'anywhere' }}>{guide?.checks.map(check => <li key={check.id}><strong>{check.status === 'ready' ? '✓ Ready' : check.status === 'waiting' ? '◷ Waiting' : check.status === 'info' ? 'Note' : 'Action needed'}</strong> — {forPeople(check.message)}</li>)}</ol>
    {!!guide?.previous_hosts?.length && <section aria-label="Previous website addresses" className="stack">
      <h4>Previous website addresses</h4>
      {guide.previous_hosts.map(host => <div key={host.host} style={{ overflowWrap: 'anywhere' }}>
        <strong>{host.host}</strong><p>{host.status === 'pending' ? 'Not verified' : host.mode === 'redirect' ? `301 → ${host.target_host}` : 'Noindex protection · redirect needs attention'}</p>
        <p className="muted">{forPeople(host.message)}</p>
        {host.mode !== 'redirect' && host.issue?.remedy && <p className="muted">{forPeople(host.issue.remedy)}</p>}
      </div>)}
    </section>}
    <PublishingDomainOnboarding siteId={siteId} />
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '.75rem' }}>
      <button type="button" className="btn" disabled={busy} onClick={() => void action('check')}>Refresh checks</button>
      {guide?.next_action === 'publish_first' && <a className="btn btn-primary" href={`/app/sites/${encodeURIComponent(siteId)}`}>Publish your site first</a>}
      {guide?.next_action === 'prepare' && <p>This republishes the last published content with the new website and media addresses, replacing the site at its current address. Newer unpublished edits are excluded. DNS changes separately afterward; links using the new addresses may not work until then.</p>}
      {canPublish && guide?.next_action === 'refresh' && <button type="button" className="btn" disabled={busy} onClick={() => void action('refresh')}>Refresh domain setup</button>}
      {canPublish && guide?.next_action === 'prepare' && <button type="button" className="btn btn-primary" disabled={busy || guide.can_prepare === false} onClick={() => void action('prepare')}>Publish for the new domain</button>}
      {canPublish && guide?.next_action === 'resolve_noindex' && <div className="stack" role="region" aria-label="Search engine visibility">
        <p>{guide.checks.find(check => check.id === 'candidate_noindex')?.message ?? 'This site tells search engines not to index it.'}</p>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '.75rem' }}>
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void action('prepare', { confirm_disable_noindex: true })}>Turn off noindex and publish for the new domain</button>
          <button type="button" className="btn" disabled={busy} onClick={async () => { if (await confirmInPage({ title: 'Keep the site hidden from search engines on the new domain?', body: ['The site is published for the new domain. You can turn indexing on later in Site settings and publish again.'], confirmLabel: 'Keep it hidden and publish' })) void action('prepare', { allow_noindex_launch: true }); }}>Keep it hidden on purpose</button>
        </div>
      </div>}
      {guide?.next_action === 'retry_validation' && <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void action('retry_validation')}>Retry validation</button>}
      {canRelease && <button type="button" className="btn" disabled={busy} onClick={() => void releaseDomain()}>Release this domain</button>}
      {guide?.next_action === 'repair_previous_host_redirects' && <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void action('repair_previous_host_redirects')}>Repair address redirects</button>}
      {canPublish && guide?.next_action === 'approve' && <button type="button" className="btn btn-primary" disabled={busy} onClick={() => setReview(true)}>Review traffic switch</button>}
      {canPublish && guide?.cutover && guide.cutover.state !== 'rolled_back' && <button type="button" className="btn" disabled={busy} onClick={async () => { if (await confirmInPage(dangerConfirmation('Restore previous traffic?', 'The DNS records saved before this traffic switch are restored. Later external edits will be reported instead of overwritten.', 'Restore previous traffic'))) void action('rollback'); }}>Restore previous traffic</button>}
    </div>
    {!canPublish && guide && (['prepare', 'refresh', 'resolve_noindex', 'approve'].includes(guide.next_action) || (guide.cutover && guide.cutover.state !== 'rolled_back')) && <p className="muted" role="note">{DOMAIN_NO_PUBLISH_TEXT}</p>}
    {canPublish && review && guide && <div className="stack" role="region" aria-label="Review traffic switch">
      <h4>Switch DNS to the current publication</h4><p>{guide.switch_summary.interruption}</p>{guide.switch_summary.previous_host && <p role="note"><strong>Previous host:</strong> {forPeople(guide.switch_summary.previous_host.message)}</p>}<p>{guide.switch_summary.rollback}</p>
      <p>Automatic validation window: {guide.switch_summary.validation_timeout_minutes} minutes from the traffic change. DNS propagation may outlast a rollback.</p>
      {needsWindow && <label><input type="checkbox" checked={accept} onChange={event => setAccept(event.target.checked)} /> I accept that the website may be unavailable until Cloudflare validates it.</label>}
      <button type="button" className="btn btn-primary" disabled={busy || !!needsWindow && !accept} onClick={() => void action('approve')}>Approve and switch traffic</button>
      <button type="button" className="btn" onClick={() => setReview(false)}>Cancel</button>
    </div>}
  </section>;
}
