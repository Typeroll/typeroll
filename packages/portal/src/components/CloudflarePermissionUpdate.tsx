import { useState } from 'react';
import type { CloudflarePermissionReport } from '../lib/publishing/cloudflare-capabilities';

const CAPABILITY_TITLES: Record<string, string> = {
  analytics_provisioning: 'Create Web Analytics sites',
  analytics_reports: 'Read Analytics reports for Insights',
  redirect_rules: 'Create redirect rules for hosts such as www',
  bulk_redirects: 'Publish static redirect overflow',
  transport_compression: 'Send compressed HTML',
};

/**
 * One permission update for a Cloudflare account: the optional permissions this installation requests that the
 * connection lacks. A confirmation step says, before leaving for Cloudflare, that approving only grants permission
 * and enables Analytics for no Site.
 */
export default function CloudflarePermissionUpdate({ groupId, report, disabled }: { groupId: string; report: CloudflarePermissionReport; disabled?: boolean }) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const update = report.permission_update;
  const token = report.auth_method === 'api_token';
  if (!report.connected) return null;
  // Missing compression is noticed by every visitor, so it is a warning, not one more thing the connection could do.
  const compression = report.capabilities.find(item => item.capability === 'transport_compression');
  const warning = compression?.without && <p className="cloudflare-connection__warning" role="note" data-cloudflare-uncompressed>
    <strong>{token ? 'Pages may be sent uncompressed.' : 'Pages are sent uncompressed.'}</strong> {compression.without}.{token ? ' An API token needs Zone → Config Rules → Edit to send them compressed.' : ''}
  </p>;
  if (!update.required && !token) return warning ? <section className="cloudflare-connection__update">{warning}{compression!.next_step && <p>{compression!.next_step}</p>}</section> : null;
  const missing = report.capabilities.filter(item => item.status === 'approval_required');
  const others = update.hosting_group_ids.length - 1;
  const account = report.account_name ?? 'this Cloudflare account';

  async function approve() {
    setBusy(true); setError('');
    try {
      const response = await fetch('/api/orgs/publishing/cloudflare', { method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'approve_update', ...(groupId === 'default' ? {} : { hosting_group_id: groupId }) }) });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.authorization_url) throw new Error(data.error || 'Could not open Cloudflare. Try again.');
      window.location.assign(data.authorization_url);
      return;
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'Could not open Cloudflare.'); }
    setBusy(false);
  }

  const titleId = `cloudflare-permission-update-${groupId}`;
  // Nobody can read what an API token may do, so the sign-in that replaces it is offered as it is.
  if (token) return <section className="cloudflare-connection__update" aria-labelledby={titleId} data-cloudflare-token-upgrade>
    <h3 id={titleId}>Connected with an API token</h3>
    {warning}
    <p>Approve once in Cloudflare instead, and Typeroll gets every permission it uses. Your sites and media stay as they are.</p>
    <div className="cloudflare-connection__actions">
      <button type="button" className="btn btn--secondary" disabled={disabled || busy} onClick={() => void approve()}>{busy ? 'Opening Cloudflare…' : 'Approve in Cloudflare'}</button>
    </div>
    {error && <p role="alert" className="cloudflare-connection__error">{error}</p>}
  </section>;
  return <section className="cloudflare-connection__update" aria-labelledby={titleId} data-cloudflare-permission-update>
    <h3 id={titleId}>Permission update available</h3>
    {warning}
    <p>Typeroll can do more with {account} after one approval:</p>
    <ul>{missing.map(item => <li key={item.capability}><strong>{CAPABILITY_TITLES[item.capability] ?? item.capability}</strong> — {item.enables}.</li>)}</ul>
    {!confirming ? <div className="cloudflare-connection__actions">
      <button type="button" className="btn" disabled={disabled || busy} onClick={() => setConfirming(true)}>Approve update</button>
    </div> : <div className="cloudflare-connection__confirm-update" role="group" aria-labelledby={`${titleId}-confirm`}>
      <p id={`${titleId}-confirm`}><strong>This only gives Typeroll permission in {account}.</strong> No Site starts measuring traffic and nothing is published. Analytics stays off for every Site until you enable it for the Sites you choose, under <a href="/app/settings/publishing#analytics">Analytics</a> or in a Site’s Core modules.</p>
      {missing.some(item => item.capability === 'transport_compression') && <p>From the next publication of each Site whose website host is in a zone of {account}, Typeroll keeps one Configuration Rule for that host so Cloudflare sends its HTML compressed without changing it. Cloudflare then no longer injects scripts or rewrites HTML on that host.</p>}
      <p>Cloudflare asks you to approve the permissions{others > 0 ? ` once for each of the ${others + 1} connections of this Organization that use ${account}; Typeroll continues with the next one automatically` : ''}. The account, Sites and media stay connected.</p>
      <div className="cloudflare-connection__actions">
        <button type="button" className="btn" disabled={disabled || busy} onClick={() => void approve()}>{busy ? 'Opening Cloudflare…' : 'Continue to Cloudflare'}</button>
        <button type="button" className="btn btn--secondary" disabled={busy} onClick={() => setConfirming(false)}>Cancel</button>
      </div>
    </div>}
    {error && <p role="alert" className="cloudflare-connection__error">{error}</p>}
  </section>;
}
