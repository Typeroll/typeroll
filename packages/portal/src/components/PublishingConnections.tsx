import { useEffect, useRef, useState, type FormEvent } from 'react';
import PublishingCard from './PublishingCard';
import ConnectionMenu from './ConnectionMenu';
import PublishingGithubConnection, { type GithubPublishingData } from './PublishingGithubConnection';
import PublishingCloudflareConnection, { useCloudflareClock } from './PublishingCloudflareConnection';
import { cloudflareCardState, cloudflareDiagnosisAt, cloudflareStatusWord, fallbackCloudflareDiagnosis, readCloudflareReturn } from './cloudflare-return';
import type { CloudflareConnectionDiagnosis } from '../lib/publishing/cloudflare-diagnosis';
import type { CloudflarePermissionReport } from '../lib/publishing/cloudflare-capabilities';
import type { CloudflarePermissionIssue } from '../lib/publishing/cloudflare-permission-issue';
import { DOMAIN_TOKEN_PERMISSION_LABELS, tokenPermissionLabel, tokenPermissionPurpose, tokenPermissions } from '../lib/publishing/cloudflare-token-permissions';
import { marked, useOrgWords, type OrgKey } from './org-i18n';
import { coreT } from './publishing-text';

/** The API token permissions of a connection made with API keys, as the form lists them. */
const TOKEN_PERMISSION_GROUPS: Array<{ title: OrgKey; note?: OrgKey; permissions: ReturnType<typeof tokenPermissions> }> = [
  { title: 'org.cloudflare.token_group_always', permissions: tokenPermissions('required') },
  { title: 'org.cloudflare.token_group_domains', note: 'org.cloudflare.token_group_domains_note', permissions: tokenPermissions('domains') },
  { title: 'org.cloudflare.token_group_optional', permissions: tokenPermissions('optional') },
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

async function send(failed: string, path = '', method = 'GET', body?: unknown) {
  const response = await fetch(`${API}${path}`, { method, cache: 'no-store',
    headers: { 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const data = await response.json();
  if (!response.ok) throw new PublishingRequestError(data.error || failed, data.code, data.details);
  return data;
}

export default function PublishingConnections() {
  const { t, language, labels } = useOrgWords();
  // The shared Cloudflare words (core.cloudflare.) from the same labels.
  const ct = coreT(labels);
  // English keeps the browser's own date and number forms, as before.
  const locale = language === 'en' ? undefined : language;
  const request = (path?: string, method?: string, body?: unknown) => send(t('org.publishing.update_failed'), path, method, body);
  const copied = (count: number) => t('org.media.copied_verified', { count, files: count.toLocaleString(locale) });
  const link = (href: string) => (text: string) => <a href={href} target="_blank" rel="noreferrer">{text}</a>;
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
      setMediaNotice(t('org.media.r2_prepared'));
    } catch (error) {
      // The provider check may have renewed OAuth before returning an R2 error.
      // Keep the retry bound to that new revision without triggering a loop.
      try {
        const latest = await request();
        checkedConnection.current = latest.cloudflare.revision;
        setData(latest);
      } catch { /* Keep the actionable setup error if metadata is unavailable. */ }
      setMediaError({ message: error instanceof Error ? error.message : t('org.media.r2_check_failed'),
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
      if (mediaAction) setMediaNotice(t('org.media.r2_connected_done'));
      else setNotice(t('org.cloudflare.updated'));
    } catch (error) {
      const message = error instanceof Error ? error.message : t('org.cloudflare.setup_failed');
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
    } catch (error) { setConnectionFeedback({ provider: 'cloudflare', error: true, message: error instanceof Error ? error.message : t('org.cloudflare.open_failed') }); }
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
        if (identity(current) !== identity(displayed)) throw new Error(t('org.publishing.changed_elsewhere'));
        await request(`/${provider}`, 'DELETE', { revision: current.revision });
      }
      // Reflect a successful disconnect even if a subsequent metadata read fails.
      setData({ ...latest, [provider]: { ...current, status: 'disconnected', credentials_saved: false, media_ready: false } });
      setConnectionFeedback({ provider, error: false, message: t('org.publishing.disconnected') });
      if (provider === 'cloudflare') window.dispatchEvent(new Event('typeroll:publishing-connection-changed'));
    } catch (error) {
      setConnectionFeedback({ provider, error: true, message: error instanceof Error ? error.message : t('org.publishing.disconnect_failed') });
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
    : fallbackCloudflareDiagnosis({ groupId: 'default', available: Boolean(data.cloudflare_setup?.available), connection: data.cloudflare, choices: data.cloudflare_choices }, ct)
    : fallbackCloudflareDiagnosis({ groupId: 'default', available: false, connection: { status: 'disconnected', revision: '', cloudflare: null } }, ct);
  const [cloudflareNow] = useCloudflareClock(cloudflareServed);
  const cloudflareView = cloudflareDiagnosisAt(cloudflareServed, cloudflareNow,
    cloudflareServed.outcome === 'choose' && !(data?.cloudflare_choices ?? []).length, ct);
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
    catch (error) { setMediaError({ message: error instanceof Error ? error.message : t('org.media.transfer_setup_failed') }); }
    finally { try { await refresh(); } catch { setMediaError({ message: t('org.media.refresh_failed') }); } finally { setCheckingTransfer(false); } }
  }
  useEffect(() => {
    if (mediaReady && data?.media_transfer?.state === 'automatic' && !checkingTransfer) void prepareTransfer();
  }, [mediaReady, data?.media_transfer?.state]);

  const mediaAccessForm = <div className="stack">
    <p>{t('org.media.paste_keys')}</p>
    <details><summary>{t('org.media.keys_how')}</summary>
    <p>{t('org.media.keys_intro')}</p>
    <a className="btn btn--secondary" style={{ alignSelf: 'flex-start', whiteSpace: 'normal' }} href={r2Overview} target="_blank" rel="noreferrer">{t('org.media.open_r2', { account: cloudflareAccount?.account_name ?? 'Cloudflare' })}</a>
    <ol style={{ paddingInlineStart: 24 }}>
      <li>{marked(t('org.media.keys_step1'))}</li>
      <li>{marked(t('org.media.keys_step2'))}</li>
      <li>{marked(t('org.media.keys_step3', { private: mediaBucket ?? '', public: cloudflareAccount?.public_bucket ?? t('org.media.public_bucket_later') }), { w: text => <strong style={{ overflowWrap: 'anywhere' }}>{text}</strong> })}</li>
      <li>{marked(t('org.media.keys_step4'))}</li>
    </ol>
    <p className="muted">{t('org.media.keys_not_api_token')}</p>
    <details><summary>{t('org.media.no_account_token')}</summary><p>{t('org.media.no_account_token_text')}</p></details>
    </details>
    <form className="stack" onSubmit={event => void submit('cloudflare', event)} autoComplete="off">
      <input type="hidden" name="action" value="save_media" />
      <div className="field"><label htmlFor="oauth-r2-access">R2 Access Key ID</label><input id="oauth-r2-access" name="access_key_id" type="password" required autoComplete="new-password" maxLength={512} /></div>
      <div className="field"><label htmlFor="oauth-r2-secret">R2 Secret Access Key</label><input id="oauth-r2-secret" name="secret_access_key" type="password" required autoComplete="new-password" maxLength={512} /></div>
      <button className="btn" disabled={busy || checkingMedia}>{busy ? t('org.media.verifying') : t('org.media.verify_finish')}</button>
    </form>
  </div>;

  return <div style={{ maxWidth: 760 }} aria-busy={busy || checkingMedia}>
    {error && <p role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {!data ? <>{([['github', t('org.github.account')], ['cloudflare', t('org.cloudflare.account')], ['media', t('org.media.title')]] as const).map(([key, title]) => <PublishingCard key={key} id={`loading-${key}`} title={title} state={error ? 'error' : 'waiting'} status={error ? t('org.publishing.settings_failed') : t('org.common.loading')}><p className="muted">{error ? t('org.publishing.reload') : t('org.publishing.checking_settings')}</p></PublishingCard>)}</> : <>
      <PublishingGithubConnection data={data} disabled={busy || checkingMedia} disconnecting={disconnecting === 'github'} returned={githubReturn}
        returnedInstallation={githubInstallation}
        onRefresh={refresh} onDisconnect={() => void disconnect('github')}
        feedback={connectionFeedback?.provider === 'github' && <p ref={feedbackRef} tabIndex={-1} role={connectionFeedback.error ? 'alert' : 'status'}>{connectionFeedback.message}</p>} />
      <PublishingCard id="cloudflare" title={t('org.cloudflare.account')} state={disconnecting === 'cloudflare' ? 'waiting' : connectionFeedback?.provider === 'cloudflare' && connectionFeedback.error ? 'error' : cloudflareView.outcome === 'connected' && permissionIssue ? 'error' : cloudflareCardState(cloudflareView)} status={disconnecting === 'cloudflare' ? t('org.publishing.disconnecting') : connectionFeedback?.provider === 'cloudflare' && connectionFeedback.error ? t('org.publishing.state_error') : cloudflareView.outcome === 'connected' && permissionIssue ? marked(approveInCloudflare ? t('org.cloudflare.connected_approval', { account: cloudflareAccount?.account_name ?? 'Cloudflare' }) : t('org.cloudflare.connected_missing', { account: cloudflareAccount?.account_name ?? 'Cloudflare', permissions: missingPermissions ?? '' })) : cloudflareView.outcome === 'connected' ? <>{marked(t('org.publishing.connected_to', { account: cloudflareAccount?.account_name ?? 'Cloudflare' }))}{'\u00a0'}<span className="publishing-card__check" aria-hidden="true">✓</span></>
          : cloudflareView.outcome === 'needs_attention' ? t('org.cloudflare.connected_attention', { account: cloudflareAccount?.account_name ?? 'Cloudflare' }) : cloudflareStatusWord(cloudflareView.outcome, apiKeysOnly, ct)}
        actions={data.cloudflare.status === 'connected' ? <ConnectionMenu label="Cloudflare" labels={labels ?? undefined} disabled={busy || checkingMedia} busy={disconnecting === 'cloudflare'}
          items={data.cloudflare_setup?.available ? [{ label: t('org.cloudflare.reconnect'), onSelect: () => void reconnectCloudflare() }] : []}
          consequence={t('org.cloudflare.disconnect_consequence')}
          onDisconnect={() => void disconnect('cloudflare')} /> : undefined}>
        <PublishingCloudflareConnection groupId="default" labels={labels ?? undefined} connection={data.cloudflare} diagnosis={data.cloudflare_diagnosis} choices={data.cloudflare_choices} permissions={permissionIssue ? undefined : data.cloudflare_permissions}
          available={Boolean(data.cloudflare_setup?.available)} apiKeys={data.encryption_available} returned={cloudflareReturn} disabled={busy || checkingMedia || disconnecting === 'cloudflare'}
          onRefresh={async () => { await refresh(); window.dispatchEvent(new Event('typeroll:publishing-connection-changed')); }} />
        {permissionIssue && approveInCloudflare && <div role="alert" className="stack" data-cloudflare-permission-issue={permissionIssue.missing_permissions.join(' ')}>
          <p>{permissionIssue.source === 'media_transfer' ? t('org.cloudflare.approve_needed_media') : t('org.cloudflare.approve_needed_builds')}</p>
          <div><button type="button" className="btn" disabled={busy} onClick={() => void reconnectCloudflare()}>{busy ? t('org.cloudflare.opening') : t('org.cloudflare.approve')}</button></div>
          <details><summary>{t('org.common.details')}</summary><div className="stack">
            <p>{t('org.cloudflare.missing_observed', { permissions: missingPermissions ?? '', date: `${new Date(permissionIssue.checked_at).toLocaleString(locale)}${permissionIssue.http_status ? ` (HTTP ${permissionIssue.http_status})` : ''}` })}</p>
            {mediaReady && <div><button type="button" className="btn btn--secondary" disabled={checkingTransfer} onClick={() => void prepareTransfer(true)}>{checkingTransfer ? t('org.common.checking') : t('org.common.check_again')}</button></div>}
          </div></details>
        </div>}
        {permissionIssue && !approveInCloudflare && <div role="alert" className="stack" data-cloudflare-permission-issue={permissionIssue.missing_permissions.join(' ')}>
          <strong>{t('org.cloudflare.missing', { permissions: missingPermissions ?? '' })}</strong>
          <p style={{ overflowWrap: 'anywhere' }}>{permissionIssue.message}</p>
          <p className="muted">{t('org.cloudflare.observed_clears', { date: new Date(permissionIssue.checked_at).toLocaleString(locale) })}</p>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button type="button" className="btn btn-primary" onClick={openRotateKeys}>{t('org.cloudflare.rotate_with', { permissions: missingPermissions ?? '' })}</button>
            {mediaReady && <button type="button" className="btn" disabled={checkingTransfer} onClick={() => void prepareTransfer(true)}>{checkingTransfer ? t('org.common.checking') : t('org.common.check_again')}</button>}
          </div>
        </div>}
        {data.cloudflare.status === 'connected' && <details><summary>{t('org.cloudflare.git_once')}</summary><ol>
          <li>{t('org.cloudflare.git_step1')}</li>
          <li>{t('org.cloudflare.git_step2')}</li>
          <li>{t('org.cloudflare.git_step3')}</li>
        </ol></details>}
        <details ref={rotateKeys}><summary>{data.cloudflare.credentials_saved && data.cloudflare.auth_method !== 'oauth' ? t('org.cloudflare.rotate_keys') : apiKeysOnly ? t('org.cloudflare.connect_keys') : t('org.cloudflare.connect_keys_instead')}</summary><div className="stack">
        <p>{t('org.cloudflare.token_intro', { permissions: DOMAIN_TOKEN_PERMISSION_LABELS.join(', ') })}</p>
        <details data-cloudflare-token-permissions><summary>{t('org.cloudflare.token_all')}</summary><div className="stack">
          {TOKEN_PERMISSION_GROUPS.map(group => <div key={group.title}>
            <p><strong>{t(group.title)}</strong>{group.note ? ` ${t(group.note)}` : ''}</p>
            <ul>{group.permissions.map(permission => <li key={`${permission.level}-${tokenPermissionLabel(permission)}`}>
              <strong>{permission.level === 'zone' ? 'Zone' : 'Account'} → {tokenPermissionLabel(permission)}</strong>: {tokenPermissionPurpose(permission, t)}.</li>)}</ul>
          </div>)}
          <p className="muted">{t('org.cloudflare.token_missing_note')}</p>
        </div></details>
        <p>{marked(t('org.cloudflare.token_user'))}</p>
        <details><summary>{t('org.cloudflare.setup_title')}</summary>
          <ol>
            <li>{marked(t('org.cloudflare.setup_step1'), { a: link('https://dash.cloudflare.com/') })}</li>
            <li>{marked(t('org.cloudflare.setup_step2'), { a: link('https://dash.cloudflare.com/profile/api-tokens') })}</li>
            <li>{marked(t('org.cloudflare.setup_step3'))}</li>
            <li>{marked(t('org.cloudflare.setup_step4'))}</li>
            <li>{marked(t('org.cloudflare.setup_step5', { button: t('org.cloudflare.verify_save') }))}</li>
          </ol>
          <p>{t('org.cloudflare.setup_once')}</p>
        </details>
        <p className="muted">{t('org.cloudflare.check_note')}</p>
        {!data.encryption_available ? <p>{t('org.cloudflare.no_encryption')}</p> :
          <form className="stack" onSubmit={(event) => void submit('cloudflare', event)} autoComplete="off">
            <div className="field"><label htmlFor="cf-account">{t('org.cloudflare.account_id')}</label><p id="cf-account-help" className="muted">{marked(t('org.cloudflare.account_id_help'), { a: link('https://dash.cloudflare.com/') })}</p><input aria-describedby="cf-account-help" id="cf-account" name="account_id" required pattern="[a-f0-9]{32}" maxLength={32} defaultValue={data.cloudflare.cloudflare?.account_id ?? ''} readOnly={Boolean(data.cloudflare.cloudflare)} /></div>
            <div className="field"><label htmlFor="r2-bucket">{t('org.cloudflare.bucket_name')}</label><input id="r2-bucket" name="bucket" required maxLength={63} defaultValue={data.cloudflare.cloudflare?.bucket ?? ''} readOnly={Boolean(data.cloudflare.cloudflare)} /></div>
            <div className="field"><label htmlFor="cf-token">{t('org.cloudflare.api_token')}</label><input id="cf-token" name="api_token" type="password" required maxLength={512} autoComplete="new-password" /></div>
            <div className="field"><label htmlFor="r2-access">R2 Access Key ID</label><input id="r2-access" name="access_key_id" type="password" required maxLength={512} autoComplete="new-password" /></div>
            <div className="field"><label htmlFor="r2-secret">R2 Secret Access Key</label><input id="r2-secret" name="secret_access_key" type="password" required maxLength={512} autoComplete="new-password" /></div>
            {sharedWith && <div role="alert" className="stack" data-cloudflare-shared style={{ padding: 12, border: '1px solid var(--color-border)', borderLeft: '4px solid #4338ca', borderRadius: 8 }}>
              <p style={{ margin: 0, overflowWrap: 'anywhere' }}>{marked(t('org.cloudflare.shared_account', { organizations: sharedWith.join(', ') }))}</p>
              <label style={{ display: 'flex', gap: 8, alignItems: 'center' }}><input type="checkbox" name="confirm_shared_account" value="true" required /> {t('org.cloudflare.use_shared')}</label>
            </div>}
            <button className="btn" disabled={busy || checkingMedia} type="submit">{busy ? t('org.cloudflare.checking_connection') : t('org.cloudflare.verify_save')}</button>
          </form>}
        </div></details>
        {connectionFeedback?.provider === 'cloudflare' && <p ref={feedbackRef} tabIndex={-1} role={connectionFeedback.error ? 'alert' : 'status'}>{connectionFeedback.message}</p>}
      </PublishingCard>
      <PublishingCard id="media" title={t('org.media.title')}
        state={checkingMedia ? 'waiting' : mediaError || !mediaReady || ['failed', 'complete_with_failures'].includes(data.media_migration?.state ?? '') ? 'error' : ['queued', 'running'].includes(data.media_migration?.state ?? '') ? 'waiting' : 'ready'}
        status={checkingMedia ? t('org.media.status_checking') : data.cloudflare.status !== 'connected' ? t('org.media.status_needs_cloudflare') : mediaError ? t('org.media.status_attention') : !mediaReady ? t('org.media.status_setup') : data.media_migration?.state === 'failed' ? t('org.media.status_migration_attention') : data.media_migration?.state === 'complete_with_failures' ? t('org.media.status_some_failed') : ['queued', 'running'].includes(data.media_migration?.state ?? '') ? t('org.media.status_moving') : t('org.media.status_connected')}>
        {data.cloudflare.status === 'connected' ? <div className="stack">
          {(mediaError || mediaNotice) && <div ref={mediaFeedback} tabIndex={-1} role={mediaError ? 'alert' : 'status'} className="stack" style={{ padding: 16, border: `2px solid var(${mediaError ? '--color-danger' : '--color-success'})`, borderRadius: 8, scrollMarginTop: 72 }}>
            {mediaError?.code === 'r2_activation_required' ? <>
              <strong>{t('org.media.r2_not_activated', { account: cloudflareAccount?.account_name ?? 'Cloudflare' })}</strong>
              <details><summary>{t('org.media.activate_how')}</summary><p>{marked(t('org.media.activate_steps'))}</p>
              <a href={r2Overview} target="_blank" rel="noreferrer">{t('org.media.open_activation', { account: cloudflareAccount?.account_name ?? 'Cloudflare' })}</a>
              <p>{t('org.media.activate_return')}</p></details>
            </> : <p style={{ overflowWrap: 'anywhere' }}>{mediaError?.message || mediaNotice}</p>}
          </div>}
          {mediaReady ? <>
            <p>{t('org.media.verified')}</p>
            {data.media_transfer && <div className="stack" role={data.media_transfer.state === 'error' ? 'alert' : 'status'}>
              <strong>{t('org.media.transfers')} · {checkingTransfer ? t('org.media.setting_up') : data.media_transfer.state === 'ready' ? t('org.publishing.state_ready') : data.media_transfer.state === 'error' ? t('org.publishing.state_error') : t('org.media.automatic_setup')}</strong>
              <p>{approvesTransfers ? t('org.media.approve_needed') : data.media_transfer.message}</p>
              {data.media_transfer.state === 'error' && (approvesTransfers
                ? <form onSubmit={event => void submit('cloudflare', event)}><input type="hidden" name="action" value="start" /><button className="btn" disabled={busy}>{t('org.cloudflare.approve')}</button></form>
                : <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  {data.media_transfer.code === 'media_transfer_permission_required' && <button type="button" className="btn btn-primary" onClick={openRotateKeys}>{t('org.cloudflare.rotate_keys')}</button>}
                  <button className="btn" disabled={checkingTransfer} onClick={() => void prepareTransfer(true)}>{t('org.media.retry_transfer')}</button>
                </div>)}
            </div>}

            <details><summary>{t('org.media.storage_details')}</summary><p>{t('org.media.private_bucket')} <strong style={{ overflowWrap: 'anywhere' }}>{mediaBucket}</strong></p>
            <p>{t('org.media.public_bucket')} <strong style={{ overflowWrap: 'anywhere' }}>{cloudflareAccount?.public_bucket}</strong></p></details>
            {data.media_migration && <div role="status">
              <p>{data.media_migration.state === 'complete_with_failures' ? `${copied(data.media_migration.copied_files)} ${t('org.media.failed_set_aside', { count: data.media_migration.failed_files ?? 0, files: (data.media_migration.failed_files ?? 0).toLocaleString(locale) })}` : data.media_migration.state === 'complete' ? data.media_migration.copied_files === 0 ? t('org.media.nothing_to_move') : t('org.media.moved') : `${data.media_migration.state === 'failed' ? t('org.media.migration_paused') : data.media_migration.phase === 'updating_references' ? t('org.media.updating_references') : t('org.media.moving_originals')}: ${copied(data.media_migration.copied_files)}`}</p>
              {['queued', 'running'].includes(data.media_migration.state) && <p>{t('org.media.continues')}</p>}
              {data.media_migration.error && data.media_migration.state !== 'complete_with_failures' && <><p>{data.media_migration.state === 'failed' ? t('org.media.migration_attention') : (data.media_migration.failed_files ?? 0) > 0 ? t('org.media.some_set_aside') : t('org.media.retrying')}</p><details><summary>{t('org.media.error_details')}</summary><p>{data.media_migration.error}</p></details></>}
              {!!data.media_migration.failed_media?.length && <details><summary>{t('org.media.failed_files', { files: (data.media_migration.failed_media_total ?? data.media_migration.failed_media.length).toLocaleString(locale) })}</summary>
                <ul>{data.media_migration.failed_media.map(file => <li key={`${file.site_id}/${file.media_id}`}>{file.filename} ({file.site_id}{file.source_host ? `, ${t('org.media.from_host', { host: file.source_host })}` : ''}): {file.message || file.code}{file.transient ? ` ${t('org.media.retry_may_succeed')}` : ''}</li>)}</ul>
                {(data.media_migration.failed_media_total ?? 0) > data.media_migration.failed_media.length && <p>{t('org.media.first_shown', { count: data.media_migration.failed_media.length })}</p>}
              </details>}
              {data.media_migration.state !== 'complete' && <button type="button" className="btn" disabled={busy} onClick={async () => {
                setBusy(true); setError('');
                try { if (['failed', 'complete_with_failures'].includes(data.media_migration?.state ?? '')) await request('/media-migration', 'POST', {}); await refresh(); }
                catch (error) { setError(error instanceof Error ? error.message : t('org.media.check_failed')); }
                finally { setBusy(false); }
              }}>{data.media_migration.state === 'failed' ? t('org.media.retry_migration') : data.media_migration.state === 'complete_with_failures' ? t('org.media.retry_failed_files') : t('org.media.refresh_status')}</button>}
            </div>}
            {data.cloudflare.auth_method === 'oauth' && <details><summary>{t('org.media.replace_keys')}</summary>{mediaAccessForm}</details>}
          </> : mediaBucket ? <>
            <p>{t('org.media.prepared')}</p>
            <p>{t('org.media.bucket')} <strong style={{ overflowWrap: 'anywhere' }}>{mediaBucket}</strong></p>
            <h4>{t('org.media.finish_setup')}</h4>
            {/* An API key connection already gave R2 keys once: say why the same kind of keys is asked for again. */}
            {data.cloudflare.auth_method !== 'oauth' && data.cloudflare.credentials_saved && <p data-r2-keys-again>{marked(t('org.media.keys_again', { bucket: mediaBucket }), { w: text => <strong style={{ overflowWrap: 'anywhere' }}>{text}</strong> })}</p>}
            {mediaAccessForm}
          </> : <>
            {checkingMedia && <p role="status">{t('org.media.checking_preparing')}</p>}
            {mediaError && <button className="btn" style={{ whiteSpace: 'normal' }} disabled={busy || checkingMedia} onClick={() => void checkMedia(data.cloudflare.revision)}>
              {mediaError.code === 'r2_activation_required' ? t('org.media.activated_check') : t('org.media.check_again')}
            </button>}
          </>}
        </div> : <p>{t('org.media.connect_first')}</p>}
      </PublishingCard>
    </>}
  </div>;
}
