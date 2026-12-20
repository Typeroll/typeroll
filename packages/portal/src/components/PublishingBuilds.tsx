import { useEffect, useRef, useState } from 'react';
import { Copy, ExternalLink } from 'lucide-react';
import PublishingCard from './PublishingCard';
import { queueSentence } from './useDeployProgress';
import type { BuildEngine } from '../lib/builds/cloudflare';
import type { BuildProvider } from '../lib/builds/state';
import type { readBuildSettings } from '../lib/builds/selection';
type BuildSettings = Awaited<ReturnType<typeof readBuildSettings>>;
import './PublishingBuilds.css';

/**
 * Announces build settings a card on the Publishing page read or saved, so the
 * other cards keep the current selection revision without reloading.
 */
export const BUILD_SETTINGS_EVENT = 'typeroll:build-settings';
export interface BuildSettingsEventDetail { source: 'builds' | 'agents'; settings: { selection: { revision: string } } }

export default function PublishingBuilds({ refreshAfterCloudflareReturn = false }: { refreshAfterCloudflareReturn?: boolean }) {
  // The server captures the callback result before another island clears the URL.
  const pendingConnectionCheck = useRef(refreshAfterCloudflareReturn);
  const [engine, setEngine] = useState<BuildEngine | null>(null);
  const [settings, setSettings] = useState<BuildSettings | null>(null);
  const viewing = useRef<BuildProvider | null>(null);
  function adopt(value: BuildSettings | BuildEngine, provider?: BuildProvider, announce = true) {
    if ('engines' in value) {
      if (announce) window.dispatchEvent(new CustomEvent<BuildSettingsEventDetail>(BUILD_SETTINGS_EVENT, { detail: { source: 'builds', settings: value as unknown as BuildSettingsEventDetail['settings'] } }));
      setSettings(value); viewing.current = provider ?? viewing.current ?? value.selection.provider; setEngine(value.engines[viewing.current]); }
    else setEngine(value);
  }
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('');
  const inFlight = useRef(false), awaitingReturn = useRef(false);
  async function refreshChangedSettings(response: Response, value: { code?: string }, provider: BuildProvider) {
    if (response.status !== 409 || value.code !== 'build_settings_changed') return false;
    // A completed background build changes the revision. Read its result instead
    // of repeating the stale request or replaying a setup mutation.
    const latest = await fetch('/api/orgs/publishing/builds');
    const settings = await latest.json();
    if (!latest.ok) throw Error(settings.error || 'Could not refresh build status. Try Refresh status again.');
    adopt(settings, provider);
    setError('');
    const current = settings.engines?.[provider] ?? settings;
    setNotice(current.issue?.message || (current.state === 'ready' ? 'Shared build engine ready.' : 'Build status updated.'));
    return true;
  }
  async function load() {
    try {
      const response = await fetch('/api/orgs/publishing/builds');
      const value = await response.json();
      if (!response.ok) throw Error(value.error || 'Could not read build settings.');
      adopt(value); setError('');
      // Refresh older setup records and permissions after the OAuth return.
      if ((value.state === 'build_token_required' && value.worker_found === undefined) || pendingConnectionCheck.current) {
        pendingConnectionCheck.current = false;
        await check(value);
      }
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not read build settings.'); }
  }
  useEffect(() => { void load(); }, []);
  useEffect(() => {
    // The Build agents card saved local build settings, which changes the selection revision.
    const changed = (event: Event) => {
      const detail = (event as CustomEvent<BuildSettingsEventDetail>).detail;
      if (detail?.source !== 'builds' && detail?.settings && 'engines' in detail.settings) adopt(detail.settings as unknown as BuildSettings, undefined, false);
    };
    window.addEventListener(BUILD_SETTINGS_EVENT, changed);
    return () => window.removeEventListener(BUILD_SETTINGS_EVENT, changed);
  }, []);
  // The one step only a person can do is the build token in Cloudflare. Everything around it runs by itself:
  // the build project is prepared, the page notices the token, and setup then finishes with a test build.
  const autoPrepared = useRef(false), sawTokenStep = useRef(false), autoFinished = useRef(false);
  useEffect(() => {
    if (!engine || engine.provider === 'github' || engine.state !== 'build_token_required' || busy || error) return;
    sawTokenStep.current = true;
    if (!engine.worker_found && !autoPrepared.current) { autoPrepared.current = true; void setup(); return; }
    if (!engine.worker_found) return;
    const timer = window.setInterval(() => { if (!inFlight.current && document.visibilityState === 'visible') void check(); }, 10000);
    return () => window.clearInterval(timer);
  }, [engine, busy, error]);
  useEffect(() => {
    if (!engine || !sawTokenStep.current || autoFinished.current || busy || error) return;
    if (engine.state === 'qualification_required' && engine.issue?.code !== 'build_verification_running') { autoFinished.current = true; void setup(); }
  }, [engine, busy, error]);
  useEffect(() => {
    if (engine?.issue?.code !== 'build_verification_running' && !settings?.active_jobs.length) return;
    const timer = window.setInterval(() => { if (!inFlight.current && document.visibilityState === 'visible') void (engine?.issue?.code === 'build_verification_running' ? check() : load()); }, 15000);
    return () => window.clearInterval(timer);
  }, [engine, settings]);
  useEffect(() => {
    const returned = () => {
      if (awaitingReturn.current && document.visibilityState === 'visible' && !inFlight.current && engine) {
        awaitingReturn.current = false;
        void check(engine);
      }
    };
    window.addEventListener('focus', returned);
    document.addEventListener('visibilitychange', returned);
    return () => { window.removeEventListener('focus', returned); document.removeEventListener('visibilitychange', returned); };
  }, [engine]);
  async function check(current = engine) {
    if (!current || inFlight.current) return;
    inFlight.current = true; setBusy(true); setError(''); setNotice('');
    try {
      const response = await fetch('/api/orgs/publishing/builds', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ revision: current.revision, ...(current.provider === 'github' ? { provider: 'github' } : {}) }) });
      const value = await response.json();
      if (await refreshChangedSettings(response, value, current.provider)) return;
      if (!response.ok) throw Error(value.error || 'Could not check build setup.');
      adopt(value, current.provider); setNotice(value.engines?.[current.provider]?.issue?.message || value.issue?.message || 'Build setup checked.');
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not check build setup.'); }
    finally { inFlight.current = false; setBusy(false); }
  }
  async function approve() {
    if (inFlight.current) return;
    inFlight.current = true; setBusy(true); setError('');
    try {
      const response = await fetch('/api/orgs/publishing/cloudflare', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'start', build_access: true }) });
      const value = await response.json();
      if (!response.ok) throw Error(value.error || 'Could not start build permission approval.');
      const url = new URL(value.authorization_url);
      if (url.origin !== 'https://dash.cloudflare.com' || url.pathname !== '/oauth2/auth') throw Error('Unexpected Cloudflare authorization address.');
      window.location.assign(url.href);
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not start permission approval.'); inFlight.current = false; setBusy(false); }
  }
  async function setup() {
    if (!engine || inFlight.current) return;
    inFlight.current = true; setBusy(true); setError(''); setNotice('Preparing the shared build engine…');
    try {
      const response = await fetch('/api/orgs/publishing/builds', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'setup', revision: engine.revision, ...(engine.provider === 'github' ? { provider: 'github' } : {}) }) });
      const value = await response.json();
      if (await refreshChangedSettings(response, value, engine.provider)) return;
      if (!response.ok) throw Error(value.error || 'Could not set up shared builds.');
      adopt(value, engine.provider); setNotice(value.engines?.[engine.provider]?.issue?.message || value.issue?.message || 'Build engine checked.');
    } catch (e) {
      setNotice('');
      setError(e instanceof Error ? e.message : 'Could not set up shared builds.');
      // Setup can persist a new failure state and revision before returning an error.
      // Read it without starting another permission check or setup attempt.
      try {
        const response = await fetch('/api/orgs/publishing/builds');
        if (response.ok) adopt(await response.json(), engine.provider);
      } catch { /* Keep the original actionable error when the status read also fails. */ }
    }
    finally { inFlight.current = false; setBusy(false); }
  }
  async function manage(action: 'select' | 'cancel', key?: string) {
    if (!settings || !engine || inFlight.current) return;
    inFlight.current = true; setBusy(true); setError(''); setNotice('');
    try {
      const response = await fetch('/api/orgs/publishing/builds', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action, provider: engine.provider, revision: settings.selection.revision, ...(key ? { key } : {}) }) });
      const value = await response.json();
      if (!response.ok) throw Error(value.error || 'Could not update build settings.');
      adopt(value, engine.provider);
      setNotice(action === 'cancel' ? 'Build cancelled. It cannot publish a site.' : `Saved. New publications will build on ${engine.provider === 'github' ? 'GitHub Actions' : 'Cloudflare'}. Existing jobs keep their build provider.`);
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not update build settings.'); }
    finally { inFlight.current = false; setBusy(false); }
  }
  async function autoUpdate(enabled: boolean) {
    if (!settings || !engine || inFlight.current) return;
    inFlight.current = true; setBusy(true); setError(''); setNotice('');
    try {
      const response = await fetch('/api/orgs/publishing/builds', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'auto_update', enabled, revision: settings.selection.revision }) });
      const value = await response.json();
      if (!response.ok) throw Error(value.error || 'Could not update build settings.');
      adopt(value, engine.provider);
      setNotice(enabled ? 'Saved. The next publication updates an outdated engine first.' : 'Saved. Update the engine yourself when an update is available.');
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not update build settings.'); }
    finally { inFlight.current = false; setBusy(false); }
  }
  async function copy(value: string, label: string) {
    try { await navigator.clipboard.writeText(value); setNotice(`${label} copied.`); }
    catch { setError(`Could not copy ${label.toLowerCase()}. Select the text and copy it manually.`); }
  }
  const state = engine?.state;
  const runnerOwner = engine?.runner_owner ?? null;
  const github = engine?.provider === 'github';
  const active = !settings || settings.selection.provider === engine?.provider;
  const needsToken = !github && state === 'build_token_required';
  const chooseToken = needsToken && engine?.issue?.code === 'build_token_selection_required';
  const verifying = engine?.issue?.code === 'build_verification_running';
  const readyToSetUp = state === 'qualification_required' && !verifying;
  const setupLabel = state === 'ready' || engine?.issue?.code === 'build_engine_update_required' ? 'Update build engine' : needsToken && !engine?.worker_found ? 'Prepare build project' : 'Finish build setup';
  const projectUrl = engine?.worker_found && /^[a-f0-9]{32}$/.test(engine.account_id ?? '') && /^[a-z0-9-]+$/.test(engine.worker_name)
    ? `https://dash.cloudflare.com/${engine.account_id}/workers/services/view/${engine.worker_name}/production/settings` : null;
  const status = busy ? 'Updating build settings…' : error ? 'Build setup needs attention' : state === 'ready' ? 'Shared build engine ready' : state === 'approval_required' ? 'Build permissions required' : state === 'qualification_required' ? verifying ? 'Running a test build…' : 'Ready to finish setup' : needsToken ? chooseToken ? 'Action needed · Choose a build token' : 'Action needed · Create a build token' : 'Shared build engine setup';
  return <PublishingCard id="publishing-builds" title="Builds"
    state={error || ['approval_required', 'error'].includes(state ?? '') ? 'error' : state === 'ready' ? 'ready' : 'waiting'} status={status}>
    <p>Choose where this organization builds its sites and versions. Finished static files go to each site’s Hosting Group.</p>
    {settings && <>
      <p>New publications use <strong>{settings.selection.provider === 'github' ? 'GitHub Actions' : 'Cloudflare'}</strong>.</p>
      <div className="field"><label htmlFor="build-provider">Build provider</label><select id="build-provider" disabled={busy} value={engine?.provider ?? settings.selection.provider} onChange={event => {
        const provider = event.target.value as BuildProvider; viewing.current = provider; setEngine(settings.engines[provider]); setError(''); setNotice('');
      }}><option value="cloudflare">Cloudflare</option><option value="github">GitHub Actions</option></select></div>
    </>}
    {github && <p>Build minutes count toward this GitHub account’s Actions allowance. Media stays in the organization’s R2 storage.</p>}
    {engine?.account_name && <p>Build account: <strong>{engine.account_name}</strong></p>}
    {readyToSetUp && <div className="publishing-builds__setup"><h3>Next: {setupLabel.toLowerCase()}</h3><p>Click <strong>{setupLabel}</strong> below. Typeroll will prepare the build environment and run a test build automatically. The status here will update when it finishes.</p><p>This sets up builds for your organization. It does not publish or change any live site.</p></div>}
    {verifying && <p>Typeroll is running a test build. You can leave this page; setup continues in the background. The status updates automatically.</p>}
    {state === 'ready' && <p>{active ? 'Shared builds are active. New publications build in this account and upload static files to the site’s Hosting Group.' : 'This engine is ready. Select it below to use it for new publications.'}</p>}
    {engine?.update_available && (state === 'ready' || engine.update_reason === 'capability_missing') && <p role="status" data-reason={engine.update_reason ?? undefined}>
      <strong>Build engine update available.</strong>{' '}
      {engine.update_reason === 'capability_missing'
        ? 'This engine lacks a capability this version of Typeroll needs, so sites cannot be published until it is updated.'
        : 'This engine runs older code than this version of Typeroll. Publishing still works.'}{' '}
      {settings?.selection.auto_update
        ? 'Automatic updates are on: the next publication installs the new engine and runs a test build first.'
        : <>Select <strong>Update build engine</strong> when no build is running to get the newest fixes, including the cause of a failed build in the deploy status.</>}
    </p>}
    {settings && engine && (state === 'ready' || engine.update_available) && <div className="publishing-builds__option">
      <label className="publishing-builds__check"><input type="checkbox" checked={settings.selection.auto_update} disabled={busy} onChange={event => void autoUpdate(event.target.checked)} /> Keep the build engine updated automatically</label>
      <p className="muted">When a newer engine is available, the next publication installs it and runs a test build before building the site. If the test build fails, the previous engine is put back and the publication continues on it. A build that fails in a way the newer engine fixes is updated and built once more.</p>
    </div>}
    {github && state !== 'ready' && <p>Set up once for this organization. Typeroll creates a private build repository and runs a verification build through the existing GitHub connection.</p>}
    {needsToken && <div className="publishing-builds__setup">
      <h3>One step in Cloudflare</h3>
      {settings?.github_connected ? <p>Your GitHub account is already connected. Choose <strong>GitHub Actions</strong> as build provider above to skip this step entirely.</p> : null}
      {projectUrl ? <>
        <p>{chooseToken ? 'Cloudflare has several build tokens. Choose one for this project' : 'Cloudflare only lets you create a build token in its own dashboard'}. It takes about a minute.</p>
        <a className="btn" href={projectUrl} target="_blank" rel="noopener noreferrer" onClick={() => { awaitingReturn.current = true; }}>Open {engine?.account_name ? `${engine.account_name} in ` : ''}Cloudflare <ExternalLink size={16} aria-hidden="true" /></a>
        <ol>
          <li>Under <strong>Settings → Builds → Git repository</strong>, select <strong>GitHub</strong>, then <strong>Connect</strong> (not <em>API token for external CI/CD</em>). As <strong>Git account</strong>, choose <strong>{runnerOwner ?? 'the GitHub account connected to Typeroll'}</strong>. If it is not listed, add it there and install Cloudflare’s GitHub app on it. Then select the repository <code>{engine?.runner_repo}</code> and the branch <code>main</code>.</li>
          <li>Enter the commands:
            <div className="publishing-builds__commands">
              {([['Build command', 'npm run build'], ['Deploy command', 'npm run qualify:artifact']] as const).map(([label, command]) => <div key={label}>
                <strong>{label}</strong><div><code>{command}</code><button type="button" className="btn btn--secondary" aria-label={`Copy ${label.toLowerCase()}`} onClick={() => void copy(command, label)}><Copy size={16} aria-hidden="true" /> Copy</button></div>
              </div>)}
            </div>
          </li>
          <li>Under <strong>API token</strong>, select <strong>{chooseToken ? 'the token to use' : 'Create new token'}</strong>, then <strong>Save</strong>.</li>
        </ol>
        <p className="muted">This page notices the token by itself and then finishes the setup with a test build. No site is published.</p>
      </> : <p>{busy ? `Preparing the build project in ${engine?.account_name ?? 'Cloudflare'}…` : 'The build project is being prepared.'}</p>}
    </div>}
    {engine && state !== 'approval_required' && !verifying && !needsToken && <button className="btn" disabled={busy} onClick={() => void setup()}>{setupLabel}</button>}
    {!needsToken && <button className="btn btn--secondary" disabled={busy || !engine} onClick={() => void check()}>{busy ? 'Checking…' : 'Refresh status'}</button>}
    {github && state === 'approval_required' && <a className="btn" href="#github">Review GitHub permissions</a>}
    {!github && state === 'approval_required' && engine?.issue?.next_action !== 'rotate_api_token' && <button className="btn" disabled={busy} onClick={() => void approve()}>Approve build permissions</button>}
    {/* An API token connection cannot be approved in Cloudflare: its token is replaced on the Cloudflare account card. */}
    {!github && engine?.issue?.next_action === 'rotate_api_token' && <a className="btn" href="#cloudflare">Rotate API and R2 keys</a>}
    {settings && !active && state === 'ready' && <button className="btn" disabled={busy} onClick={() => void manage('select')}>Use {github ? 'GitHub Actions' : 'Cloudflare'} for new builds</button>}
    {!!settings?.active_jobs.length && <section className="publishing-builds__activity" aria-label="Active builds"><h3>Active builds</h3><ul>{settings.active_jobs.map(job => <li key={job.key}>
      <div><strong>{job.site_name}</strong><span>{job.version_id} · {job.runner?.type === 'agent' ? `Build agent: ${job.runner.name ?? job.runner.agent_id ?? 'unnamed'}` : job.provider === 'github' ? 'GitHub Actions' : 'Cloudflare'} · {job.status === 'publishing' ? 'Uploading and verifying' : job.status === 'running' ? 'Building' : 'Queued'}</span>{job.queue && <span role="status">{queueSentence(job.queue.message)} Starts automatically; you can close this page.</span>}{job.static_verification && <span role="status">Verifying static files: {job.static_verification.completed} of {job.static_verification.total} checked on your build account. Continues automatically; you can close this page.</span>}{job.media_preparation && job.media_preparation.completed < job.media_preparation.total && <span role="status">Preparing media: {job.media_preparation.completed} of {job.media_preparation.total} files ready. Continues automatically; you can close this page.</span>}</div>
      {job.provider === 'github' && job.status !== 'publishing' && <button className="btn btn--secondary" disabled={busy} onClick={() => void manage('cancel', job.key)} aria-label={`Cancel build for ${job.site_name}`}>Cancel build</button>}
    </li>)}</ul></section>}
    {!!settings?.awaiting_approval?.length && <section className="publishing-builds__activity" aria-label="Domain switches waiting for approval"><h3>Waiting for domain approval</h3><ul>{settings.awaiting_approval.map(job => <li key={job.key}>
      <div><strong>{job.site_name}</strong><span>{job.version_id} · Built and verified. Waiting for your DNS approval; other sites can publish meanwhile.</span></div>
    </li>)}</ul></section>}
    {error && <p role="alert">{error}</p>}
    {notice && !needsToken && <p role="status" className="publishing-builds__notice">{notice}</p>}
    {!notice && !error && engine?.issue && !needsToken && !readyToSetUp && !verifying && <p>{engine.issue.message}</p>}
    {needsToken && <details><summary>Why is this step needed?</summary>
      <p>Cloudflare does not let an app create a build token through the sign-in you approved. Once you have created it in Cloudflare, Typeroll finds it through the same connection. You do this once per organization.</p>
    </details>}
  </PublishingCard>;
}
