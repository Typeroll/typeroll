import { useContext, useEffect, useRef, useState, type FormEvent } from 'react';
import PublishingCard, { PublishingTabContext, type PublishingState } from './PublishingCard';
import { BUILD_SETTINGS_EVENT, type BuildSettingsEventDetail } from './PublishingBuilds';
import type { BuildAgentSummary } from '../lib/builds/agents';
import type { LocalBuildSettings } from '../lib/builds/local-builds';
import './BuildAgents.css';
import { dangerConfirmation, confirmInPage } from '../lib/confirm-dialog';

/** The parts of GET/POST /api/orgs/publishing/builds this card uses. */
interface SettingsResponse { selection: { revision: string }; local_builds?: LocalBuildSettings }
interface Saved { revision: string; local_builds: LocalBuildSettings }
interface Draft { enabled: boolean; all: boolean; sites: string[]; seconds: string }
interface SiteChoice { id: string; name: string }

const DEFAULT_LOCAL_BUILDS: LocalBuildSettings = { enabled: false, sites: 'all', fallback_ms: 60_000 };
const FALLBACK_SECONDS = { min: 15, max: 600 } as const;
const POLL_MS = 15_000;
const STATUS_LABEL: Record<BuildAgentSummary['status'], string> = { online: 'Online', busy: 'Busy', offline: 'Offline', deactivated: 'Deactivated', revoked: 'Revoked' };
const PLATFORM_LABEL: Record<string, string> = { macos: 'macOS', windows: 'Windows', linux: 'Linux' };
const KIND_LABEL: Record<string, string> = { publication: 'Publication', static_verification: 'Static file check', media_preparation: 'Media preparation' };
const REVOKED_REASON: Record<string, string> = {
  revoked: 'Revoked by an Organization administrator',
  grant_revoked: 'Its sign-in was revoked',
  role_removed: 'The person who approved it no longer has the required role',
};

const toDraft = (settings: LocalBuildSettings): Draft => ({
  enabled: settings.enabled, all: settings.sites === 'all', sites: settings.sites === 'all' ? [] : [...settings.sites],
  seconds: String(Math.round(settings.fallback_ms / 1000)),
});
const sameDraft = (a: Draft, b: Draft) => a.enabled === b.enabled && a.all === b.all && a.seconds.trim() === b.seconds.trim()
  && (a.all || [...a.sites].sort().join('\n') === [...b.sites].sort().join('\n'));
const sameSettings = (a: LocalBuildSettings, b: LocalBuildSettings) => a.fallback_ms === b.fallback_ms && sameDraft(toDraft(a), toDraft(b));

function lastSeen(iso: string | null, now: number): string {
  if (!iso) return 'Never';
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) return 'Unknown';
  const diff = Math.max(0, now - time), minute = 60_000, hour = 60 * minute, day = 24 * hour;
  if (diff < minute) return 'Just now';
  if (diff < hour) return `${Math.floor(diff / minute)} min ago`;
  if (diff < day) return `${Math.floor(diff / hour)} h ago`;
  if (diff < 30 * day) return `${Math.floor(diff / day)} d ago`;
  return new Date(time).toLocaleDateString();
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
    if (!response.ok) throw Error(value.error || 'Could not read local build settings.');
    return value as SettingsResponse;
  }
  async function loadAgents(force = false) {
    if (polling.current && !force) return;
    polling.current = true;
    try {
      const response = await fetch('/api/orgs/publishing/build-agents');
      const value = await readJson(response);
      if (!response.ok) throw Error(value.error || 'Could not read build agents.');
      setAgents(value.agents ?? []);
      // The list carries the selection revision and saved settings, so a save after a change elsewhere is not refused as stale.
      if (typeof value.revision === 'string' && value.local_builds && savedRef.current && value.revision !== savedRef.current.revision)
        adoptSettings({ selection: { revision: value.revision }, local_builds: value.local_builds }, false);
      setNow(Date.now());
      setListError('');
    } catch (e) { setListError(e instanceof Error ? e.message : 'Could not read build agents.'); }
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
    void readSettings().then(value => adoptSettings(value, true), e => setError(e instanceof Error ? e.message : 'Could not read local build settings.'));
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
      setNotice(''); setError(`Enter a whole number of seconds from ${FALLBACK_SECONDS.min} to ${FALLBACK_SECONDS.max}.`); return;
    }
    if (draft.enabled && !draft.all && !draft.sites.length) { setNotice(''); setError('Choose at least one Site, or choose All Sites.'); return; }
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
          ? 'Other build settings changed in the meantime. Your changes are kept; select Save again to apply them.'
          : 'Local build settings were changed in the meantime. The current settings are shown; review them and save again.');
        return;
      }
      if (!response.ok) throw Error(value.error || 'Could not save local build settings.');
      adoptSettings(value as SettingsResponse, true);
      announce(value as SettingsResponse);
      const next = (value as SettingsResponse).local_builds ?? DEFAULT_LOCAL_BUILDS;
      setNotice(next.enabled
        ? `Saved. Build agents build ${next.sites === 'all' ? 'all Sites' : 'the chosen Sites'}; if none starts a build within ${Math.round(next.fallback_ms / 1000)} seconds, the cloud build engine builds it.`
        : 'Saved. Local builds are off; the cloud build engine builds every publication.');
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not save local build settings.'); }
    finally { inFlight.current = false; setBusy(false); }
  }
  function announce(settings: SettingsResponse) {
    window.dispatchEvent(new CustomEvent<BuildSettingsEventDetail>(BUILD_SETTINGS_EVENT, { detail: { source: 'agents', settings } }));
  }
  async function setActive(agent: BuildAgentSummary, active: boolean) {
    if (inFlight.current) return;
    if (!active && !await confirmInPage(dangerConfirmation(`Deactivate the build agent “${agent.name}”?`, 'It stops building at once. Builds it is running start again elsewhere. You can activate it again here, without a new sign-in.', 'Deactivate build agent'))) return;
    inFlight.current = true; setBusy(true); setError(''); setNotice('');
    try {
      const response = await fetch(`/api/orgs/publishing/build-agents/${encodeURIComponent(agent.id)}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ active }) });
      const value = await readJson(response);
      if (!response.ok) throw Error(value.error || 'Could not change the build agent.');
      setNotice(`Build agent “${agent.name}” ${active ? 'activated' : 'deactivated'}.`);
      await loadAgents(true);
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not change the build agent.'); }
    finally { inFlight.current = false; setBusy(false); }
  }
  async function revoke(agent: BuildAgentSummary) {
    if (inFlight.current) return;
    if (!await confirmInPage(dangerConfirmation(`Revoke the build agent “${agent.name}”?`, 'It stops building for this Organization at once, and its sign-in is revoked. To build on this computer again, sign in from the Typeroll Build Agent app again.', 'Revoke build agent'))) return;
    inFlight.current = true; setBusy(true); setError(''); setNotice('');
    try {
      const response = await fetch(`/api/orgs/publishing/build-agents/${encodeURIComponent(agent.id)}`, { method: 'DELETE' });
      const value = await readJson(response);
      if (!response.ok) throw Error(value.error || 'Could not revoke the build agent.');
      setNotice(`Build agent “${agent.name}” revoked.`);
      await loadAgents(true);
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not revoke the build agent.'); }
    finally { inFlight.current = false; setBusy(false); }
  }

  const live = agents?.filter(agent => agent.status !== 'revoked') ?? [];
  const revoked = agents?.filter(agent => agent.status === 'revoked') ?? [];
  const online = live.filter(agent => agent.online && agent.status !== 'deactivated').length;
  const settings = saved?.local_builds;
  const state: PublishingState = error || listError ? 'error' : !agents || !saved ? 'waiting' : settings?.enabled && online ? 'ready' : 'neutral';
  const status = !agents && !listError ? 'Loading…' : !agents ? 'Could not load build agents'
    : `${live.length ? `${online} of ${live.length} build agent${live.length === 1 ? '' : 's'} online` : 'No build agents'}${settings ? ` · Local builds ${settings.enabled ? 'on' : 'off'}` : ''}`;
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
          <span className="build-agents__badge" data-status={agent.status}>{STATUS_LABEL[agent.status] ?? agent.status}</span>
        </div>
        <dl className="build-agents__facts">
          <div><dt>Computer</dt><dd>{PLATFORM_LABEL[agent.platform] ?? agent.platform} · {agent.arch}{agent.app_version ? ` · App ${agent.app_version}` : ''}</dd></div>
          <div><dt>Builds for</dt><dd>{agent.scope.type === 'site' ? `Site: ${agent.scope.site_name ?? agent.scope.site_id}` : 'Organization'}</dd></div>
          <div><dt>Parallel builds</dt><dd>{active ? `${agent.slots_free} of ${agent.slots_total} free` : `${agent.concurrency}`}</dd></div>
          <div><dt>Last seen</dt><dd>{lastSeen(agent.last_heartbeat_at, now)}</dd></div>
          {agent.created_by_email && <div><dt>Approved by</dt><dd>{agent.created_by_email}</dd></div>}
          {agent.status === 'revoked' && <div><dt>Revoked</dt><dd>{REVOKED_REASON[agent.revoked_reason ?? 'revoked'] ?? 'Revoked'}{agent.revoked_at ? ` · ${lastSeen(agent.revoked_at, now)}` : ''}</dd></div>}
        </dl>
        {agent.status === 'deactivated' && <p className="muted">Deactivated{agent.deactivated_at ? ` · ${lastSeen(agent.deactivated_at, now)}` : ''}. It builds nothing until you activate it. It is still signed in.</p>}
        {active && agent.reported_state === 'paused' && <p className="muted">Paused on this computer. It builds again when it is resumed in the app.</p>}
        {active && agent.update_required && <p className="muted" role="note">This app version ({agent.app_version}) is too old to build. It updates itself automatically; until then the cloud engine builds.</p>}
        {active && agent.container && !agent.container.ok && <p className="muted">The container engine ({agent.container.engine}) cannot run builds on this computer right now. Open the app there to see why; until then the cloud engine builds.</p>}
        {!!agent.current_work.length && <ul className="build-agents__work" aria-label={`Current work of ${agent.name}`}>
          {agent.current_work.map(work => <li key={work.task}>
            Building <strong>{work.site_name}</strong> · {KIND_LABEL[work.kind] ?? work.kind} · {work.stage}
            {typeof work.progress === 'number' && <> · {Math.round(work.progress * 100)}%</>}
          </li>)}
        </ul>}
      </div>
      {agent.status !== 'revoked' && <div className="build-agents__actions">
        {agent.status === 'deactivated'
          ? <button type="button" className="btn btn--secondary" disabled={busy} aria-label={`Activate ${agent.name}`} onClick={() => void setActive(agent, true)}>Activate</button>
          : <button type="button" className="btn btn--secondary" disabled={busy} aria-label={`Deactivate ${agent.name}`} onClick={() => void setActive(agent, false)}>Deactivate</button>}
        <button type="button" className="btn btn--secondary" disabled={busy} aria-label={`Revoke ${agent.name}`} onClick={() => void revoke(agent)}>Revoke</button>
      </div>}
    </li>;
  };

  return <PublishingCard id="build-agents" title="Build agents" state={state} status={status}>
    <p>Build agents build this Organization’s publications on members’ own computers, inside a container. The Organization’s cloud build engine stays the fallback, so publishing keeps working when no computer is available.</p>
    <p>To add a computer, install the Typeroll Build Agent app on it and sign in. An Organization owner or admin can approve it for the whole Organization; a Site administrator can approve it for one Site. It stays signed in until you deactivate or revoke it here. The guide “Build on your own computer” in the Typeroll documentation explains the setup.</p>
    {agents && !live.length && <p className="muted">No computers build for this Organization yet.</p>}
    {settings && !settings.enabled && live.length > 0 && <p className="muted">Local builds are off. These build agents wait until you turn them on below.</p>}
    {live.length > 0 && <ul className="build-agents__list" aria-label="Build agents">{live.map(agentItem)}</ul>}
    {revoked.length > 0 && <details className="build-agents__revoked">
      <summary>Revoked build agents ({revoked.length})</summary>
      <ul className="build-agents__list" aria-label="Revoked build agents">{revoked.map(agentItem)}</ul>
    </details>}
    {saved && <form className="build-agents__settings stack" noValidate onSubmit={event => void save(event)}>
      <h3>Local builds</h3>
      <label className="build-agents__check"><input type="checkbox" checked={draft.enabled} disabled={busy}
        onChange={event => { const enabled = event.currentTarget.checked; setDraft(current => ({ ...current, enabled })); }} /> Build on members’ computers</label>
      <fieldset disabled={busy || !draft.enabled} className="build-agents__fieldset">
        <legend>Sites</legend>
        <label className="build-agents__check"><input type="radio" name="local-builds-sites" checked={draft.all}
          onChange={() => setDraft(current => ({ ...current, all: true }))} /> All Sites</label>
        <label className="build-agents__check"><input type="radio" name="local-builds-sites" checked={!draft.all}
          onChange={() => setDraft(current => ({ ...current, all: false }))} /> Only these Sites</label>
        {!draft.all && <ul className="build-agents__sites" aria-label="Sites built on members’ computers">
          {choices.map(site => <li key={site.id}><label className="build-agents__check"><input type="checkbox" checked={draft.sites.includes(site.id)}
            onChange={event => { const checked = event.currentTarget.checked; setDraft(current => ({ ...current, sites: checked ? [...current.sites.filter(id => id !== site.id), site.id] : current.sites.filter(id => id !== site.id) })); }} /> {site.name}</label></li>)}
          {sites && !choices.length && <li className="muted">This Organization has no Sites yet.</li>}
        </ul>}
        {!draft.all && sitesFailed && <p className="muted">Could not load the Organization’s Sites. Reload the page to choose Sites.</p>}
      </fieldset>
      <div className="field">
        <label htmlFor="local-builds-fallback">Wait for a build agent (seconds)</label>
        <input id="local-builds-fallback" type="number" inputMode="numeric" min={FALLBACK_SECONDS.min} max={FALLBACK_SECONDS.max} step={1} value={draft.seconds}
          disabled={busy || !draft.enabled} aria-describedby="local-builds-fallback-help"
          onChange={event => { const seconds = event.currentTarget.value; setDraft(current => ({ ...current, seconds })); }} />
        <p id="local-builds-fallback-help" className="muted">If no build agent starts a build within this time, the Organization’s cloud build engine builds it. From {FALLBACK_SECONDS.min} to {FALLBACK_SECONDS.max} seconds; the default is 60.</p>
      </div>
      <div><button type="submit" className="btn" disabled={busy || !dirty}>{busy ? 'Saving…' : 'Save local build settings'}</button></div>
    </form>}
    {(error || listError) && <p role="alert">{error || listError}</p>}
    {notice && <p role="status" className="build-agents__notice">{notice}</p>}
  </PublishingCard>;
}
