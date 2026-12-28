import { useEffect, useState, type FormEvent } from 'react';
import PublishingCard, { type PublishingState } from './PublishingCard';
import type { AnalyticsChangeResult, AnalyticsOverview } from '../lib/apps/analytics-overview';
import { useOrgWords, type OrgKey } from './org-i18n';

const STATUS: Record<string, OrgKey> = { ready: 'org.analytics.on_ready', action_required: 'org.analytics.on_action', disabled: 'org.analytics.off', error: 'org.analytics.not_changed' };

/**
 * Analytics for the Organization's Sites: which Sites measure traffic, their setup, and a bulk on/off. Approving
 * Cloudflare permissions enables nothing here; every Site stays off until it is chosen.
 */
export default function OrganizationAnalytics() {
  const { t } = useOrgWords();
  const [data, setData] = useState<AnalyticsOverview | null>(null);
  const [chosen, setChosen] = useState<Record<string, boolean>>({});
  const [results, setResults] = useState<Record<string, AnalyticsChangeResult>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  async function load() {
    const response = await fetch('/api/orgs/analytics', { cache: 'no-store' });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.error || t('org.analytics.load_failed'));
    setData(body);
    setChosen(Object.fromEntries((body as AnalyticsOverview).sites.map(site => [site.site_id, site.enabled])));
  }
  useEffect(() => { void load().catch(failure => setError(failure.message)); }, []);

  const changes = data ? data.sites.filter(site => chosen[site.site_id] !== site.enabled).map(site => ({ site_id: site.site_id, enabled: chosen[site.site_id] })) : [];
  async function save(event: FormEvent) {
    event.preventDefault();
    if (!changes.length) return;
    setBusy(true); setError(''); setNotice('');
    try {
      const response = await fetch('/api/orgs/analytics', { method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sites: changes }) });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || t('org.analytics.change_failed'));
      const list = body.results as AnalyticsChangeResult[];
      setResults(Object.fromEntries(list.map(item => [item.site_id, item])));
      const needs = list.filter(item => item.status === 'action_required' || item.status === 'error').length;
      setNotice(needs ? t('org.analytics.saved_needs', { count: needs }) : t('org.analytics.saved'));
      await load();
    } catch (failure) { setError(failure instanceof Error ? failure.message : t('org.analytics.change_failed')); }
    finally { setBusy(false); }
  }

  const sites = data?.sites ?? [];
  const on = sites.filter(site => site.enabled).length;
  const attention = sites.some(site => site.enabled && site.setup?.status === 'action_required');
  const state: PublishingState = !data ? (error ? 'error' : 'waiting') : attention ? 'error' : 'neutral';
  const missingAnalytics = (data?.cloudflare_permissions ?? []).filter(report => report.connected
    && report.capabilities.some(item => item.capability.startsWith('analytics_') && item.status === 'approval_required'));

  return <PublishingCard id="analytics" title={t('org.publishing.tab_analytics')} state={state}
    status={!data ? (error ? t('org.analytics.sites_failed') : t('org.common.loading')) : t('org.analytics.measured', { on, count: sites.length })}>
    <p>{t('org.analytics.intro')}</p>
    {missingAnalytics.map(report => <p key={report.hosting_group_id} data-analytics-permission={report.hosting_group_id}>
      {report.hosting_group_id === 'default' ? t('org.analytics.permission_default') : t('org.analytics.permission_group', { name: report.hosting_group_name })} <a href={report.permission_update.connect_url}>{t('org.analytics.approve_update')}</a>
    </p>)}
    {error && <p role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {data && !sites.length && <p className="muted">{t('org.analytics.no_sites')}</p>}
    {sites.length > 0 && <form className="stack" onSubmit={event => void save(event)}>
      <fieldset style={{ border: 0, margin: 0, padding: 0, minWidth: 0 }}>
        <legend style={{ fontWeight: 600, marginBottom: 8 }}>{t('org.analytics.sites_on')}</legend>
        <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 10 }}>
          {sites.map(site => {
            const result = results[site.site_id];
            const setup = site.enabled || site.setup?.status === 'warning' ? site.setup : null;
            return <li key={site.site_id} data-analytics-site={site.site_id} style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
              <label style={{ display: 'flex', gap: 10, alignItems: 'flex-start', cursor: 'pointer' }}>
                <input type="checkbox" checked={Boolean(chosen[site.site_id])} disabled={busy} style={{ width: 20, height: 20, margin: '2px 0 0', flex: 'none' }}
                  onChange={event => { const checked = event.currentTarget.checked; setChosen(current => ({ ...current, [site.site_id]: checked })); }} />
                <span><strong>{site.name}</strong>{site.hosting_group_name ? <span className="muted"> · {site.hosting_group_name}</span> : null}
                  <span className="muted"> · {result ? (STATUS[result.status] ? t(STATUS[result.status]) : result.status) : !site.enabled ? (setup?.status === 'warning' ? t('org.analytics.off_no_events') : t('org.analytics.off')) : setup?.status === 'action_required' ? t('org.analytics.on_action') : setup?.status === 'ready' ? t('org.analytics.on_ready') : t('org.analytics.on')}</span></span>
              </label>
              {(result?.status === 'error' || result?.status === 'action_required' ? result : setup?.status === 'action_required' || setup?.status === 'warning' ? setup : null) && (() => {
                const reason = (result?.status === 'error' || result?.status === 'action_required' ? result : setup)!;
                return <p className="text-sm" style={{ margin: '4px 0 0 30px' }}>{reason.message}{reason.next_step ? ` ${reason.next_step}` : ''}
                  {reason.settings_url && <> <a href={reason.settings_url}>{t('org.analytics.open_arrow')}</a></>}</p>;
              })()}
            </li>;
          })}
        </ul>
      </fieldset>
      <div><button type="submit" className="btn" disabled={busy || !changes.length}>{busy ? t('org.common.saving') : changes.length ? t('org.analytics.save_changes', { count: changes.length }) : t('org.analytics.no_changes')}</button></div>
    </form>}
  </PublishingCard>;
}
