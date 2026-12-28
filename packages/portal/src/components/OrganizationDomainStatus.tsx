import { useEffect, useRef, useState } from 'react';
import { CircleCheck, CircleX, Clock3 } from 'lucide-react';
import './OrganizationDomainSetup.css';
import type { OrganizationDomainStatus as Status } from '../lib/publishing/organization-domain-status';
import { coreT, localeOf, rich, type Labels } from './publishing-text';

export default function OrganizationDomainStatus({ status, checking, onRefresh, labels }: { status?: Status; checking: boolean; onRefresh: () => Promise<Status | undefined>; labels?: Labels }) {
  const t = coreT(labels);
  const stateLabel = (state: Status['state']) => t(`core.domain_status.state.${state}`);
  const time = (iso: string) => <time dateTime={iso}>{new Date(iso).toLocaleString(localeOf(labels))}</time>;
  const [feedback, setFeedback] = useState<{ status?: Status; error?: string } | null>(null);
  const feedbackRef = useRef<HTMLDivElement>(null);
  async function check() {
    if (checking) return;
    setFeedback(null);
    try {
      const result = await onRefresh();
      if (!result) throw new Error(t('core.domain_status.no_status_returned'));
      setFeedback({ status: result });
    } catch (error) {
      setFeedback({ error: error instanceof TypeError || error instanceof SyntaxError ? t('core.domain_status.unreachable') : error instanceof Error ? error.message : t('core.domain_status.check_failed') });
    }
  }
  useEffect(() => {
    if (!feedback) return;
    feedbackRef.current?.focus({ preventScroll: true });
    feedbackRef.current?.scrollIntoView({ block: 'nearest' });
  }, [feedback]);
  const state = feedback?.status?.state;
  const tone = state === 'active' ? 'ready' : state === 'pending' ? 'waiting' : 'error';
  const Icon = tone === 'ready' ? CircleCheck : tone === 'waiting' ? Clock3 : CircleX;
  const title = feedback?.error || state === 'check_failed' ? t('core.domain_status.title.check_failed') : state === 'active' ? t('core.domain_status.title.active') : state === 'pending' ? t('core.domain_status.title.pending') : state ? stateLabel(state) : '';
  return <div className="stack" style={{ minWidth: 0, overflowWrap: 'anywhere', borderTop: '1px solid var(--border)', paddingTop: '1rem' }}>
    <h3 style={{ fontSize: '1rem' }}>{t('core.domain_status.heading')}</h3>
    {status ? <>
      <p><strong>{stateLabel(status.state)}</strong></p>
      {status.hostname && <p>{rich(t('core.domain_status.media_host'), { host: <strong>{status.hostname}</strong> })}</p>}
      <p>{status.message}</p>
      <details><summary>{t('core.domain_status.details')}</summary>
      {status.account_name && <p className="muted">{rich(t('core.domain_status.account'), { account: <strong>{status.account_name}</strong> })}</p>}
      {status.public_bucket && <p className="muted">{rich(t('core.domain_status.bucket'), { bucket: <code>{status.public_bucket}</code> })}</p>}
      {(status.ownership || status.certificate) && <p className="muted">{t('core.domain_status.ownership', { ownership: status.ownership ?? t('core.domain_status.not_checked'), certificate: status.certificate ?? t('core.domain_status.not_checked') })}</p>}
      {status.zone && <p className="muted">{status.zone.name}: {status.zone.type === 'full' ? t('core.domain_status.zone.full') : status.zone.type === 'partial' ? t('core.domain_status.zone.partial') : t('core.domain_status.zone.unknown')} · {status.zone.status}</p>}
      <p className="muted">{rich(t('core.domain_status.last_checked'), { time: time(status.checked_at) })}</p></details>
    </> : <p className="muted">{t('core.domain_status.intro')}</p>}
    <div><button type="button" className="btn" disabled={checking} onClick={() => void check()}>{checking ? t('core.domain_status.checking') : t('core.domain_status.check')}</button></div>
    {feedback && <div ref={feedbackRef} tabIndex={-1} role={tone === 'error' ? 'alert' : 'status'} data-state={tone}
      className={`publishing-domain-confirmation publishing-domain-check${tone === 'waiting' ? ' publishing-domain-confirmation--warning' : tone === 'error' ? ' publishing-domain-confirmation--error' : ''}`}>
      <div className="publishing-domain-confirmation__title"><Icon size={24} aria-hidden="true" /><strong>{title}</strong></div>
      {feedback.status?.hostname && <p><strong>{feedback.status.hostname}</strong></p>}
      <p>{feedback.error || feedback.status?.message}</p>
      {feedback.status && <p>{rich(t('core.domain_status.checked'), { time: time(feedback.status.checked_at) })}</p>}
    </div>}
    <p className="muted">{t('core.domain_status.no_change')}</p>
    {!!status?.steps.length && <details>
      <summary>{t('core.domain_status.setup_instructions')}</summary>
      <ol className="stack" style={{ paddingLeft: '1.25rem', marginTop: '1rem' }}>
        {status.steps.map(step => <li key={step.title}><strong>{step.title}</strong><p>{step.description}</p>{step.url && <a href={step.url} target="_blank" rel="noreferrer">{step.url.startsWith('https://dash.cloudflare.com/') ? t('core.domain_status.open_bucket') : t('core.domain_status.open_instructions')}</a>}</li>)}
      </ol>
    </details>}
  </div>;
}
