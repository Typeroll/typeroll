// The organization's Site DNS page: every site's DNS as last seen, and the
// default protection rules that apply to all of the organization's sites.
// Owners and administrators only. Same rules and service as
// /api/orgs/{orgId}/dns and /api/v1/organization/dns.

import { useCallback, useEffect, useState } from 'react';
import type { SiteDnsOverviewEntry, SiteDnsProtectionRule } from '@typeroll/shared';
import { RuleForm, ruleText } from './SiteDnsRecords';
import { coreT } from './publishing-text';
import { formatLocale, orgTranslator, type Labels, type OrgKey } from './org-i18n';

interface Props { orgId: string; organizationName: string; labels?: Labels }
interface Protection { revision: string; rules: SiteDnsProtectionRule[]; updated_at: string | null; updated_by: string | null }
interface Overview { sites: SiteDnsOverviewEntry[]; protection: Protection }

/** The states a site's DNS was last seen in: `org.dns.state_<state>`. */
const STATES = new Set(['available', 'dns_not_enabled', 'dns_feature_disabled', 'dns_no_website_host', 'dns_external', 'dns_zone_pending', 'dns_partial_zone',
  'dns_access_not_granted', 'dns_connection_unavailable', 'dns_zone_ineligible', 'dns_zone_ambiguous', 'dns_binding_stale']);

async function request<T>(failed: (status: number) => string, url: string, method = 'GET', body?: unknown): Promise<T> {
  const response = await fetch(url, {
    method, cache: 'no-store',
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (!response.ok) {
    const error = new Error(typeof data.error === 'string' ? data.error : failed(response.status)) as Error & { code?: string };
    error.code = typeof data.code === 'string' ? data.code : undefined;
    throw error;
  }
  return data as T;
}

export default function OrganizationDnsSettings({ orgId, organizationName, labels }: Props) {
  const t = orgTranslator(labels);
  const language = labels?.language;
  const date = (value: string | null) => value ? new Date(value).toLocaleDateString(formatLocale(language), { dateStyle: 'medium' }) : null;
  const failed = (status: number) => t('org.dns.request_failed', { status });
  const url = `/api/orgs/${encodeURIComponent(orgId)}/dns`;
  const [overview, setOverview] = useState<Overview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try { setOverview(await request<Overview>(failed, url)); setError(null); } catch (failure) { setError((failure as Error).message); }
  }, [url, language]);
  useEffect(() => { void load(); }, [load]);

  const save = async (body: Record<string, unknown>, done: string) => {
    if (!overview) return;
    setBusy(true); setNotice(null); setError(null);
    try {
      const protection = await request<Protection>(failed, url, 'PUT', { revision: overview.protection.revision, ...body });
      setOverview({ ...overview, protection });
      setNotice(done);
    } catch (failure) {
      const code = (failure as { code?: string }).code;
      setError(code === 'dns_rules_revision_conflict' ? t('org.dns.conflict') : (failure as Error).message);
      if (code === 'dns_rules_revision_conflict') await load();
    } finally { setBusy(false); }
  };

  if (!overview) {
    return <div className="card stack site-dns" data-org-dns>{error ? <><p className="dns-alert" role="alert">{error}</p><div><button type="button" className="btn btn--secondary" onClick={() => void load()}>{t('org.common.try_again')}</button></div></> : <p className="muted">{t('org.common.loading')}</p>}</div>;
  }
  const { sites, protection } = overview;
  return (
    <div className="stack site-dns" data-org-dns>
      <div className="dns-banners" aria-live="polite">
        {notice && <p className="dns-notice" role="status">{notice}</p>}
        {error && <p className="dns-alert" role="alert">{error}</p>}
      </div>

      <section className="card stack" aria-labelledby="org-dns-rules">
        <h2 id="org-dns-rules" className="dns-heading">{t('org.dns.rules_title')}</h2>
        <p className="muted text-sm">
          {t('org.dns.rules_help', { organization: organizationName })}
        </p>
        {protection.rules.length === 0 ? <p className="muted text-sm">{t('org.dns.no_rules')}</p> : (
          <ul className="dns-list" data-org-dns-rules>
            {protection.rules.map(rule => (
              <li key={rule.id} className="dns-list__row">
                <div>
                  <strong className="dns-mono">{ruleText(rule, coreT(labels))}</strong>
                  <div className="muted text-sm">{rule.reason}</div>
                </div>
                <button type="button" className="btn btn--secondary btn--sm" disabled={busy} aria-label={t('org.dns.remove_rule', { name: rule.name })}
                  onClick={() => void save({ rules: protection.rules.filter(item => item.id !== rule.id) }, t('org.dns.rule_removed'))}>{t('org.common.remove')}</button>
              </li>
            ))}
          </ul>
        )}
        <div>
          <button type="button" className="btn btn--secondary" disabled={busy} data-org-dns-email-preset
            onClick={() => void save({ apply_preset: 'email' }, t('org.dns.email_protected'))}>
            {t('org.dns.protect_email')}
          </button>
        </div>
        <RuleForm busy={busy} labels={labels} onAdd={rule => void save({ rules: [...protection.rules, rule] }, t('org.dns.rule_added'))} />
        {protection.updated_at && <p className="muted text-sm">{t('org.dns.last_changed', { date: date(protection.updated_at) ?? '' })}</p>}
      </section>

      <section className="card stack" aria-labelledby="org-dns-sites">
        <h2 id="org-dns-sites" className="dns-heading">{t('org.usage.sites')}</h2>
        <p className="muted text-sm">{t('org.dns.sites_help')}</p>
        {sites.length === 0 ? <p className="muted text-sm">{t('org.dns.no_sites')}</p> : (
          <ul className="dns-list" data-org-dns-sites>
            {sites.map(site => (
              <li key={site.site_id} className="dns-list__row" data-org-dns-site={site.site_id}>
                <div>
                  <strong>{site.site_name}</strong>
                  <div className="muted text-sm">
                    {site.enabled ? <>{site.zone_name}{site.scope === 'subtree' ? ` · ${t('org.dns.own_names_only')}` : ''}</> : t('org.dns.management_off')}
                    {site.last_state && site.last_state !== 'available' && site.last_state !== 'dns_not_enabled' && <> · {STATES.has(site.last_state) ? t(`org.dns.state_${site.last_state}` as OrgKey) : site.last_state}</>}
                  </div>
                  <div className="muted text-sm">
                    {site.last_quota?.limit ? <>{t('org.dns.quota', { used: site.last_quota.used, limit: site.last_quota.limit })} · </> : null}
                    {t('org.dns.people_with_dns', { count: site.people_with_dns })}
                    {site.last_change_at && <> · {t('org.dns.last_change', { date: date(site.last_change_at) ?? '' })}</>}
                  </div>
                </div>
                <a className="btn btn--ghost btn--sm" href={`/app/sites/${encodeURIComponent(site.site_id)}/settings/dns`}>{t('org.common.open')}</a>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
