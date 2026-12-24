import { useEffect, useRef, useState, type FormEvent } from 'react';
import PublishingCard from './PublishingCard';
import ConnectionMenu from './ConnectionMenu';
import PublishingGithubConnection, { type GithubPublishingData } from './PublishingGithubConnection';
import PublishingCloudflareConnection, { useCloudflareClock } from './PublishingCloudflareConnection';
import { cloudflareCardState, cloudflareDiagnosisAt, cloudflareStatusWord, fallbackCloudflareDiagnosis, readCloudflareReturn } from './cloudflare-return';
import type { CloudflareConnectionDiagnosis } from '../lib/publishing/cloudflare-diagnosis';
import type { CloudflarePermissionReport } from '../lib/publishing/cloudflare-capabilities';
import type { CloudflarePermissionIssue } from '../lib/publishing/cloudflare-permission-issue';
import { DOMAIN_TOKEN_PERMISSION_LABELS, tokenPermissionLabel, tokenPermissions } from '../lib/publishing/cloudflare-token-permissions';

/** The API token permissions of a connection made with API keys, as the form lists them. */
const TOKEN_PERMISSION_GROUPS = [
  { title: 'Always', note: '', permissions: tokenPermissions('required') },
  { title: 'For site addresses and domains', note: '(a domain in this account whose DNS Typeroll manages). Under Zone Resources, include the domains.', permissions: tokenPermissions('domains') },
  { title: 'Optional', note: '', permissions: tokenPermissions('optional') },
];

type Connection = {
  connected_at?: string | null;
  status: 'connected' | 'disconnected'; revision: string; credentials_saved: boolean;
  auth_method?: 'api_token' | 'oauth'; media_ready?: boolean;
  github: { owner: string; account_type?: 'Organization' | 'User'; repository_creation_state?: 'ready' | 'reconnect_required' } | null;
  cloudflare: { account_id: string; account_name: string; bucket: string; public_bucket?: string } | null;
  /** A permission a build engine or media transfer setup found missing on this connection. */
  permission_issue?: CloudflarePermissionIssue | null;
};
type Connections = Omit<GithubPublishingData, 'github'> & { media_transfer?: { state: string; code?: string; message?: string }; media_migration?: { state: string; ok?: boolean; phase?: string; copied_files: number; pending_files: number; failed_files?: number; error: string | null;
    failed_media?: Array<{ site_id: string; media_id: string; filename: string; source_host?: string | null; code: string; message: string; transient?: boolean }>; failed_media_total?: number } | null; cloudflare_choices?: Array<{ id: string; name: string }>; cloudflare_diagnosis?: CloudflareConnectionDiagnosis; cloudflare_permissions?: CloudflarePermissionReport; cloudflare_setup?: { available: boolean }; github: Connection; cloudflare: Connection; encryption_available: boolean };
const API = '/api/orgs/publishing';

class PublishingRequestError extends Error {
  constructor(message: string, public code?: string, public details?: { shared_with?: string[] }) { super(message); }
}

async function request(path = '', method = 'GET', body?: unknown) {
  const response = await fetch(`${API}${path}`, { method, cache: 'no-store',
    headers: { 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const data = await response.json();
  if (!response.ok) throw new PublishingRequestError(data.error || 'Could not update the publishing connection', data.code, data.details);
  return data;
}

export default function PublishingConnections() {
  const [data, setData] = useState<Connections | null>(null);
  const [disconnecting, setDisconnecting] = useState<'github' | 'cloudflare' | null>(null);
  const [connectionFeedback, setConnectionFeedback] = useState<{ provider: 'github' | 'cloudflare'; error: boolean; message: string } | null>(null);
  // GitHub and Cloudflare results are explained inside their cards from the stored diagnosis, never in a page-level alert.
  const [githubReturn, setGithubReturn] = useState<string | null>(null);
  // The installation the person chose on GitHub's installation page, when GitHub returned without Typeroll's state.
  const [githubInstallation, setGithubInstallation] = useState<string | null>(null);
  const [cloudflareReturn, setCloudflareReturn] = useState<string | null>(null);
  const metadataGeneration = useRef(0);
  const feedbackRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (connectionFeedback) { feedbackRef.current?.focus({ preventScroll: true }); feedbackRef.current?.scrollIntoView({ block: 'center', behavior: 'instant' }); }
  }, [connectionFeedback]);
  const [busy, setBusy] = useState(false);
  // Connecting an account other Organizations use: the Organizations this person administers, to confirm.
  const [sharedWith, setSharedWith] = useState<string[] | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [mediaError, setMediaError] = useState<{ message: string; code?: string } | null>(null);
  const [mediaNotice, setMediaNotice] = useState('');
  const mediaFeedback = useRef<HTMLDivElement>(null);
  const checkedConnection = useRef<string | null>(null);
  const [checkingMedia, setCheckingMedia] = useState(false);
  useEffect(() => {
    if (mediaError || mediaNotice) {
      mediaFeedback.current?.focus({ preventScroll: true });
      mediaFeedback.current?.scrollIntoView({ block: 'center', behavior: 'instant' });
    }
  }, [mediaError, mediaNotice]);
  const refresh = async () => setData(await request());
  useEffect(() => {
    if (data?.cloudflare.status !== 'connected' || !['queued', 'running'].includes(data?.media_migration?.state ?? '')) return;
    let cancelled = false;
    const interval = setInterval(() => {
      const generation = metadataGeneration.current;
      void request().then(result => { if (!cancelled && generation === metadataGeneration.current) setData(result); })
        .catch(error => { if (!cancelled) setError(error.message); });
    }, 5000);
    return () => { cancelled = true; clearInterval(interval); };
  }, [data?.media_migration?.state, data?.cloudflare.status]);
  async function checkMedia(revision: string) {
    checkedConnection.current = revision;
    setCheckingMedia(true); setMediaError(null); setMediaNotice('');
    try {
      await request('/cloudflare', 'POST', { action: 'prepare_media', revision });
      await refresh();
      setMediaNotice('R2 is activated and your storage is prepared.');
    } catch (error) {
      // The provider check may have renewed OAuth before returning an R2 error.
      // Keep the retry bound to that new revision without triggering a loop.
      try {
        const latest = await request();
        checkedConnection.current = latest.cloudflare.revision;
        setData(latest);
      } catch { /* Keep the actionable setup error if metadata is unavailable. */ }
      setMediaError({ message: error instanceof Error ? error.message : 'Could not check R2. Try again.',
        code: error instanceof PublishingRequestError ? error.code : undefined });
    } finally { setCheckingMedia(false); }
  }
  useEffect(() => {
    const connection = data?.cloudflare;
    if (connection?.status === 'connected' && (!connection.cloudflare?.bucket || !connection.cloudflare?.public_bucket) && checkedConnection.current !== connection.revision) {
      void checkMedia(connection.revision);
    }
  }, [data?.cloudflare.revision, data?.cloudflare.status, data?.cloudflare.cloudflare?.bucket]);
  useEffect(() => {
    void refresh().catch((error: Error) => setError(error.message));
    // Read (and remove) the Cloudflare return first: Hosting Groups shares it for their own cards.
    const cloudflare = readCloudflareReturn();
    if (cloudflare?.groupId === 'default') setCloudflareReturn(cloudflare.result);
    const parameters = new URLSearchParams(window.location.search);
    const result = parameters.get('github');
    if (result && /^[a-z_]{1,40}$/.test(result)) setGithubReturn(result);
    const installation = parameters.get('installation_id');
    if (result === 'installation_returned' && installation && /^\d{1,20}$/.test(installation)) setGithubInstallation(installation);
    if (result) window.history.replaceState(null, '', `${window.location.pathname}${window.location.hash}`);
  }, []);

  async function submit(provider: 'cloudflare', event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const { confirm_shared_account: confirmShared, ...values } = Object.fromEntries(new FormData(form));
    const mediaAction = provider === 'cloudflare' && values.action === 'save_media';
    setBusy(true); setError(''); setNotice('');
    setConnectionFeedback(null);
    if (provider === 'cloudflare') { setMediaError(null); setMediaNotice(''); }
    try {
      const result = await request(`/${provider}`, 'POST', { ...values, revision: data?.[provider].revision, ...(confirmShared === 'true' ? { confirm_shared_account: true } : {}) });
      if (result.authorization_url) { window.location.assign(result.authorization_url); return; }
      form.reset();
      setSharedWith(null);
      await refresh();
      if (mediaAction) setMediaNotice('R2 connected. Upload access verified. Setup is complete.');
      else setNotice('Cloudflare connection updated. Access is encrypted and reused for your sites.');
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Could not complete setup. Check your connection and try again.';
      if (mediaAction) setMediaError({ message, code: error instanceof PublishingRequestError ? error.code : undefined });
      else if (error instanceof PublishingRequestError && error.code === 'shared_account_confirmation_required') setSharedWith(error.details?.shared_with ?? []);
      else setError(message);
    }
    finally { setBusy(false); }
  }

  /** Renew the Cloudflare authorization from the card's menu, with the optional domain permissions. */
  async function reconnectCloudflare() {
    setBusy(true); setError(''); setConnectionFeedback(null);
    try {
      const result = await request('/cloudflare', 'POST', { action: 'start', revision: data?.cloudflare.revision });
      if (result.authorization_url) { window.location.assign(result.authorization_url); return; }
    } catch (error) { setConnectionFeedback({ provider: 'cloudflare', error: true, message: error instanceof Error ? error.message : 'Could not open Cloudflare.' }); }
    setBusy(false);
  }

  async function disconnect(provider: 'github' | 'cloudflare') {
    const displayed = data?.[provider];
    if (!displayed) return;
    metadataGeneration.current++;
    setBusy(true); setDisconnecting(provider); setConnectionFeedback(null); setError(''); setNotice('');
    if (provider === 'cloudflare') { setMediaError(null); setMediaNotice(''); }
    try {
      // Token renewal changes the storage revision. Read it immediately before
      // disconnecting, while refusing to disconnect a newly selected account/grant.
      const latest: Connections = await request();
      const current = latest[provider];
      const identity = (value: Connection) => JSON.stringify([value.connected_at ?? null, provider === 'cloudflare' ? value.cloudflare?.account_id : value.github?.owner]);
      setData(latest);
      if (current.status === 'connected') {
        if (identity(current) !== identity(displayed)) throw new Error('The account connection changed in another session. Review the updated account before disconnecting.');
        await request(`/${provider}`, 'DELETE', { revision: current.revision });
      }
      // Reflect a successful disconnect even if a subsequent metadata read fails.
      setData({ ...latest, [provider]: { ...current, status: 'disconnected', credentials_saved: false, media_ready: false } });
      setConnectionFeedback({ provider, error: false, message: 'Disconnected. Existing repositories, deployments, and media remain in your account.' });
      if (provider === 'cloudflare') window.dispatchEvent(new Event('typeroll:publishing-connection-changed'));
    } catch (error) {
      setConnectionFeedback({ provider, error: true, message: error instanceof Error ? error.message : 'Could not disconnect. Try again.' });
    } finally { metadataGeneration.current++; setBusy(false); setDisconnecting(null); }
  }

  const rotateKeys = useRef<HTMLDetailsElement>(null);
  /** Open Rotate API and R2 keys, where a token with the missing permission replaces the current one. */
  function openRotateKeys() {
    if (!rotateKeys.current) return;
    rotateKeys.current.open = true;
    rotateKeys.current.scrollIntoView({ block: 'start', behavior: 'instant' });
    rotateKeys.current.querySelector<HTMLInputElement>('#cf-token')?.focus({ preventScroll: true });
  }
  // Without Cloudflare sign-in, API keys are the way to connect: the form is open and the card does not read as unavailable.
  const apiKeysOnly = Boolean(data && !data.cloudflare_setup?.available && data.encryption_available && data.cloudflare.status !== 'connected');
  useEffect(() => {
    if (!apiKeysOnly || !rotateKeys.current) return;
    rotateKeys.current.open = true;
    // The form opens above the feedback of a disconnect that was just shown: keep that feedback on screen.
    feedbackRef.current?.scrollIntoView({ block: 'center', behavior: 'instant' });
  }, [apiKeysOnly]);
  const mediaBucket = data?.cloudflare.cloudflare?.bucket;
  // The card's status follows the same diagnosis as the next step inside it, including a choice that closes while the page is open.
  const cloudflareServed = data ? data.cloudflare_diagnosis && (data.cloudflare_diagnosis.outcome === 'unavailable'
    || (data.cloudflare.status === 'connected') === ['connected', 'needs_attention'].includes(data.cloudflare_diagnosis.outcome)) ? data.cloudflare_diagnosis
    : fallbackCloudflareDiagnosis({ groupId: 'default', available: Boolean(data.cloudflare_setup?.available), connection: data.cloudflare, choices: data.cloudflare_choices })
    : fallbackCloudflareDiagnosis({ groupId: 'default', available: false, connection: { status: 'disconnected', revision: '', cloudflare: null } });
  const [cloudflareNow] = useCloudflareClock(cloudflareServed);
  const cloudflareView = cloudflareDiagnosisAt(cloudflareServed, cloudflareNow,
    cloudflareServed.outcome === 'choose' && !(data?.cloudflare_choices ?? []).length);
  const cloudflareAccount = data?.cloudflare.cloudflare;
  const r2Overview = cloudflareAccount ? `https://dash.cloudflare.com/${cloudflareAccount.account_id}/r2/overview` : 'https://dash.cloudflare.com/';
  const mediaReady = Boolean(data?.cloudflare.status === 'connected' && data?.cloudflare.media_ready && mediaBucket && cloudflareAccount?.public_bucket);
  const [checkingTransfer, setCheckingTransfer] = useState(false);
  const permissionIssue = data?.cloudflare.status === 'connected' ? data.cloudflare.permission_issue ?? null : null;
  const missingPermissions = permissionIssue?.missing_permission_labels.join(', ');
  // One Cloudflare sign-in approves what is missing, for an API token connection too; a new token is needed only without it.
  const approveInCloudflare = Boolean(data?.cloudflare_setup?.available);
  const approvesTransfers = approveInCloudflare && data?.media_transfer?.state === 'error'
    && ['media_transfer_approval_required', 'media_transfer_permission_required'].includes(data.media_transfer.code ?? '');
  async function prepareTransfer(recheck = false) {
    setCheckingTransfer(true);
    try { await request('/media-migration', 'POST', { action: 'prepare_transfer', recheck }); }
    catch (error) { setMediaError({ message: error instanceof Error ? error.message : 'Media transfer setup failed.' }); }
    finally { try { await refresh(); } catch { setMediaError({ message: 'Could not refresh media status. Reload Publishing to check the result.' }); } finally { setCheckingTransfer(false); } }
  }
  useEffect(() => {
    if (mediaReady && data?.media_transfer?.state === 'automatic' && !checkingTransfer) void prepareTransfer();
  }, [mediaReady, data?.media_transfer?.state]);

  const mediaAccessForm = <div className="stack">
    <p>Paste your R2 upload keys to enable direct uploads.</p>
    <details><summary>How to create R2 upload keys</summary>
    <p>Create one R2 upload token in Cloudflare and paste its two keys below. This allows direct uploads from your browser to R2. The keys are saved only after writing, reading and deleting a test file succeeds in both buckets. You only do this once for all sites in this organization.</p>
    <a className="btn btn--secondary" style={{ alignSelf: 'flex-start', whiteSpace: 'normal' }} href={r2Overview} target="_blank" rel="noreferrer">Open R2 in {cloudflareAccount?.account_name} ↗</a>
    <ol style={{ paddingInlineStart: 24 }}>
      <li>In <strong>R2 object storage → Overview → Account Details</strong>, select <strong>Manage API Tokens</strong>.</li>
      <li>Select <strong>Create Account API token</strong> and name it <strong>Typeroll media</strong>. If that option is unavailable, use <strong>Create User API token</strong>.</li>
      <li>Choose <strong>Object Read &amp; Write</strong> and restrict access to these two Typeroll buckets: <strong style={{ overflowWrap: 'anywhere' }}>{mediaBucket}</strong> (private originals) and <strong style={{ overflowWrap: 'anywhere' }}>{cloudflareAccount?.public_bucket ?? 'the public bucket shown after preparing storage'}</strong> (published images).</li>
      <li>Create the token. Copy <strong>Access Key ID</strong> and <strong>Secret Access Key</strong> into the matching fields below. The secret is shown only once.</li>
    </ol>
    <p className="muted">Copy Access Key ID and Secret Access Key, not the value labelled API token.</p>
    <details><summary>Cannot create an Account API token?</summary><p>Account tokens require a Cloudflare Super Administrator. A User API token also works, but becomes inactive if its owner is removed from the Cloudflare account.</p></details>
    </details>
    <form className="stack" onSubmit={event => void submit('cloudflare', event)} autoComplete="off">
      <input type="hidden" name="action" value="save_media" />
      <div className="field"><label htmlFor="oauth-r2-access">R2 Access Key ID</label><input id="oauth-r2-access" name="access_key_id" type="password" required autoComplete="new-password" maxLength={512} /></div>
      <div className="field"><label htmlFor="oauth-r2-secret">R2 Secret Access Key</label><input id="oauth-r2-secret" name="secret_access_key" type="password" required autoComplete="new-password" maxLength={512} /></div>
      <button className="btn" disabled={busy || checkingMedia}>{busy ? 'Verifying R2 access…' : 'Verify keys and finish setup'}</button>
    </form>
  </div>;

  return <div style={{ maxWidth: 760 }} aria-busy={busy || checkingMedia}>
    {error && <p role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {!data ? <>{([['github', 'GitHub account'], ['cloudflare', 'Cloudflare account'], ['media', 'Media storage']] as const).map(([key, title]) => <PublishingCard key={key} id={`loading-${key}`} title={title} state={error ? 'error' : 'waiting'} status={error ? 'Could not load settings' : 'Loading…'}><p className="muted">{error ? 'Reload the page to try again.' : 'Checking your organization’s settings.'}</p></PublishingCard>)}</> : <>
      <PublishingGithubConnection data={data} disabled={busy || checkingMedia} disconnecting={disconnecting === 'github'} returned={githubReturn}
        returnedInstallation={githubInstallation}
        onRefresh={refresh} onDisconnect={() => void disconnect('github')}
        feedback={connectionFeedback?.provider === 'github' && <p ref={feedbackRef} tabIndex={-1} role={connectionFeedback.error ? 'alert' : 'status'}>{connectionFeedback.message}</p>} />
      <PublishingCard id="cloudflare" title="Cloudflare account" state={disconnecting === 'cloudflare' ? 'waiting' : connectionFeedback?.provider === 'cloudflare' && connectionFeedback.error ? 'error' : cloudflareView.outcome === 'connected' && permissionIssue ? 'error' : cloudflareCardState(cloudflareView)} status={disconnecting === 'cloudflare' ? 'Disconnecting…' : connectionFeedback?.provider === 'cloudflare' && connectionFeedback.error ? 'Needs attention' : cloudflareView.outcome === 'connected' && permissionIssue ? <>Connected to <strong>{cloudflareAccount?.account_name ?? 'Cloudflare'}</strong> — {approveInCloudflare ? 'needs your approval' : <>missing {missingPermissions}</>}</> : cloudflareView.outcome === 'connected' ? <>Connected to <strong>{cloudflareAccount?.account_name ?? 'Cloudflare'}</strong>{'\u00a0'}<span className="publishing-card__check" aria-hidden="true">✓</span></>
          : cloudflareView.outcome === 'needs_attention' ? `Connected to ${cloudflareAccount?.account_name ?? 'Cloudflare'} · Needs attention` : cloudflareStatusWord(cloudflareView.outcome, apiKeysOnly)}
        actions={data.cloudflare.status === 'connected' ? <ConnectionMenu label="Cloudflare" disabled={busy || checkingMedia} busy={disconnecting === 'cloudflare'}
          items={data.cloudflare_setup?.available ? [{ label: 'Reconnect Cloudflare', onSelect: () => void reconnectCloudflare() }] : []}
          consequence="Sites can no longer publish and media uploads stop until Cloudflare is connected again. Deployments, media and other Organizations using the account are kept."
          onDisconnect={() => void disconnect('cloudflare')} /> : undefined}>
        <PublishingCloudflareConnection groupId="default" connection={data.cloudflare} diagnosis={data.cloudflare_diagnosis} choices={data.cloudflare_choices} permissions={permissionIssue ? undefined : data.cloudflare_permissions}
          available={Boolean(data.cloudflare_setup?.available)} apiKeys={data.encryption_available} returned={cloudflareReturn} disabled={busy || checkingMedia || disconnecting === 'cloudflare'}
          onRefresh={async () => { await refresh(); window.dispatchEvent(new Event('typeroll:publishing-connection-changed')); }} />
        {permissionIssue && approveInCloudflare && <div role="alert" className="stack" data-cloudflare-permission-issue={permissionIssue.missing_permissions.join(' ')}>
          <p>{permissionIssue.source === 'media_transfer' ? 'New images cannot be uploaded' : 'Builds cannot be set up or updated'} until you approve it in Cloudflare. Your sites and media stay as they are.</p>
          <div><button type="button" className="btn" disabled={busy} onClick={() => void reconnectCloudflare()}>{busy ? 'Opening Cloudflare…' : 'Approve in Cloudflare'}</button></div>
          <details><summary>Details</summary><div className="stack">
            <p>Missing {missingPermissions}. Observed {new Date(permissionIssue.checked_at).toLocaleString()}{permissionIssue.http_status ? ` (HTTP ${permissionIssue.http_status})` : ''}.</p>
            {mediaReady && <div><button type="button" className="btn btn--secondary" disabled={checkingTransfer} onClick={() => void prepareTransfer(true)}>{checkingTransfer ? 'Checking…' : 'Check again'}</button></div>}
          </div></details>
        </div>}
        {permissionIssue && !approveInCloudflare && <div role="alert" className="stack" data-cloudflare-permission-issue={permissionIssue.missing_permissions.join(' ')}>
          <strong>Missing {missingPermissions}</strong>
          <p style={{ overflowWrap: 'anywhere' }}>{permissionIssue.message}</p>
          <p className="muted">Observed {new Date(permissionIssue.checked_at).toLocaleString()}. It clears when a later build engine or media transfer setup can change Workers Scripts.</p>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button type="button" className="btn btn-primary" onClick={openRotateKeys}>Rotate API and R2 keys with a token that includes {missingPermissions}</button>
            {mediaReady && <button type="button" className="btn" disabled={checkingTransfer} onClick={() => void prepareTransfer(true)}>{checkingTransfer ? 'Checking…' : 'Check again'}</button>}
          </div>
        </div>}
        {data.cloudflare.status === 'connected' && <details><summary>Let Cloudflare build from GitHub (once)</summary><ol>
          <li>Open Cloudflare → Workers &amp; Pages → Create application → Pages → Connect to Git.</li>
          <li>Select + Add account, choose the same GitHub account as above, and authorize Cloudflare’s GitHub App with All repositories.</li>
          <li>Stop at the repository list and return here. Typeroll creates each site’s repository and Pages project.</li>
        </ol></details>}
        <details ref={rotateKeys}><summary>{data.cloudflare.credentials_saved && data.cloudflare.auth_method !== 'oauth' ? 'Rotate API and R2 keys' : apiKeysOnly ? 'Connect with API keys' : 'Connect with API keys instead'}</summary><div className="stack">
        <p>Use a Cloudflare token scoped to your account with Cloudflare Pages: Edit, Account Settings: Read, Workers R2 Storage: Edit, and Workers Scripts: Edit. For site addresses and domains in that account, also give it the zone permissions {DOMAIN_TOKEN_PERMISSION_LABELS.join(', ')}. Create an R2 bucket and Object Read &amp; Write credentials restricted to that bucket.</p>
        <details data-cloudflare-token-permissions><summary>All token permissions and what they are for</summary><div className="stack">
          {TOKEN_PERMISSION_GROUPS.map(group => <div key={group.title}>
            <p><strong>{group.title}</strong>{group.note ? ` ${group.note}` : ''}</p>
            <ul>{group.permissions.map(permission => <li key={`${permission.level}-${tokenPermissionLabel(permission)}`}>
              <strong>{permission.level === 'zone' ? 'Zone' : 'Account'} → {tokenPermissionLabel(permission)}</strong>: {permission.purpose}.</li>)}</ul>
          </div>)}
          <p className="muted">Typeroll names a missing optional permission when Cloudflare denies it; nothing else stops working. After adding a permission to the token in Cloudflare, the saved connection uses it at once. Enter a new token under Rotate API and R2 keys.</p>
        </div></details>
        <p>Create it as a user API token under <strong>My Profile → API Tokens</strong>. Cloudflare Workers Builds, which runs shared builds, does not accept account-owned API tokens; for shared builds on Cloudflare the token also needs Workers CI: Edit.</p>
        <details><summary>Set up Cloudflare access</summary>
          <ol>
            <li>Open your account in <a href="https://dash.cloudflare.com/" target="_blank" rel="noreferrer">Cloudflare</a>. Go to <strong>Workers &amp; Pages → Create application → Pages → Connect to Git</strong> (also called <strong>Import an existing Git repository</strong>). Use <strong>+ Add account</strong> to authorize Cloudflare’s GitHub App for the same GitHub account. Select <strong>All repositories</strong> so future sites are included. You can stop at the repository list.</li>
            <li>Open <a href="https://dash.cloudflare.com/profile/api-tokens" target="_blank" rel="noreferrer">My Profile → API Tokens</a>. Select <strong>Create Token → Create Custom Token → Get started</strong>. Add the four Account permissions listed above and, for site addresses and domains, the Zone permissions. Under <strong>Account Resources</strong>, choose <strong>Include → Specific account</strong> and your account; under <strong>Zone Resources</strong>, choose <strong>Include → All zones from an account</strong> and your account, or the specific domains. Select <strong>Continue to summary → Create Token</strong>, then copy the token into the form below.</li>
            <li>Open <strong>Storage &amp; databases → R2 object storage → Overview</strong>. Activate R2 if prompted. Select <strong>Create bucket</strong> and keep the default jurisdiction. Copy the bucket name into the form.</li>
            <li>Return to <strong>R2 → Overview → Account Details</strong>. Select <strong>Manage API Tokens</strong>, then <strong>Create Account API token</strong>. Choose <strong>Object Read &amp; Write</strong> for your bucket. Copy both <strong>Access Key ID</strong> and <strong>Secret Access Key</strong> into the form. Account tokens require a Cloudflare Super Administrator.</li>
            <li>Select <strong>Verify and save Cloudflare</strong>. The status changes to <strong>connected</strong> after the access checks pass.</li>
          </ol>
          <p>You set this up once per organization. For sites using Git publishing, Typeroll creates the repository and Pages project at the first deployment. Finish R2 setup in Media storage below for both the private originals bucket and the public images bucket.</p>
        </details>
        <p className="muted">Connect Cloudflare’s own GitHub App to the same GitHub account with All repositories so Cloudflare can build your sites. The account check below verifies account access and Pages visibility, and uploads, reads, and deletes a small temporary R2 object. It does not test Workers Scripts: Edit: build engine and media transfer setup use it, and this card reports it if Cloudflare denies them. Project creation and public media delivery are verified separately.</p>
        {!data.encryption_available ? <p>The publisher needs to configure encrypted credential storage before you can connect.</p> :
          <form className="stack" onSubmit={(event) => void submit('cloudflare', event)} autoComplete="off">
            <div className="field"><label htmlFor="cf-account">Cloudflare Account ID</label><p id="cf-account-help" className="muted">Open <a href="https://dash.cloudflare.com/" target="_blank" rel="noreferrer">Cloudflare</a> and select your account. Use Search → Copy account ID. You can also find it in Workers &amp; Pages → Account Details → Account ID. Copy the 32-character value, not a Zone ID.</p><input aria-describedby="cf-account-help" id="cf-account" name="account_id" required pattern="[a-f0-9]{32}" maxLength={32} defaultValue={data.cloudflare.cloudflare?.account_id ?? ''} readOnly={Boolean(data.cloudflare.cloudflare)} /></div>
            <div className="field"><label htmlFor="r2-bucket">R2 bucket name</label><input id="r2-bucket" name="bucket" required maxLength={63} defaultValue={data.cloudflare.cloudflare?.bucket ?? ''} readOnly={Boolean(data.cloudflare.cloudflare)} /></div>
            <div className="field"><label htmlFor="cf-token">Cloudflare API token</label><input id="cf-token" name="api_token" type="password" required maxLength={512} autoComplete="new-password" /></div>
            <div className="field"><label htmlFor="r2-access">R2 Access Key ID</label><input id="r2-access" name="access_key_id" type="password" required maxLength={512} autoComplete="new-password" /></div>
            <div className="field"><label htmlFor="r2-secret">R2 Secret Access Key</label><input id="r2-secret" name="secret_access_key" type="password" required maxLength={512} autoComplete="new-password" /></div>
            {sharedWith && <div role="alert" className="stack" data-cloudflare-shared style={{ padding: 12, border: '1px solid var(--color-border)', borderLeft: '4px solid #4338ca', borderRadius: 8 }}>
              <p style={{ margin: 0, overflowWrap: 'anywhere' }}><strong>This Cloudflare account is also used by: {sharedWith.join(', ')}.</strong> Sites stay separate: each Organization keeps its own sites, Pages projects, media storage and settings in the account. Use a bucket that no other Organization uses.</p>
              <label style={{ display: 'flex', gap: 8, alignItems: 'center' }}><input type="checkbox" name="confirm_shared_account" value="true" required /> Use this account for this Organization as well</label>
            </div>}
            <button className="btn" disabled={busy || checkingMedia} type="submit">{busy ? 'Checking connection…' : 'Verify and save Cloudflare'}</button>
          </form>}
        </div></details>
        {connectionFeedback?.provider === 'cloudflare' && <p ref={feedbackRef} tabIndex={-1} role={connectionFeedback.error ? 'alert' : 'status'}>{connectionFeedback.message}</p>}
      </PublishingCard>
      <PublishingCard id="media" title="Media storage"
        state={checkingMedia ? 'waiting' : mediaError || !mediaReady || ['failed', 'complete_with_failures'].includes(data.media_migration?.state ?? '') ? 'error' : ['queued', 'running'].includes(data.media_migration?.state ?? '') ? 'waiting' : 'ready'}
        status={checkingMedia ? 'Checking storage…' : data.cloudflare.status !== 'connected' ? 'Cloudflare connection required' : mediaError ? 'Storage needs attention' : !mediaReady ? 'Setup required' : data.media_migration?.state === 'failed' ? 'Migration needs attention' : data.media_migration?.state === 'complete_with_failures' ? 'Some media could not be moved' : ['queued', 'running'].includes(data.media_migration?.state ?? '') ? 'Moving media to R2…' : 'R2 connected'}>
        {data.cloudflare.status === 'connected' ? <div className="stack">
          {(mediaError || mediaNotice) && <div ref={mediaFeedback} tabIndex={-1} role={mediaError ? 'alert' : 'status'} className="stack" style={{ padding: 16, border: `2px solid var(${mediaError ? '--color-danger' : '--color-success'})`, borderRadius: 8, scrollMarginTop: 72 }}>
            {mediaError?.code === 'r2_activation_required' ? <>
              <strong>R2 is not activated for {cloudflareAccount?.account_name}</strong>
              <details><summary>How to activate R2</summary><p>Open <strong>Storage &amp; databases → R2 object storage → Overview</strong> in the account below and complete the R2 subscription checkout. Enter billing details if Cloudflare asks for them.</p>
              <a href={r2Overview} target="_blank" rel="noreferrer">Open R2 activation in {cloudflareAccount?.account_name} ↗</a>
              <p>Return here and confirm below. Typeroll checks that activation is complete before continuing. You do not need to create a bucket or reconnect Cloudflare.</p></details>
            </> : <p style={{ overflowWrap: 'anywhere' }}>{mediaError?.message || mediaNotice}</p>}
          </div>}
          {mediaReady ? <>
            <p>Upload access verified. Your R2 credentials are saved securely and reused for this organization’s sites.</p>
            {data.media_transfer && <div className="stack" role={data.media_transfer.state === 'error' ? 'alert' : 'status'}>
              <strong>Media transfers · {checkingTransfer ? 'Setting up…' : data.media_transfer.state === 'ready' ? 'Ready' : data.media_transfer.state === 'error' ? 'Needs attention' : 'Automatic setup'}</strong>
              <p>{approvesTransfers ? 'New images cannot be uploaded until you approve it in Cloudflare.' : data.media_transfer.message}</p>
              {data.media_transfer.state === 'error' && (approvesTransfers
                ? <form onSubmit={event => void submit('cloudflare', event)}><input type="hidden" name="action" value="start" /><button className="btn" disabled={busy}>Approve in Cloudflare</button></form>
                : <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  {data.media_transfer.code === 'media_transfer_permission_required' && <button type="button" className="btn btn-primary" onClick={openRotateKeys}>Rotate API and R2 keys</button>}
                  <button className="btn" disabled={checkingTransfer} onClick={() => void prepareTransfer(true)}>Retry media transfer setup</button>
                </div>)}
            </div>}

            <details><summary>Storage details</summary><p>Private originals bucket: <strong style={{ overflowWrap: 'anywhere' }}>{mediaBucket}</strong></p>
            <p>Public images bucket: <strong style={{ overflowWrap: 'anywhere' }}>{cloudflareAccount?.public_bucket}</strong></p></details>
            {data.media_migration && <div role="status">
              <p>{data.media_migration.state === 'complete_with_failures' ? `${data.media_migration.copied_files.toLocaleString()} ${data.media_migration.copied_files === 1 ? 'file' : 'files'} copied and verified. ${(data.media_migration.failed_files ?? 0).toLocaleString()} could not be copied and ${data.media_migration.failed_files === 1 ? 'was' : 'were'} set aside; pages that use them must not be published until they are fixed.` : data.media_migration.state === 'complete' ? data.media_migration.copied_files === 0 ? 'No existing media to move. New uploads go directly to R2.' : 'Originals moved to your R2 storage. Existing published image URLs are retained.' : `${data.media_migration.state === 'failed' ? 'Media migration paused' : data.media_migration.phase === 'updating_references' ? 'Updating image references' : 'Moving existing originals to R2'}: ${data.media_migration.copied_files.toLocaleString()} ${data.media_migration.copied_files === 1 ? 'file' : 'files'} copied and verified.`}</p>
              {['queued', 'running'].includes(data.media_migration.state) && <p>The transfer continues automatically. You can close this page. New uploads go directly to R2; existing images remain available.</p>}
              {data.media_migration.error && data.media_migration.state !== 'complete_with_failures' && <><p>{data.media_migration.state === 'failed' ? 'Media migration needs attention. Review the details below, then retry.' : (data.media_migration.failed_files ?? 0) > 0 ? 'Some files were set aside and are not retried automatically. Review those files below; other transfers continue automatically.' : 'Retrying the transfer automatically.'}</p><details><summary>Migration error details</summary><p>{data.media_migration.error}</p></details></>}
              {!!data.media_migration.failed_media?.length && <details><summary>Files that could not be copied ({(data.media_migration.failed_media_total ?? data.media_migration.failed_media.length).toLocaleString()})</summary>
                <ul>{data.media_migration.failed_media.map(file => <li key={`${file.site_id}/${file.media_id}`}>{file.filename} ({file.site_id}{file.source_host ? `, from ${file.source_host}` : ''}): {file.message || file.code}{file.transient ? ' Retrying may succeed.' : ''}</li>)}</ul>
                {(data.media_migration.failed_media_total ?? 0) > data.media_migration.failed_media.length && <p>The first {data.media_migration.failed_media.length} are shown. The API and MCP list every file.</p>}
              </details>}
              {data.media_migration.state !== 'complete' && <button type="button" className="btn" disabled={busy} onClick={async () => {
                setBusy(true); setError('');
                try { if (['failed', 'complete_with_failures'].includes(data.media_migration?.state ?? '')) await request('/media-migration', 'POST', {}); await refresh(); }
                catch (error) { setError(error instanceof Error ? error.message : 'Could not check migration.'); }
                finally { setBusy(false); }
              }}>{data.media_migration.state === 'failed' ? 'Retry media migration' : data.media_migration.state === 'complete_with_failures' ? 'Retry files that could not be copied' : 'Refresh migration status'}</button>}
            </div>}
            {data.cloudflare.auth_method === 'oauth' && <details><summary>Replace R2 access keys</summary>{mediaAccessForm}</details>}
          </> : mediaBucket ? <>
            <p>R2 storage prepared</p>
            <p>Bucket: <strong style={{ overflowWrap: 'anywhere' }}>{mediaBucket}</strong></p>
            <h4>Finish R2 setup</h4>
            {/* An API key connection already gave R2 keys once: say why the same kind of keys is asked for again. */}
            {data.cloudflare.auth_method !== 'oauth' && data.cloudflare.credentials_saved && <p data-r2-keys-again>The R2 keys you entered when connecting were checked against <strong style={{ overflowWrap: 'anywhere' }}>{mediaBucket}</strong> only. Typeroll has since created a second bucket for published images, and uploads need keys that can write to both. If your keys already cover both buckets, paste the same keys again.</p>}
            {mediaAccessForm}
          </> : <>
            {checkingMedia && <p role="status">Checking R2 and preparing your storage…</p>}
            {mediaError && <button className="btn" style={{ whiteSpace: 'normal' }} disabled={busy || checkingMedia} onClick={() => void checkMedia(data.cloudflare.revision)}>
              {mediaError.code === 'r2_activation_required' ? 'I’ve activated R2 — check again' : 'Check R2 again'}
            </button>}
          </>}
        </div> : <p>Connect your Cloudflare account above to set up direct media uploads.</p>}
      </PublishingCard>
    </>}
  </div>;
}
