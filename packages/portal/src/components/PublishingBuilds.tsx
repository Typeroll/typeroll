import { useEffect, useRef, useState } from 'react';
import { Copy, ExternalLink } from 'lucide-react';
import PublishingCard from './PublishingCard';
import { queueSentence } from './useDeployProgress';
import { customerQueueNotice } from '../lib/publishing/customer-messages';
import { coreT } from './publishing-text';
import type { BuildEngine } from '../lib/builds/cloudflare';
import type { BuildProvider } from '../lib/builds/state';
import type { readBuildSettings } from '../lib/builds/selection';
type BuildSettings = Awaited<ReturnType<typeof readBuildSettings>>;
import './PublishingBuilds.css';
import { marked, useOrgWords, type OrgKey } from './org-i18n';

/** The two commands of the build project, with the words around copying each. */
const COMMANDS: Array<{ label: OrgKey; copy: OrgKey; copied: OrgKey; failed: OrgKey; command: string }> = [
  { label: 'org.builds.build_command', copy: 'org.builds.copy_build_command', copied: 'org.builds.build_command_copied', failed: 'org.builds.build_command_copy_failed', command: 'npm run build' },
  { label: 'org.builds.deploy_command', copy: 'org.builds.copy_deploy_command', copied: 'org.builds.deploy_command_copied', failed: 'org.builds.deploy_command_copy_failed', command: 'npm run qualify:artifact' },
];

/**
 * Announces build settings a card on the Publishing page read or saved, so the
 * other cards keep the current selection revision without reloading.
 */
export const BUILD_SETTINGS_EVENT = 'typeroll:build-settings';
export interface BuildSettingsEventDetail { source: 'builds' | 'agents'; settings: { selection: { revision: string } } }

export default function PublishingBuilds({ refreshAfterCloudflareReturn = false }: { refreshAfterCloudflareReturn?: boolean }) {
  // The server captures the callback result before another island clears the URL.
  const { t, labels } = useOrgWords();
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
    if (!latest.ok) throw Error(settings.error || t('org.builds.refresh_failed'));
    adopt(settings, provider);
    setError('');
    const current = settings.engines?.[provider] ?? settings;
    setNotice(current.issue?.message || (current.state === 'ready' ? t('org.builds.engine_ready_notice') : t('org.builds.status_updated')));
    return true;
  }
  async function load() {
    try {
      const response = await fetch('/api/orgs/publishing/builds');
      const value = await response.json();
      if (!response.ok) throw Error(value.error || t('org.builds.read_failed'));
      adopt(value); setError('');
      // Refresh older setup records and permissions after the OAuth return.
      if ((value.state === 'build_token_required' && value.worker_found === undefined) || pendingConnectionCheck.current) {
        pendingConnectionCheck.current = false;
        await check(value);
      }
    } catch (e) { setError(e instanceof Error ? e.message : t('org.builds.read_failed')); }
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
      if (!response.ok) throw Error(value.error || t('org.builds.check_failed'));
      adopt(value, current.provider); setNotice(value.engines?.[current.provider]?.issue?.message || value.issue?.message || t('org.builds.setup_checked'));
    } catch (e) { setError(e instanceof Error ? e.message : t('org.builds.check_failed')); }
    finally { inFlight.current = false; setBusy(false); }
  }
  async function approve() {
    if (inFlight.current) return;
    inFlight.current = true; setBusy(true); setError('');
    try {
      const response = await fetch('/api/orgs/publishing/cloudflare', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'start', build_access: true }) });
      const value = await response.json();
      if (!response.ok) throw Error(value.error || t('org.builds.approval_failed'));
      const url = new URL(value.authorization_url);
      if (url.origin !== 'https://dash.cloudflare.com' || url.pathname !== '/oauth2/auth') throw Error(t('org.builds.unexpected_address'));
      window.location.assign(url.href);
    } catch (e) { setError(e instanceof Error ? e.message : t('org.builds.approval_failed_short')); inFlight.current = false; setBusy(false); }
  }
  async function setup() {
    if (!engine || inFlight.current) return;
    inFlight.current = true; setBusy(true); setError(''); setNotice(t('org.builds.preparing_engine'));
    try {
      const response = await fetch('/api/orgs/publishing/builds', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'setup', revision: engine.revision, ...(engine.provider === 'github' ? { provider: 'github' } : {}) }) });
      const value = await response.json();
      if (await refreshChangedSettings(response, value, engine.provider)) return;
      if (!response.ok) throw Error(value.error || t('org.builds.setup_failed'));
      adopt(value, engine.provider); setNotice(value.engines?.[engine.provider]?.issue?.message || value.issue?.message || t('org.builds.engine_checked'));
    } catch (e) {
      setNotice('');
      setError(e instanceof Error ? e.message : t('org.builds.setup_failed'));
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
      if (!response.ok) throw Error(value.error || t('org.builds.update_failed'));
      adopt(value, engine.provider);
      setNotice(action === 'cancel' ? t('org.builds.cancelled') : t('org.builds.provider_saved', { provider: engine.provider === 'github' ? 'GitHub Actions' : 'Cloudflare' }));
    } catch (e) { setError(e instanceof Error ? e.message : t('org.builds.update_failed')); }
    finally { inFlight.current = false; setBusy(false); }
  }
  async function autoUpdate(enabled: boolean) {
    if (!settings || !engine || inFlight.current) return;
    inFlight.current = true; setBusy(true); setError(''); setNotice('');
    try {
      const response = await fetch('/api/orgs/publishing/builds', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'auto_update', enabled, revision: settings.selection.revision }) });
      const value = await response.json();
      if (!response.ok) throw Error(value.error || t('org.builds.update_failed'));
      adopt(value, engine.provider);
      setNotice(enabled ? t('org.builds.auto_update_on') : t('org.builds.auto_update_off'));
    } catch (e) { setError(e instanceof Error ? e.message : t('org.builds.update_failed')); }
    finally { inFlight.current = false; setBusy(false); }
  }
  async function copy(item: typeof COMMANDS[number]) {
    try { await navigator.clipboard.writeText(item.command); setNotice(t(item.copied)); }
    catch { setError(t(item.failed)); }
  }
  const state = engine?.state;
  const runnerOwner = engine?.runner_owner ?? null;
  const github = engine?.provider === 'github';
  const active = !settings || settings.selection.provider === engine?.provider;
  const needsToken = !github && state === 'build_token_required';
  const chooseToken = needsToken && engine?.issue?.code === 'build_token_selection_required';
  const verifying = engine?.issue?.code === 'build_verification_running';
  const readyToSetUp = state === 'qualification_required' && !verifying;
  const setupStep = state === 'ready' || engine?.issue?.code === 'build_engine_update_required' ? 'update' : needsToken && !engine?.worker_found ? 'prepare' : 'finish';
  const setupLabel = t(`org.builds.setup_${setupStep}` as OrgKey);
  const projectUrl = engine?.worker_found && /^[a-f0-9]{32}$/.test(engine.account_id ?? '') && /^[a-z0-9-]+$/.test(engine.worker_name)
    ? `https://dash.cloudflare.com/${engine.account_id}/workers/services/view/${engine.worker_name}/production/settings` : null;
  const status = busy ? t('org.builds.status_updating') : error ? t('org.builds.status_attention') : state === 'ready' ? t('org.builds.status_ready') : state === 'approval_required' ? t('org.builds.status_permissions') : state === 'qualification_required' ? verifying ? t('org.builds.status_testing') : t('org.builds.status_finish') : needsToken ? chooseToken ? t('org.builds.status_choose_token') : t('org.builds.status_create_token') : t('org.builds.status_setup');
  return <PublishingCard id="publishing-builds" title={t('org.publishing.tab_builds')}
    state={error || ['approval_required', 'error'].includes(state ?? '') ? 'error' : state === 'ready' ? 'ready' : 'waiting'} status={status}>
    <p>{t('org.builds.intro')}</p>
    {settings && <>
      <p>{marked(t('org.builds.new_use', { provider: settings.selection.provider === 'github' ? 'GitHub Actions' : 'Cloudflare' }))}</p>
      <div className="field"><label htmlFor="build-provider">{t('org.builds.provider')}</label><select id="build-provider" disabled={busy} value={engine?.provider ?? settings.selection.provider} onChange={event => {
        const provider = event.target.value as BuildProvider; viewing.current = provider; setEngine(settings.engines[provider]); setError(''); setNotice('');
      }}><option value="cloudflare">Cloudflare</option><option value="github">GitHub Actions</option></select></div>
    </>}
    {github && <p>{t('org.builds.github_minutes')}</p>}
    {engine?.account_name && <p>{marked(t('org.builds.account', { account: engine.account_name }))}</p>}
    {readyToSetUp && <div className="publishing-builds__setup"><h3>{t(`org.builds.next_${setupStep}` as OrgKey)}</h3><p>{marked(t('org.builds.click_setup', { button: setupLabel }))}</p><p>{t('org.builds.setup_no_publish')}</p></div>}
    {verifying && <p>{t('org.builds.testing')}</p>}
    {state === 'ready' && <p>{active ? t('org.builds.active') : t('org.builds.ready_select')}</p>}
    {engine?.update_available && (state === 'ready' || engine.update_reason === 'capability_missing') && <p role="status" data-reason={engine.update_reason ?? undefined}>
      <strong>{t('org.builds.update_available')}</strong>{' '}
      {engine.update_reason === 'capability_missing'
        ? t('org.builds.update_capability')
        : t('org.builds.update_older')}{' '}
      {settings?.selection.auto_update
        ? t('org.builds.update_auto')
        : marked(t('org.builds.update_manual', { button: t('org.builds.setup_update') }))}
    </p>}
    {settings && engine && (state === 'ready' || engine.update_available) && <div className="publishing-builds__option">
      <label className="publishing-builds__check"><input type="checkbox" checked={settings.selection.auto_update} disabled={busy} onChange={event => void autoUpdate(event.target.checked)} /> {t('org.builds.keep_updated')}</label>
      <p className="muted">{t('org.builds.keep_updated_help')}</p>
    </div>}
    {github && state !== 'ready' && <p>{t('org.builds.github_setup')}</p>}
    {needsToken && <div className="publishing-builds__setup">
      <h3>{t('org.builds.one_step')}</h3>
      {settings?.github_connected ? <p>{marked(t('org.builds.skip_with_github'))}</p> : null}
      {projectUrl ? <>
        <p>{chooseToken ? t('org.builds.token_choose_intro') : t('org.builds.token_create_intro')}</p>
        <a className="btn" href={projectUrl} target="_blank" rel="noopener noreferrer" onClick={() => { awaitingReturn.current = true; }}>{engine?.account_name ? t('org.builds.open_account', { account: engine.account_name }) : t('org.builds.open_cloudflare')} <ExternalLink size={16} aria-hidden="true" /></a>
        <ol>
          <li>{marked(t('org.builds.token_step1', { owner: runnerOwner ?? t('org.builds.connected_github_account'), repository: engine?.runner_repo ?? '' }), { em: text => <em>{text}</em>, code: text => <code>{text}</code> })}</li>
          <li>{t('org.builds.enter_commands')}
            <div className="publishing-builds__commands">
              {COMMANDS.map(item => <div key={item.command}>
                <strong>{t(item.label)}</strong><div><code>{item.command}</code><button type="button" className="btn btn--secondary" aria-label={t(item.copy)} onClick={() => void copy(item)}><Copy size={16} aria-hidden="true" /> {t('org.common.copy')}</button></div>
              </div>)}
            </div>
          </li>
          <li>{marked(chooseToken ? t('org.builds.token_step3_choose') : t('org.builds.token_step3_create'))}</li>
        </ol>
        <p className="muted">{t('org.builds.token_noticed')}</p>
      </> : <p>{busy ? t('org.builds.preparing_project_in', { account: engine?.account_name ?? 'Cloudflare' }) : t('org.builds.preparing_project')}</p>}
    </div>}
    {engine && state !== 'approval_required' && !verifying && !needsToken && <button className="btn" disabled={busy} onClick={() => void setup()}>{setupLabel}</button>}
    {!needsToken && <button className="btn btn--secondary" disabled={busy || !engine} onClick={() => void check()}>{busy ? t('org.common.checking') : t('org.builds.refresh_status')}</button>}
    {github && state === 'approval_required' && <a className="btn" href="#github">{t('org.builds.review_github')}</a>}
    {!github && state === 'approval_required' && engine?.issue?.next_action !== 'rotate_api_token' && <button className="btn" disabled={busy} onClick={() => void approve()}>{t('org.builds.approve_permissions')}</button>}
    {/* An API token connection cannot be approved in Cloudflare: its token is replaced on the Cloudflare account card. */}
    {!github && engine?.issue?.next_action === 'rotate_api_token' && <a className="btn" href="#cloudflare">{t('org.cloudflare.rotate_keys')}</a>}
    {settings && !active && state === 'ready' && <button className="btn" disabled={busy} onClick={() => void manage('select')}>{t('org.builds.use_for_new', { provider: github ? 'GitHub Actions' : 'Cloudflare' })}</button>}
    {!!settings?.active_jobs.length && <section className="publishing-builds__activity" aria-label={t('org.builds.active_builds')}><h3>{t('org.builds.active_builds')}</h3><ul>{settings.active_jobs.map(job => <li key={job.key}>
      <div><strong>{job.site_name}</strong><span>{job.version_id} · {job.runner?.type === 'agent' ? t('org.builds.job_agent', { name: job.runner.name ?? job.runner.agent_id ?? t('org.builds.unnamed') }) : job.provider === 'github' ? 'GitHub Actions' : 'Cloudflare'} · {job.status === 'publishing' ? t('org.builds.job_publishing') : job.status === 'running' ? t('org.builds.job_running') : t('org.builds.job_queued')}</span>{job.queue && <span role="status">{customerQueueNotice({ status: job.status === 'queued' ? 'queued' : 'running', build_progress: { queue: job.queue } }, coreT(labels)) ?? `${queueSentence(job.queue.message)} ${t('org.builds.starts_automatically')}`}</span>}{job.static_verification && <span role="status">{t('org.builds.verifying_static', { completed: job.static_verification.completed, total: job.static_verification.total })}</span>}{job.media_preparation && job.media_preparation.completed < job.media_preparation.total && <span role="status">{t('org.builds.preparing_media', { completed: job.media_preparation.completed, total: job.media_preparation.total })}</span>}</div>
      {job.provider === 'github' && job.status !== 'publishing' && <button className="btn btn--secondary" disabled={busy} onClick={() => void manage('cancel', job.key)} aria-label={t('org.builds.cancel_for', { site: job.site_name })}>{t('org.builds.cancel')}</button>}
    </li>)}</ul></section>}
    {!!settings?.awaiting_approval?.length && <section className="publishing-builds__activity" aria-label={t('org.builds.waiting_label')}><h3>{t('org.builds.waiting_title')}</h3><ul>{settings.awaiting_approval.map(job => <li key={job.key}>
      <div><strong>{job.site_name}</strong><span>{job.version_id} · {t('org.builds.waiting_text')}</span></div>
    </li>)}</ul></section>}
    {error && <p role="alert">{error}</p>}
    {notice && !needsToken && <p role="status" className="publishing-builds__notice">{notice}</p>}
    {!notice && !error && engine?.issue && !needsToken && !readyToSetUp && !verifying && <p>{engine.issue.message}</p>}
    {needsToken && <details><summary>{t('org.builds.why_title')}</summary>
      <p>{t('org.builds.why_text')}</p>
    </details>}
  </PublishingCard>;
}
