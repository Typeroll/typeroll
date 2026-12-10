// The organization's Site DNS page: every site's DNS as last seen, and the
// default protection rules that apply to all of the organization's sites.
// Owners and administrators only. Same rules and service as
// /api/orgs/{orgId}/dns and /api/v1/organization/dns.

import { useCallback, useEffect, useState } from 'react';
import type { SiteDnsOverviewEntry, SiteDnsProtectionRule } from '@typeroll/shared';
import { RuleForm, ruleText } from './SiteDnsRecords';

interface Props { orgId: string; organizationName: string }
interface Protection { revision: string; rules: SiteDnsProtectionRule[]; updated_at: string | null; updated_by: string | null }
interface Overview { sites: SiteDnsOverviewEntry[]; protection: Protection }

const STATE_LABELS: Record<string, string> = {
  available: 'Managed here', dns_not_enabled: 'Off', dns_feature_disabled: 'Not available', dns_no_website_host: 'No website address',
  dns_external: 'DNS hosted elsewhere', dns_zone_pending: 'Waiting for nameservers', dns_partial_zone: 'Partial (CNAME) setup',
  dns_access_not_granted: 'No DNS permission in Cloudflare', dns_connection_unavailable: 'Cloudflare connection unavailable',
  dns_zone_ineligible: 'Holds the organization’s own addresses', dns_zone_ambiguous: 'In more than one account', dns_binding_stale: 'Domain changed: turn on again',
};

async function request<T>(url: string, method = 'GET', body?: unknown): Promise<T> {
  const response = await fetch(url, {
    method, cache: 'no-store',
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (!response.ok) {
    const error = new Error(typeof data.error === 'string' ? data.error : `The request failed (${response.status}).`) as Error & { code?: string };
    error.code = typeof data.code === 'string' ? data.code : undefined;
    throw error;
  }
  return data as T;
}

const date = (value: string | null) => value ? new Date(value).toLocaleDateString('en-GB', { dateStyle: 'medium' }) : null;

export default function OrganizationDnsSettings({ orgId, organizationName }: Props) {
  const url = `/api/orgs/${encodeURIComponent(orgId)}/dns`;
  const [overview, setOverview] = useState<Overview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try { setOverview(await request<Overview>(url)); setError(null); } catch (failure) { setError((failure as Error).message); }
  }, [url]);
  useEffect(() => { void load(); }, [load]);

  const save = async (body: Record<string, unknown>, done: string) => {
    if (!overview) return;
    setBusy(true); setNotice(null); setError(null);
    try {
      const protection = await request<Protection>(url, 'PUT', { revision: overview.protection.revision, ...body });
      setOverview({ ...overview, protection });
      setNotice(done);
    } catch (failure) {
      const code = (failure as { code?: string }).code;
      setError(code === 'dns_rules_revision_conflict' ? 'Someone changed the rules while you were editing. The current rules are shown now.' : (failure as Error).message);
      if (code === 'dns_rules_revision_conflict') await load();
    } finally { setBusy(false); }
  };

  if (!overview) {
    return <div className="card stack site-dns" data-org-dns>{error ? <><p className="dns-alert" role="alert">{error}</p><div><button type="button" className="btn btn--secondary" onClick={() => void load()}>Try again</button></div></> : <p className="muted">Loading…</p>}</div>;
  }
  const { sites, protection } = overview;
  return (
    <div className="stack site-dns" data-org-dns>
      <div className="dns-banners" aria-live="polite">
        {notice && <p className="dns-notice" role="status">{notice}</p>}
        {error && <p className="dns-alert" role="alert">{error}</p>}
      </div>

      <section className="card stack" aria-labelledby="org-dns-rules">
        <h2 id="org-dns-rules" className="dns-heading">Protection rules for every site</h2>
        <p className="muted text-sm">
          Records matching these rules are read-only for people given DNS access to a site of {organizationName}. Owners and administrators can still change them. Records Typeroll publishes a site through are always protected.
        </p>
        {protection.rules.length === 0 ? <p className="muted text-sm">No rules yet.</p> : (
          <ul className="dns-list" data-org-dns-rules>
            {protection.rules.map(rule => (
              <li key={rule.id} className="dns-list__row">
                <div>
                  <strong className="dns-mono">{ruleText(rule)}</strong>
                  <div className="muted text-sm">{rule.reason}</div>
                </div>
                <button type="button" className="btn btn--secondary btn--sm" disabled={busy} aria-label={`Remove rule ${rule.name}`}
                  onClick={() => void save({ rules: protection.rules.filter(item => item.id !== rule.id) }, 'Rule removed.')}>Remove</button>
              </li>
            ))}
          </ul>
        )}
        <div>
          <button type="button" className="btn btn--secondary" disabled={busy} data-org-dns-email-preset
            onClick={() => void save({ apply_preset: 'email' }, 'E-mail records are protected on every site.')}>
            Protect e-mail records (MX, SPF, DKIM, DMARC)
          </button>
        </div>
        <RuleForm busy={busy} onAdd={rule => void save({ rules: [...protection.rules, rule] }, 'Rule added.')} />
        {protection.updated_at && <p className="muted text-sm">Last changed {date(protection.updated_at)}.</p>}
      </section>

      <section className="card stack" aria-labelledby="org-dns-sites">
        <h2 id="org-dns-sites" className="dns-heading">Sites</h2>
        <p className="muted text-sm">DNS management is turned on per site, under each site’s Settings → Publishing → DNS records. The state is the one last seen there.</p>
        {sites.length === 0 ? <p className="muted text-sm">No sites yet.</p> : (
          <ul className="dns-list" data-org-dns-sites>
            {sites.map(site => (
              <li key={site.site_id} className="dns-list__row" data-org-dns-site={site.site_id}>
                <div>
                  <strong>{site.site_name}</strong>
                  <div className="muted text-sm">
                    {site.enabled ? <>{site.zone_name}{site.scope === 'subtree' ? ' · own names only' : ''}</> : 'DNS management off'}
                    {site.last_state && site.last_state !== 'available' && site.last_state !== 'dns_not_enabled' && <> · {STATE_LABELS[site.last_state] ?? site.last_state}</>}
                  </div>
                  <div className="muted text-sm">
                    {site.last_quota?.limit ? <>{site.last_quota.used} of {site.last_quota.limit} records · </> : null}
                    {site.people_with_dns === 1 ? '1 site member with DNS access' : `${site.people_with_dns} site members with DNS access`}
                    {site.last_change_at && <> · last change {date(site.last_change_at)}</>}
                  </div>
                </div>
                <a className="btn btn--ghost btn--sm" href={`/app/sites/${encodeURIComponent(site.site_id)}/settings/dns`}>Open</a>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
