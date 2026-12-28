import PublishingDomainOnboarding from './PublishingDomainOnboarding';
import { useEffect, useState } from 'react';
import { withoutToolReferences as forPeople } from '../lib/publishing/customer-messages';
import { dangerConfirmation, confirmInPage } from '../lib/confirm-dialog';
import { coreT, ENGLISH, type Labels } from './publishing-text';

type Guide = { previous_hosts?: Array<{ host: string; target_host: string; mode: 'redirect' | 'noindex'; status: string; message: string; issue?: { code: string; remedy: string } | null }>; title: string; revision: string; state: string; current_phase: string; traffic_live: boolean; next_action: string; can_prepare?: boolean; published_main?: boolean; elapsed_seconds?: number | null; candidate?: { id: string }; cutover?: { state: string; errors: string[] } | null; checks: Array<{ id: string; status: string; message: string; details?: { status?: string } }>;
  preparation?: { validation_blocker?: { resolution: string } }; switch_summary: { interruption: string; rollback: string; validation_timeout_minutes: number; previous_host?: { message: string } | null }; };

export const DOMAIN_NO_PUBLISH_TEXT = ENGLISH('core.domain_guide.no_publish');

/** A single visible journey; polling only refreshes status and never advances a traffic action. */
export default function PublishingDomainGuide({ siteId, canPublish = true, labels }: { siteId: string; canPublish?: boolean; labels?: Labels }) {
  const t = coreT(labels);
  const cancelLabel = t('core.common.cancel');
  const endpoint = `/api/sites/${encodeURIComponent(siteId)}/publishing/domain-guide`;
  const [guide, setGuide] = useState<Guide | null>(null), [error, setError] = useState(''), [busy, setBusy] = useState(false), [notice, setNotice] = useState('');
  const [review, setReview] = useState(false), [accept, setAccept] = useState(false);
  async function load() {
    const response = await fetch(endpoint, { cache: 'no-store' }), body = await response.json();
    if (!response.ok) throw new Error(body.error || t('core.domain_guide.check_failed'));
    if (!Array.isArray(body.checks)) throw new Error(t('core.domain_guide.checklist_failed'));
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
        const body = await response.json(); if (!response.ok) throw new Error(body.error || t('core.domain_guide.action_failed'));
        result = body;
      }
      await load(); setReview(false); setAccept(false);
      setNotice(t(action === 'check' ? 'core.domain_guide.notice.check' : action === 'refresh' ? result.stale_preparation ? result.stale_preparation.cleared ? 'core.domain_guide.notice.cleared' : result.stale_preparation.kept ? 'core.domain_guide.notice.kept' : 'core.domain_guide.notice.nothing_to_clear' : 'core.domain_guide.notice.refreshed' : action === 'prepare' ? result.reused_candidate ? 'core.domain_guide.notice.reused' : result.already_running ? 'core.domain_guide.notice.already_running' : 'core.domain_guide.notice.started' : action === 'rollback' ? 'core.domain_guide.notice.rollback' : action === 'retry_validation' ? 'core.domain_guide.notice.retry_validation' : action === 'repair_previous_host_redirects' ? (result.remaining?.length || result.implicit_redirects?.some(item => item.status !== 'verified') ? 'core.domain_guide.notice.redirects_remaining' : 'core.domain_guide.notice.redirects_done') : 'core.domain_guide.notice.approved'));
    } catch (err) { setError(err instanceof Error ? err.message : t('core.domain_guide.action_failed')); }
    finally { setBusy(false); }
  }
  /** Release a domain that moved elsewhere: a dry run shows what the live checks found, then the person confirms the host. */
  async function releaseDomain() {
    setBusy(true); setError(''); setNotice('');
    const release = `/api/sites/${encodeURIComponent(siteId)}/publishing/domains/release`;
    const post = async (body: Record<string, unknown>) => {
      const response = await fetch(release, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const result = await response.json(); if (!response.ok) throw new Error(result.error || t('core.domain_guide.release_failed'));
      return result as { message: string; would_release?: string[]; evidence?: { website_hosts: string[] } };
    };
    try {
      const check = await post({ dry_run: true });
      const host = check.evidence?.website_hosts[0];
      if (!host || !check.would_release?.length) { setNotice(check.message); return; }
      if (!await confirmInPage({ ...dangerConfirmation(t('core.domain_guide.release_title', { hosts: check.would_release.join(', ') }), t('core.domain_guide.release_body', { host }), t('core.domain_guide.release_confirm')), cancelLabel })) return;
      const done = await post({ confirm_website_host: host });
      window.dispatchEvent(new Event('typeroll:site-domains-changed'));
      await load(); setNotice(done.message);
    } catch (err) { setError(err instanceof Error ? err.message : t('core.domain_guide.release_failed')); }
    finally { setBusy(false); }
  }
  const canRelease = guide?.next_action === 'remove_other_host' || !!guide?.checks.some(check => check.id.startsWith('pages_domain:') && check.details?.status === 'missing');
  const needsWindow = guide?.preparation?.validation_blocker?.resolution === 'accept_validation_window';
  return <section className="stack" aria-labelledby="domain-guide-title" style={{ border: '1px solid var(--color-border)', padding: '1.25rem', borderRadius: 'var(--radius-lg, 12px)' }}>
    <h3 id="domain-guide-title">{guide?.title ?? t('core.domain_guide.title')}</h3>
    <p role="status"><strong>{guide?.traffic_live ? t('core.domain_guide.live') : t('core.domain_guide.not_live')}</strong>{guide && <> · {guide.current_phase}</>}</p>
    {guide && ['preparing', 'distributing'].includes(guide.state) && <p className="muted">{guide.elapsed_seconds != null ? `${t('core.domain_guide.elapsed', { minutes: Math.floor(guide.elapsed_seconds / 60) })} ` : ''}{t('core.domain_guide.progress')}</p>}
    {error && <p role="alert">{error}</p>}{notice && <p role="status">{notice}</p>}
    <ol className="stack" style={{ paddingInlineStart: '1.25rem', overflowWrap: 'anywhere' }}>{guide?.checks.map(check => <li key={check.id}><strong>{t(check.status === 'ready' ? 'core.domain_guide.check.ready' : check.status === 'waiting' ? 'core.domain_guide.check.waiting' : check.status === 'info' ? 'core.domain_guide.check.info' : 'core.domain_guide.check.action')}</strong> — {forPeople(check.message)}</li>)}</ol>
    {!!guide?.previous_hosts?.length && <section aria-label={t('core.domain_guide.previous')} className="stack">
      <h4>{t('core.domain_guide.previous')}</h4>
      {guide.previous_hosts.map(host => <div key={host.host} style={{ overflowWrap: 'anywhere' }}>
        <strong>{host.host}</strong><p>{host.status === 'pending' ? t('core.domain_guide.host.pending') : host.mode === 'redirect' ? `301 → ${host.target_host}` : t('core.domain_guide.host.noindex')}</p>
        <p className="muted">{forPeople(host.message)}</p>
        {host.mode !== 'redirect' && host.issue?.remedy && <p className="muted">{forPeople(host.issue.remedy)}</p>}
      </div>)}
    </section>}
    <PublishingDomainOnboarding siteId={siteId} labels={labels} />
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '.75rem' }}>
      <button type="button" className="btn" disabled={busy} onClick={() => void action('check')}>{t('core.domain_guide.refresh_checks')}</button>
      {guide?.next_action === 'publish_first' && <a className="btn btn-primary" href={`/app/sites/${encodeURIComponent(siteId)}`}>{t('core.domain_guide.publish_first')}</a>}
      {guide?.next_action === 'prepare' && <p>{t('core.domain_guide.prepare_text')}</p>}
      {canPublish && guide?.next_action === 'refresh' && <button type="button" className="btn" disabled={busy} onClick={() => void action('refresh')}>{t('core.domain_guide.refresh_setup')}</button>}
      {canPublish && guide?.next_action === 'prepare' && <button type="button" className="btn btn-primary" disabled={busy || guide.can_prepare === false} onClick={() => void action('prepare')}>{t('core.domain_guide.prepare')}</button>}
      {canPublish && guide?.next_action === 'resolve_noindex' && <div className="stack" role="region" aria-label={t('core.domain_guide.visibility')}>
        <p>{guide.checks.find(check => check.id === 'candidate_noindex')?.message ?? t('core.domain_guide.noindex_default')}</p>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '.75rem' }}>
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void action('prepare', { confirm_disable_noindex: true })}>{t('core.domain_guide.noindex_off')}</button>
          <button type="button" className="btn" disabled={busy} onClick={async () => { if (await confirmInPage({ title: t('core.domain_guide.keep_hidden_title'), body: [t('core.domain_guide.keep_hidden_body')], confirmLabel: t('core.domain_guide.keep_hidden_confirm'), cancelLabel })) void action('prepare', { allow_noindex_launch: true }); }}>{t('core.domain_guide.keep_hidden')}</button>
        </div>
      </div>}
      {guide?.next_action === 'retry_validation' && <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void action('retry_validation')}>{t('core.domain_guide.retry_validation')}</button>}
      {canRelease && <button type="button" className="btn" disabled={busy} onClick={() => void releaseDomain()}>{t('core.domain_guide.release')}</button>}
      {guide?.next_action === 'repair_previous_host_redirects' && <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void action('repair_previous_host_redirects')}>{t('core.domain_guide.repair')}</button>}
      {canPublish && guide?.next_action === 'approve' && <button type="button" className="btn btn-primary" disabled={busy} onClick={() => setReview(true)}>{t('core.domain_guide.review')}</button>}
      {canPublish && guide?.cutover && guide.cutover.state !== 'rolled_back' && <button type="button" className="btn" disabled={busy} onClick={async () => { if (await confirmInPage({ ...dangerConfirmation(t('core.domain_guide.restore_title'), t('core.domain_guide.restore_body'), t('core.domain_guide.restore')), cancelLabel })) void action('rollback'); }}>{t('core.domain_guide.restore')}</button>}
    </div>
    {!canPublish && guide && (['prepare', 'refresh', 'resolve_noindex', 'approve'].includes(guide.next_action) || (guide.cutover && guide.cutover.state !== 'rolled_back')) && <p className="muted" role="note">{t('core.domain_guide.no_publish')}</p>}
    {canPublish && review && guide && <div className="stack" role="region" aria-label={t('core.domain_guide.review')}>
      <h4>{t('core.domain_guide.switch_heading')}</h4><p>{guide.switch_summary.interruption}</p>{guide.switch_summary.previous_host && <p role="note"><strong>{t('core.domain_guide.previous_host')}</strong> {forPeople(guide.switch_summary.previous_host.message)}</p>}<p>{guide.switch_summary.rollback}</p>
      <p>{t('core.domain_guide.window', { minutes: guide.switch_summary.validation_timeout_minutes })}</p>
      {needsWindow && <label><input type="checkbox" checked={accept} onChange={event => setAccept(event.target.checked)} /> {t('core.domain_guide.accept_window')}</label>}
      <button type="button" className="btn btn-primary" disabled={busy || !!needsWindow && !accept} onClick={() => void action('approve')}>{t('core.domain_guide.approve')}</button>
      <button type="button" className="btn" onClick={() => setReview(false)}>{cancelLabel}</button>
    </div>}
  </section>;
}
