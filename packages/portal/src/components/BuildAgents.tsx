import { useContext, useEffect, useRef, useState, type FormEvent } from 'react';
import PublishingCard, { PublishingTabContext, type PublishingState } from './PublishingCard';
import { BUILD_SETTINGS_EVENT, type BuildSettingsEventDetail } from './PublishingBuilds';
import type { BuildAgentSummary } from '../lib/builds/agents';
import type { LocalBuildSettings } from '../lib/builds/local-builds';
import './BuildAgents.css';
import { dangerConfirmation, confirmInPage } from '../lib/confirm-dialog';
import { useOrgWords, type OrgKey, type OrgTranslator } from './org-i18n';

/** The parts of GET/POST /api/orgs/publishing/builds this card uses. */
interface SettingsResponse { selection: { revision: string }; local_builds?: LocalBuildSettings }
interface Saved { revision: string; local_builds: LocalBuildSettings }
interface Draft { enabled: boolean; all: boolean; sites: string[]; seconds: string }
interface SiteChoice { id: string; name: string }

const DEFAULT_LOCAL_BUILDS: LocalBuildSettings = { enabled: false, sites: 'all', fallback_ms: 60_000 };
const FALLBACK_SECONDS = { min: 15, max: 600 } as const;
const POLL_MS = 15_000;
const STATUS_LABEL: Record<BuildAgentSummary['status'], OrgKey> = { online: 'org.agents.status_online', busy: 'org.agents.status_busy', offline: 'org.agents.status_offline', deactivated: 'org.agents.status_deactivated', revoked: 'org.common.revoked' };
const PLATFORM_LABEL: Record<string, string> = { macos: 'macOS', windows: 'Windows', linux: 'Linux' };
const KIND_LABEL: Record<string, OrgKey> = { publication: 'org.agents.kind_publication', static_verification: 'org.agents.kind_static_verification', media_preparation: 'org.agents.kind_media_preparation' };
const REVOKED_REASON: Record<string, OrgKey> = {
  revoked: 'org.agents.revoked_by_admin',
  grant_revoked: 'org.agents.revoked_grant',
  role_removed: 'org.agents.revoked_role',
};

const toDraft = (settings: LocalBuildSettings): Draft => ({
  enabled: settings.enabled, all: settings.sites === 'all', sites: settings.sites === 'all' ? [] : [...settings.sites],
  seconds: String(Math.round(settings.fallback_ms / 1000)),
});
const sameDraft = (a: Draft, b: Draft) => a.enabled === b.enabled && a.all === b.all && a.seconds.trim() === b.seconds.trim()
  && (a.all || [...a.sites].sort().join('\n') === [...b.sites].sort().join('\n'));
const sameSettings = (a: LocalBuildSettings, b: LocalBuildSettings) => a.fallback_ms === b.fallback_ms && sameDraft(toDraft(a), toDraft(b));

function lastSeen(iso: string | null, now: number, t: OrgTranslator, locale?: string): string {
  if (!iso) return t('org.agents.never');
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) return t('org.agents.unknown');
  const diff = Math.max(0, now - time), minute = 60_000, hour = 60 * minute, day = 24 * hour;
  if (diff < minute) return t('org.agents.just_now');
  if (diff < hour) return t('org.agents.minutes_ago', { count: Math.floor(diff / minute) });
  if (diff < day) return t('org.agents.hours_ago', { count: Math.floor(diff / hour) });
  if (diff < 30 * day) return t('org.agents.days_ago', { count: Math.floor(diff / day) });
  return new Date(time).toLocaleDateString(locale);
}

async function readJson(response: Response): Promise<Record<string, any>> {
  return response.json().catch(() => ({}));
}

/**
 * Local build agents of the Organization (Publishing → Builds): the computers
 * that build its publications, and which Sites they build before the cloud
 * build engine takes over.
 */
export default function BuildAgents() {
  const { t, language } = useOrgWords();
  // English keeps the browser's own date form, as before.
  const seen = (iso: string | null, at: number) => lastSeen(iso, at, t, language === 'en' ? undefined : language);
  const tabs = useContext(PublishingTabContext);
  const activeTab = useRef(tabs?.active);
  activeTab.current = tabs?.active;
  const [agents, setAgents] = useState<BuildAgentSummary[] | null>(null);
  const [saved, setSaved] = useState<Saved | null>(null);
  const [draft, setDraft] = useState<Draft>(toDraft(DEFAULT_LOCAL_BUILDS));
  const [sites, setSites] = useState<SiteChoice[] | null>(null);
  const [sitesFailed, setSitesFailed] = useState(false);
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('');
  /** Why the agent list could not be read; the next successful poll clears it. */
  const [listError, setListError] = useState('');
  const [now, setNow] = useState(() => Date.now());
  const savedRef = useRef<Saved | null>(null), dirtyRef = useRef(false), polling = useRef(false), inFlight = useRef(false);
  const dirty = !!saved && !sameDraft(draft, toDraft(saved.local_builds));
  dirtyRef.current = dirty;

  /** Adopt saved settings; keep unsaved edits unless told to replace them. */
  function adoptSettings(value: SettingsResponse, replaceDraft: boolean) {
    const next = { revision: value.selection.revision, local_builds: value.local_builds ?? DEFAULT_LOCAL_BUILDS };
    savedRef.current = next;
    setSaved(next);
    if (replaceDraft || !dirtyRef.current) setDraft(toDraft(next.local_builds));
  }
  async function readSettings(): Promise<SettingsResponse> {
    const response = await fetch('/api/orgs/publishing/builds');
    const value = await readJson(response);
    if (!response.ok) throw Error(value.error || t('org.agents.settings_read_failed'));
    return value as SettingsResponse;
  }
  async function loadAgents(force = false) {
    if (polling.current && !force) return;
    polling.current = true;
    try {
      const response = await fetch('/api/orgs/publishing/build-agents');
      const value = await readJson(response);
      if (!response.ok) throw Error(value.error || t('org.agents.read_failed'));
      setAgents(value.agents ?? []);
      // The list carries the selection revision and saved settings, so a save after a change elsewhere is not refused as stale.
      if (typeof value.revision === 'string' && value.local_builds && savedRef.current && value.revision !== savedRef.current.revision)
        adoptSettings({ selection: { revision: value.revision }, local_builds: value.local_builds }, false);
      setNow(Date.now());
      setListError('');
    } catch (e) { setListError(e instanceof Error ? e.message : t('org.agents.read_failed')); }
    finally { polling.current = false; }
  }
  async function loadSites() {
    // The Organization's Sites, from the overview Publishing → Analytics also uses.
    try {
      const response = await fetch('/api/orgs/analytics', { cache: 'no-store' });
      const value = await readJson(response);
      if (!response.ok || !Array.isArray(value.sites)) throw Error();
      setSites((value.sites as Array<{ site_id: string; name?: string }>).map(site => ({ id: site.site_id, name: site.name || site.site_id })));
      setSitesFailed(false);
    } catch { setSitesFailed(true); }
  }

  useEffect(() => {
    void loadAgents();
    void readSettings().then(value => adoptSettings(value, true), e => setError(e instanceof Error ? e.message : t('org.agents.settings_read_failed')));
    void loadSites();
  }, []);
  // Agents come online and go offline on their own; keep the list current while it can be seen.
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState !== 'visible' || (activeTab.current && activeTab.current !== 'builds')) return;
      // A failed read keeps the last list; the next poll retries.
      void loadAgents();
    }, POLL_MS);
    return () => window.clearInterval(timer);
  }, []);
  // Another card on this page (the Builds card) changed the build selection and its revision.
  useEffect(() => {
    const changed = (event: Event) => {
      const detail = (event as CustomEvent<BuildSettingsEventDetail>).detail;
      if (detail?.source !== 'agents' && detail?.settings?.selection) adoptSettings(detail.settings as SettingsResponse, false);
    };
    window.addEventListener(BUILD_SETTINGS_EVENT, changed);
    return () => window.removeEventListener(BUILD_SETTINGS_EVENT, changed);
  }, []);

  async function save(event: FormEvent) {
    event.preventDefault();
    const current = savedRef.current;
    if (!current || inFlight.current) return;
    const seconds = Number(draft.seconds.trim());
    if (!/^\d+$/.test(draft.seconds.trim()) || seconds < FALLBACK_SECONDS.min || seconds > FALLBACK_SECONDS.max) {
      setNotice(''); setError(t('org.agents.seconds_invalid', { min: FALLBACK_SECONDS.min, max: FALLBACK_SECONDS.max })); return;
    }
    if (draft.enabled && !draft.all && !draft.sites.length) { setNotice(''); setError(t('org.agents.choose_site')); return; }
    inFlight.current = true; setBusy(true); setError(''); setNotice('');
    // Keep a saved value that is not a whole number of seconds unless it was changed here.
    const fallback_ms = draft.seconds.trim() === toDraft(current.local_builds).seconds ? current.local_builds.fallback_ms : seconds * 1000;
    try {
      const response = await fetch('/api/orgs/publishing/builds', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'local_builds', revision: current.revision, enabled: draft.enabled, sites: draft.all ? 'all' : draft.sites, fallback_ms }) });
      const value = await readJson(response);
      if (response.status === 409 && value.code === 'build_settings_changed') {
        // Read the current settings instead of repeating a stale request.
        const latest = await readSettings();
        const unchanged = sameSettings(current.local_builds, latest.local_builds ?? DEFAULT_LOCAL_BUILDS);
        adoptSettings(latest, !unchanged);
        announce(latest);
        setNotice(unchanged
          ? t('org.agents.other_changed')
          : t('org.agents.local_changed'));
        return;
      }
      if (!response.ok) throw Error(value.error || t('org.agents.save_failed'));
      adoptSettings(value as SettingsResponse, true);
      announce(value as SettingsResponse);
      const next = (value as SettingsResponse).local_builds ?? DEFAULT_LOCAL_BUILDS;
      setNotice(next.enabled
        ? t(next.sites === 'all' ? 'org.agents.saved_all' : 'org.agents.saved_chosen', { seconds: Math.round(next.fallback_ms / 1000) })
        : t('org.agents.saved_off'));
    } catch (e) { setError(e instanceof Error ? e.message : t('org.agents.save_failed')); }
    finally { inFlight.current = false; setBusy(false); }
  }
  function announce(settings: SettingsResponse) {
    window.dispatchEvent(new CustomEvent<BuildSettingsEventDetail>(BUILD_SETTINGS_EVENT, { detail: { source: 'agents', settings } }));
  }
  async function setActive(agent: BuildAgentSummary, active: boolean) {
    if (inFlight.current) return;
    if (!active && !await confirmInPage(dangerConfirmation(t('org.agents.deactivate_title', { name: agent.name }), t('org.agents.deactivate_text'), t('org.agents.deactivate_confirm')))) return;
    inFlight.current = true; setBusy(true); setError(''); setNotice('');
    try {
      const response = await fetch(`/api/orgs/publishing/build-agents/${encodeURIComponent(agent.id)}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ active }) });
      const value = await readJson(response);
      if (!response.ok) throw Error(value.error || t('org.agents.change_failed'));
      setNotice(t(active ? 'org.agents.activated' : 'org.agents.deactivated', { name: agent.name }));
      await loadAgents(true);
    } catch (e) { setError(e instanceof Error ? e.message : t('org.agents.change_failed')); }
    finally { inFlight.current = false; setBusy(false); }
  }
  async function revoke(agent: BuildAgentSummary) {
    if (inFlight.current) return;
    if (!await confirmInPage(dangerConfirmation(t('org.agents.revoke_title', { name: agent.name }), t('org.agents.revoke_text'), t('org.agents.revoke_confirm')))) return;
    inFlight.current = true; setBusy(true); setError(''); setNotice('');
    try {
      const response = await fetch(`/api/orgs/publishing/build-agents/${encodeURIComponent(agent.id)}`, { method: 'DELETE' });
      const value = await readJson(response);
      if (!response.ok) throw Error(value.error || t('org.agents.revoke_failed'));
      setNotice(t('org.agents.revoked', { name: agent.name }));
      await loadAgents(true);
    } catch (e) { setError(e instanceof Error ? e.message : t('org.agents.revoke_failed')); }
    finally { inFlight.current = false; setBusy(false); }
  }

  const live = agents?.filter(agent => agent.status !== 'revoked') ?? [];
  const revoked = agents?.filter(agent => agent.status === 'revoked') ?? [];
  const online = live.filter(agent => agent.online && agent.status !== 'deactivated').length;
  const settings = saved?.local_builds;
  const state: PublishingState = error || listError ? 'error' : !agents || !saved ? 'waiting' : settings?.enabled && online ? 'ready' : 'neutral';
  const status = !agents && !listError ? t('org.common.loading') : !agents ? t('org.agents.load_failed')
    : `${live.length ? t('org.agents.online_count', { online, count: live.length }) : t('org.agents.none')}${settings ? ` · ${settings.enabled ? t('org.agents.local_on') : t('org.agents.local_off')}` : ''}`;
  const siteName = (id: string) => sites?.find(site => site.id === id)?.name
    ?? agents?.find(agent => agent.scope.site_id === id)?.scope.site_name ?? id;
  // Saved Sites the list no longer has (for example archived ones) stay visible so they can be removed.
  const choices: SiteChoice[] = [...(sites ?? []), ...draft.sites.filter(id => !sites?.some(site => site.id === id)).map(id => ({ id, name: siteName(id) }))];

  const agentItem = (agent: BuildAgentSummary) => {
    const active = agent.status === 'online' || agent.status === 'busy';
    return <li key={agent.id} data-agent={agent.id} data-status={agent.status} className="build-agents__agent">
      <div className="build-agents__main">
        <div className="build-agents__title">
          <strong>{agent.name}</strong>
          <span className="build-agents__badge" data-status={agent.status}>{STATUS_LABEL[agent.status] ? t(STATUS_LABEL[agent.status]) : agent.status}</span>
        </div>
        <dl className="build-agents__facts">
          <div><dt>{t('org.agents.computer')}</dt><dd>{PLATFORM_LABEL[agent.platform] ?? agent.platform} · {agent.arch}{agent.app_version ? ` · ${t('org.agents.app_version', { version: agent.app_version })}` : ''}</dd></div>
          <div><dt>{t('org.agents.builds_for')}</dt><dd>{agent.scope.type === 'site' ? t('org.agents.scope_site', { site: agent.scope.site_name ?? agent.scope.site_id ?? '' }) : t('org.usage.organization')}</dd></div>
          <div><dt>{t('org.agents.parallel')}</dt><dd>{active ? t('org.agents.slots_free', { free: agent.slots_free, total: agent.slots_total }) : `${agent.concurrency}`}</dd></div>
          <div><dt>{t('org.agents.last_seen')}</dt><dd>{seen(agent.last_heartbeat_at, now)}</dd></div>
          {agent.created_by_email && <div><dt>{t('org.agents.approved_by')}</dt><dd>{agent.created_by_email}</dd></div>}
          {agent.status === 'revoked' && <div><dt>{t('org.common.revoked')}</dt><dd>{t(REVOKED_REASON[agent.revoked_reason ?? 'revoked'] ?? 'org.common.revoked')}{agent.revoked_at ? ` · ${seen(agent.revoked_at, now)}` : ''}</dd></div>}
        </dl>
        {agent.status === 'deactivated' && <p className="muted">{t('org.agents.status_deactivated')}{agent.deactivated_at ? ` · ${seen(agent.deactivated_at, now)}` : ''}. {t('org.agents.deactivated_note')}</p>}
        {active && agent.reported_state === 'paused' && <p className="muted">{t('org.agents.paused')}</p>}
        {active && agent.update_required && <p className="muted" role="note">{t('org.agents.too_old', { version: agent.app_version ?? '' })}</p>}
        {active && agent.container && !agent.container.ok && <p className="muted">{t('org.agents.container_failed', { engine: agent.container.engine })}</p>}
        {!!agent.current_work.length && <ul className="build-agents__work" aria-label={t('org.agents.current_work', { name: agent.name })}>
          {agent.current_work.map(work => <li key={work.task}>
            {t('org.builds.job_running')} <strong>{work.site_name}</strong> · {KIND_LABEL[work.kind] ? t(KIND_LABEL[work.kind]!) : work.kind} · {work.stage}
            {typeof work.progress === 'number' && <> · {Math.round(work.progress * 100)}%</>}
          </li>)}
        </ul>}
      </div>
      {agent.status !== 'revoked' && <div className="build-agents__actions">
        {agent.status === 'deactivated'
          ? <button type="button" className="btn btn--secondary" disabled={busy} aria-label={t('org.agents.activate_name', { name: agent.name })} onClick={() => void setActive(agent, true)}>{t('org.agents.activate')}</button>
          : <button type="button" className="btn btn--secondary" disabled={busy} aria-label={t('org.agents.deactivate_name', { name: agent.name })} onClick={() => void setActive(agent, false)}>{t('org.agents.deactivate')}</button>}
        <button type="button" className="btn btn--secondary" disabled={busy} aria-label={t('org.agents.revoke_name', { name: agent.name })} onClick={() => void revoke(agent)}>{t('org.common.revoke')}</button>
      </div>}
    </li>;
  };

  return <PublishingCard id="build-agents" title={t('org.agents.title')} state={state} status={status}>
    <p>{t('org.agents.intro')}</p>
    <p>{t('org.agents.add_computer')}</p>
    {agents && !live.length && <p className="muted">{t('org.agents.no_computers')}</p>}
    {settings && !settings.enabled && live.length > 0 && <p className="muted">{t('org.agents.local_off_note')}</p>}
    {live.length > 0 && <ul className="build-agents__list" aria-label={t('org.agents.title')}>{live.map(agentItem)}</ul>}
    {revoked.length > 0 && <details className="build-agents__revoked">
      <summary>{t('org.agents.revoked_count', { count: revoked.length })}</summary>
      <ul className="build-agents__list" aria-label={t('org.agents.revoked_agents')}>{revoked.map(agentItem)}</ul>
    </details>}
    {saved && <form className="build-agents__settings stack" noValidate onSubmit={event => void save(event)}>
      <h3>{t('org.agents.local_builds')}</h3>
      <label className="build-agents__check"><input type="checkbox" checked={draft.enabled} disabled={busy}
        onChange={event => { const enabled = event.currentTarget.checked; setDraft(current => ({ ...current, enabled })); }} /> {t('org.agents.build_on_computers')}</label>
      <fieldset disabled={busy || !draft.enabled} className="build-agents__fieldset">
        <legend>{t('org.usage.sites')}</legend>
        <label className="build-agents__check"><input type="radio" name="local-builds-sites" checked={draft.all}
          onChange={() => setDraft(current => ({ ...current, all: true }))} /> {t('org.agents.all_sites')}</label>
        <label className="build-agents__check"><input type="radio" name="local-builds-sites" checked={!draft.all}
          onChange={() => setDraft(current => ({ ...current, all: false }))} /> {t('org.agents.only_these_sites')}</label>
        {!draft.all && <ul className="build-agents__sites" aria-label={t('org.agents.sites_built_label')}>
          {choices.map(site => <li key={site.id}><label className="build-agents__check"><input type="checkbox" checked={draft.sites.includes(site.id)}
            onChange={event => { const checked = event.currentTarget.checked; setDraft(current => ({ ...current, sites: checked ? [...current.sites.filter(id => id !== site.id), site.id] : current.sites.filter(id => id !== site.id) })); }} /> {site.name}</label></li>)}
          {sites && !choices.length && <li className="muted">{t('org.analytics.no_sites')}</li>}
        </ul>}
        {!draft.all && sitesFailed && <p className="muted">{t('org.agents.sites_failed')}</p>}
      </fieldset>
      <div className="field">
        <label htmlFor="local-builds-fallback">{t('org.agents.wait_seconds')}</label>
        <input id="local-builds-fallback" type="number" inputMode="numeric" min={FALLBACK_SECONDS.min} max={FALLBACK_SECONDS.max} step={1} value={draft.seconds}
          disabled={busy || !draft.enabled} aria-describedby="local-builds-fallback-help"
          onChange={event => { const seconds = event.currentTarget.value; setDraft(current => ({ ...current, seconds })); }} />
        <p id="local-builds-fallback-help" className="muted">{t('org.agents.wait_help', { min: FALLBACK_SECONDS.min, max: FALLBACK_SECONDS.max })}</p>
      </div>
      <div><button type="submit" className="btn" disabled={busy || !dirty}>{busy ? t('org.common.saving') : t('org.agents.save')}</button></div>
    </form>}
    {(error || listError) && <p role="alert">{error || listError}</p>}
    {notice && <p role="status" className="build-agents__notice">{notice}</p>}
  </PublishingCard>;
}
