import { useState } from 'react';
import type { CloudflarePermissionReport } from '../lib/publishing/cloudflare-capabilities';
import { coreT, rich, type CoreKey, type Labels } from './publishing-text';

const CAPABILITY_TITLES: Record<string, CoreKey> = {
  analytics_provisioning: 'core.cloudflare_update.capability.analytics_provisioning',
  analytics_reports: 'core.cloudflare_update.capability.analytics_reports',
  redirect_rules: 'core.cloudflare_update.capability.redirect_rules',
  bulk_redirects: 'core.cloudflare_update.capability.bulk_redirects',
  transport_compression: 'core.cloudflare_update.capability.transport_compression',
};

/**
 * One permission update for a Cloudflare account: the optional permissions this installation requests that the
 * connection lacks. A confirmation step says, before leaving for Cloudflare, that approving only grants permission
 * and enables Analytics for no Site.
 */
export default function CloudflarePermissionUpdate({ groupId, report, disabled, labels }: { groupId: string; report: CloudflarePermissionReport; disabled?: boolean; labels?: Labels }) {
  const t = coreT(labels);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const update = report.permission_update;
  const token = report.auth_method === 'api_token';
  if (!report.connected) return null;
  // Missing compression is noticed by every visitor, so it is a warning, not one more thing the connection could do.
  const compression = report.capabilities.find(item => item.capability === 'transport_compression');
  const warning = compression?.without && <p className="cloudflare-connection__warning" role="note" data-cloudflare-uncompressed>
    <strong>{token ? t('core.cloudflare_update.uncompressed_token') : t('core.cloudflare_update.uncompressed')}</strong> {compression.without}.{token ? ` ${t('core.cloudflare_update.token_needs')}` : ''}
  </p>;
  if (!update.required && !token) return warning ? <section className="cloudflare-connection__update">{warning}{compression!.next_step && <p>{compression!.next_step}</p>}</section> : null;
  const missing = report.capabilities.filter(item => item.status === 'approval_required');
  const others = update.hosting_group_ids.length - 1;
  const account = report.account_name ?? t('core.cloudflare_update.this_account');

  async function approve() {
    setBusy(true); setError('');
    try {
      const response = await fetch('/api/orgs/publishing/cloudflare', { method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'approve_update', ...(groupId === 'default' ? {} : { hosting_group_id: groupId }) }) });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.authorization_url) throw new Error(data.error || t('core.cloudflare_update.open_failed_retry'));
      window.location.assign(data.authorization_url);
      return;
    } catch (failure) { setError(failure instanceof Error ? failure.message : t('core.cloudflare_update.open_failed')); }
    setBusy(false);
  }

  const titleId = `cloudflare-permission-update-${groupId}`;
  // Nobody can read what an API token may do, so the sign-in that replaces it is offered as it is.
  if (token) return <section className="cloudflare-connection__update" aria-labelledby={titleId} data-cloudflare-token-upgrade>
    <h3 id={titleId}>{t('core.cloudflare_update.token_heading')}</h3>
    {warning}
    <p>{t('core.cloudflare_update.token_text')}</p>
    <div className="cloudflare-connection__actions">
      <button type="button" className="btn btn--secondary" disabled={disabled || busy} onClick={() => void approve()}>{busy ? t('core.cloudflare_update.opening') : t('core.cloudflare_update.approve_in')}</button>
    </div>
    {error && <p role="alert" className="cloudflare-connection__error">{error}</p>}
  </section>;
  return <section className="cloudflare-connection__update" aria-labelledby={titleId} data-cloudflare-permission-update>
    <h3 id={titleId}>{t('core.cloudflare_update.heading')}</h3>
    {warning}
    <p>{t('core.cloudflare_update.more', { account })}</p>
    <ul>{missing.map(item => <li key={item.capability}><strong>{CAPABILITY_TITLES[item.capability] ? t(CAPABILITY_TITLES[item.capability]) : item.capability}</strong> — {item.enables}.</li>)}</ul>
    {!confirming ? <div className="cloudflare-connection__actions">
      <button type="button" className="btn" disabled={disabled || busy} onClick={() => setConfirming(true)}>{t('core.cloudflare_update.approve')}</button>
    </div> : <div className="cloudflare-connection__confirm-update" role="group" aria-labelledby={`${titleId}-confirm`}>
      <p id={`${titleId}-confirm`}><strong>{t('core.cloudflare_update.only_permission', { account })}</strong> {rich(t('core.cloudflare_update.no_measure'), { link: <a href="/app/settings/publishing#analytics">{t('core.cloudflare_update.analytics_link')}</a> })}</p>
      {missing.some(item => item.capability === 'transport_compression') && <p>{t('core.cloudflare_update.compression_text', { account })}</p>}
      <p>{others > 0 ? t('core.cloudflare_update.asks_many', { connections: others + 1, account }) : t('core.cloudflare_update.asks')}</p>
      <div className="cloudflare-connection__actions">
        <button type="button" className="btn" disabled={disabled || busy} onClick={() => void approve()}>{busy ? t('core.cloudflare_update.opening') : t('core.cloudflare_update.continue')}</button>
        <button type="button" className="btn btn--secondary" disabled={busy} onClick={() => setConfirming(false)}>{t('core.common.cancel')}</button>
      </div>
    </div>}
    {error && <p role="alert" className="cloudflare-connection__error">{error}</p>}
  </section>;
}
