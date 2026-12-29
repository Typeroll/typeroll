import PublishingDomainGuide from './PublishingDomainGuide';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { CircleCheck } from 'lucide-react';
import PublishingCard from './PublishingCard';
import OrganizationDomainStatus from './OrganizationDomainStatus';
import OrganizationDomainSetup from './OrganizationDomainSetup';
import type { OrganizationDomainStatus as DomainStatus } from '../lib/publishing/organization-domain-status';
import { withoutToolReferences as forPeople } from '../lib/publishing/customer-messages';
import { confirmInPage } from '../lib/confirm-dialog';
import { coreT, rich, type Labels } from './publishing-text';

type Preparation = { hostname?: string; validation_blocker?: { code: string; message: string; resolution?: string } | null; certificate_ready: boolean; has_existing_traffic?: boolean; requirements: Array<{ phase: string; type: string; name: string; content: string; status: string }> };
type RedirectPreparation = Preparation & { hostname: string; target_host: string; action: string; zone_id?: string; blocker?: { code: string; message: string } | null;
  rule: { zone_name: string | null; expression: string; target_url_expression: string; status: string; managed: boolean } };
type HostCheckItem = { code: string; severity: 'blocking' | 'warning'; host: string; message: string; remedy?: string };
type PlannedHost = { host: string; kind: string; decision: 'website' | 'redirect' | 'media' | 'previous' | 'excluded' | 'undecided'; source?: 'default'; reason?: string };
type ExcludedHost = { host: string; reason: string };
type ImplicitRedirect = { host: string; target_host: string; source: 'default'; status: 'planned' | 'verified' | 'pending' | 'warning'; message: string; issue?: { code: string; message: string; remedy: string } | null };
type DomainData = {
  domain_status?: DomainStatus;
  media_host_change_allowed?: boolean;
  sites_domain?: string | null; media_host?: string | null;
  revision: string; default_domain?: string | null; dns_mode: 'automatic' | 'external'; verified_at?: string | null;
  desired?: { website_host: string | null; media_host: string | null; media_path_prefix: string; redirect_hosts?: string[]; implicit_redirect_hosts?: string[] };
  active?: { website_host: string | null; redirect_hosts?: string[]; implicit_redirect_hosts?: string[] }; state?: string;
  www_redirect?: boolean;
  excluded_hosts?: ExcludedHost[];
  implicit_redirects?: ImplicitRedirect[];
  candidate?: { id: string; sitewide_noindex?: boolean; robots_blocked?: boolean } | null;
  preparation?: Preparation | null;
  media_preparation?: Preparation | null;
  redirect_preparations?: RedirectPreparation[] | null;
  next_publication?: { message: string } | null;
  host_checks?: { blockers: HostCheckItem[]; warnings: HostCheckItem[]; notes?: HostCheckItem[]; plan?: { hosts: PlannedHost[]; undecided: string[] } } | null;
};

/**
 * `currentAddress`: the address the site answers on before it has its own,
 * such as its address under the organization's site address base.
 */
export default function PublishingDomains({ siteId, currentAddress, canPublish = true, labels }: {
  siteId?: string; currentAddress?: string; canPublish?: boolean;
  /** The card's own words, and those of its parts, in the person's interface language; English when left out. */
  labels?: Labels;
}) {
  const FormContainer = 'details';
  const t = coreT(labels);
  const endpoint = siteId ? `/api/sites/${encodeURIComponent(siteId)}/publishing/domains` : '/api/orgs/publishing/domains';
  const [data, setData] = useState<DomainData | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const feedbackRef = useRef<HTMLDivElement>(null);
  const [feedbackLocation, setFeedbackLocation] = useState<'setup' | 'manual' | null>(null);
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(false);
  const [dnsMode, setDnsMode] = useState<'automatic' | 'external'>('automatic');
  // Decisions made from the list of hosts land in the form below; nothing is saved until the form is.
  const [redirectHosts, setRedirectHosts] = useState('');
  const [excluded, setExcluded] = useState<ExcludedHost[]>([]);
  const [formOpen, setFormOpen] = useState(false);
  useEffect(() => {
    setRedirectHosts((data?.desired?.redirect_hosts ?? []).join(', '));
    setExcluded(data?.excluded_hosts ?? []);
  }, [data?.revision, JSON.stringify(data?.excluded_hosts ?? [])]);
  const decideRedirect = (host: string) => {
    setRedirectHosts(current => current.split(/[\s,]+/).filter(Boolean).includes(host) ? current : [current.trim().replace(/,$/, ''), host].filter(Boolean).join(', '));
    setExcluded(current => current.filter(item => item.host !== host));
    setFormOpen(true);
  };
  const decideExclude = (host: string) => {
    setRedirectHosts(current => current.split(/[\s,]+/).filter(item => item && item !== host).join(', '));
    setExcluded(current => current.some(item => item.host === host) ? current : [...current, { host, reason: '' }]);
    setFormOpen(true);
  };
  useEffect(() => {
    let cancelled = false;
    fetch(endpoint, { cache: 'no-store' }).then(async response => {
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || t('core.domains.load_failed'));
      if (!cancelled) { setData(result); setDnsMode(result.dns_mode); }
    }).catch(error => { if (!cancelled) setError(error.message); });
    return () => { cancelled = true; };
  }, [endpoint]);
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!data) return;
    const form = new FormData(event.currentTarget);
    setFeedbackLocation('manual');
    setBusy(true); setError(''); setNotice('');
    try {
      const body = { revision: data.revision, ...Object.fromEntries(form.entries()), ...(siteId ? { excluded_hosts: excluded.filter(item => item.host.trim()).map(item => ({ host: item.host.trim(), reason: item.reason.trim() })) } : {}), confirm_rebuild: false };
      if (siteId) {
        const preview = await fetch(endpoint.replace(/domains$/, 'domain-guide'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, action: 'preview' }) });
        const impact = await preview.json();
        if (!preview.ok) throw new Error(impact.error || t('core.domains.review_failed'));
        if (impact.confirmation_required) {
          if (!await confirmInPage({ title: t('core.domains.save_title'), body: [impact.message], confirmLabel: t('core.domains.save_confirm'), cancelLabel: t('core.common.cancel'), live: true })) return;
          body.confirm_rebuild = true;
        }
      }
      const response = await fetch(endpoint, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || t('core.domains.save_failed'));
      setData(result); setDnsMode(result.dns_mode);
      if (siteId) window.dispatchEvent(new Event('typeroll:site-domains-changed'));
      setNotice(siteId ? t('core.domains.saved_site') : t('core.domains.saved_org'));
    } catch (error) { setError(error instanceof Error ? error.message : t('core.domains.save_failed')); }
    finally { setBusy(false); }
  }
  async function refresh() {
    const response = await fetch(endpoint, { cache: 'no-store' });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || t('core.domains.status_failed'));
    if (!siteId) {
      if (data && result.revision !== data.revision) throw new Error(t('core.domains.changed_elsewhere'));
      setData(current => current ? { ...current, domain_status: result.domain_status } : result);
    } else setData(result);
    return result;
  }
  useEffect(() => {
    if (siteId) return;
    const changed = () => { void refresh().catch(error => setError(error.message)); };
    window.addEventListener('typeroll:publishing-connection-changed', changed);
    return () => window.removeEventListener('typeroll:publishing-connection-changed', changed);
  }, [endpoint, siteId, data?.revision]);
  async function checkOrganizationDomain() {
    setChecking(true); setError('');
    try { return (await refresh()).domain_status as DomainStatus | undefined; }
    finally { setChecking(false); }
  }
  async function setupOrganization(body: Record<string, string>) {
    setFeedbackLocation('setup');
    setBusy(true); setError(''); setNotice('');
    try {
      const response = await fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || t('core.domains.configure_failed'));
      setData(result); setDnsMode(result.dns_mode);
      if (result.setup_error) { setError(result.setup_error); setNotice(t('core.domains.saved_attention')); }
      else setNotice(result.domain_status?.state === 'active' ? t('core.domains.active_notice') : t('core.domains.pending_notice'));
    } catch (error) { setError(error instanceof Error ? error.message : t('core.domains.configure_failed')); }
    finally { setBusy(false); }
  }
  useEffect(() => {
    if (siteId || data?.domain_status?.state !== 'pending') return;
    const interval = setInterval(() => { void refresh().catch(error => setError(error.message)); }, 5000);
    return () => clearInterval(interval);
  }, [endpoint, siteId, data?.revision, data?.domain_status?.state]);
  useEffect(() => {
    if (siteId || busy || (!notice && !error)) return;
    feedbackRef.current?.focus({ preventScroll: true });
    feedbackRef.current?.scrollIntoView({ block: 'nearest' });
  }, [siteId, busy, notice, error]);
  const organizationFeedback = <div ref={feedbackRef} tabIndex={-1}>
    {notice && <div role="status" className={`publishing-domain-confirmation${error ? ' publishing-domain-confirmation--warning' : ''}`}>
      <div className="publishing-domain-confirmation__title"><CircleCheck size={24} aria-hidden="true" /><strong>{t('core.domains.saved_heading')}</strong></div>
      <p>{rich(t('core.domains.media_line'), { host: <strong>{data?.media_host || t('core.domains.not_set')}</strong> })}<br />{rich(t('core.domains.base_line'), { host: <strong>{data?.sites_domain || t('core.domains.not_set')}</strong> })}</p>
      <p>{notice}</p>
    </div>}
    {error && <p role="alert">{error}</p>}
  </div>;
  const validationBlocker = data?.preparation?.validation_blocker ?? data?.media_preparation?.validation_blocker;
  const windowRequired = validationBlocker?.resolution === 'accept_validation_window';
  const redirectBlocker = (item: RedirectPreparation) => item.blocker?.message ?? item.validation_blocker?.message;
  const redirectPreparations = data?.redirect_preparations ?? [];
  // An undecided host is shown with its two choices in the list of hosts instead.
  const hostBlockers = (data?.host_checks?.blockers ?? []).filter(item => item.code !== 'host_decision_required');
  const plannedHosts = data?.host_checks?.plan?.hosts ?? [];
  const undecidedHosts = new Set((data?.host_checks?.blockers ?? []).filter(item => item.code === 'host_decision_required').map(item => item.host));
  const pendingChoice = (host: string) => redirectHosts.split(/[\s,]+/).includes(host) || excluded.some(item => item.host === host);
  const decisionText = (host: PlannedHost) => host.decision === 'excluded' ? t('core.domains.host.excluded', { reason: host.reason ?? '' })
    : host.decision === 'redirect' && host.source === 'default' ? t('core.domains.host.redirect_default')
    : t(`core.domains.host.${host.decision}` as 'core.domains.host.website');
  const hostWarnings = data?.host_checks?.warnings ?? [];
  const hostNotes = data?.host_checks?.notes ?? [];
  const alertStyle = { borderLeft: '4px solid var(--color-danger)', background: 'color-mix(in srgb, var(--color-danger) 6%, var(--color-surface))', padding: '1rem', borderRadius: 6 };
  const content = <>
    <p>{siteId ? data?.desired?.website_host || !currentAddress
      ? t('core.domains.website_line', { host: data?.desired?.website_host || t('core.domains.not_set') })
      : t('core.domains.website_none', { address: currentAddress ?? '' })
      : t('core.domains.org_intro')}</p>
    {error && (siteId || !feedbackLocation) && <p role="alert">{error}</p>}
    {siteId && notice && <p role="status">{notice}</p>}
    {!data && !error && <p role="status">{t('core.domains.loading')}</p>}
    {siteId && hostBlockers.length > 0 && <div role="alert" style={alertStyle}>
      <strong>{t('core.domains.resolve_first')}</strong>
      <ul>{hostBlockers.map(item => <li key={item.code + item.host}>{forPeople(item.message)}</li>)}</ul>
    </div>}
    {siteId && plannedHosts.length > 0 && <div className="stack" style={{ gap: '0.5rem' }}>
      <h3 style={{ fontSize: '1rem' }}>{t('core.domains.hosts_heading')}</h3>
      <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: '0.5rem' }}>
        {plannedHosts.filter(host => host.decision !== 'undecided' || undecidedHosts.has(host.host)).map(host => {
          const open = undecidedHosts.has(host.host) && !pendingChoice(host.host);
          return <li key={host.host} style={open ? { ...alertStyle, display: 'grid', gap: '0.5rem' } : undefined} role={open ? 'alert' : undefined}>
            <span><strong>{host.host}</strong>: {open ? t('core.domains.host.undecided') : undecidedHosts.has(host.host) ? (excluded.some(item => item.host === host.host) ? t('core.domains.host_exclude') : t('core.domains.host_redirect')) : decisionText(host)}</span>
            {open && <>
              <span>{t('core.domains.host_decide', { host: host.host })}</span>
              <span style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                <button type="button" className="btn btn--secondary btn--sm" onClick={() => decideRedirect(host.host)}>{t('core.domains.host_redirect')}</button>
                <button type="button" className="btn btn--secondary btn--sm" onClick={() => decideExclude(host.host)}>{t('core.domains.host_exclude')}</button>
              </span>
            </>}
          </li>;
        })}
      </ul>
    </div>}
    {siteId && hostWarnings.length > 0 && <div className="muted"><strong>{t('core.domains.check_first')}</strong><ul>{hostWarnings.map(item => <li key={item.code + item.host}>{forPeople(item.message)}{item.remedy ? ` ${forPeople(item.remedy)}` : ''}</li>)}</ul></div>}
    {siteId && hostNotes.length > 0 && <div className="muted" role="note"><strong>{t('core.domains.about_live')}</strong><ul>{hostNotes.map(item => <li key={item.code + item.host}>{forPeople(item.message)}{item.remedy ? ` ${forPeople(item.remedy)}` : ''}</li>)}</ul></div>}
    {siteId && data?.next_publication && <p role="status">{data.next_publication.message}</p>}
    {siteId && (data?.implicit_redirects ?? []).map(item => <p key={`www-${item.host}`} className={item.status === 'warning' ? undefined : 'muted'}>
      <strong>{item.host}</strong> → {item.target_host} ({t('core.domains.www_redirect', { status: t(item.status === 'verified' ? 'core.domains.www.active' : item.status === 'pending' ? 'core.domains.www.pending' : item.status === 'planned' ? 'core.domains.www.planned' : 'core.domains.www.attention') })}). {item.status === 'verified' ? '' : forPeople(item.message)}{item.issue?.remedy ? ` ${forPeople(item.issue.remedy)}` : ''}
    </p>)}
    {data?.preparation && <details className="stack"><summary>{t('core.domains.instructions')}</summary>
      <h3>{t('core.domains.verification')}</h3>
      {validationBlocker && <div role="alert" style={alertStyle}><strong>{windowRequired ? t('core.domains.window_title') : t('core.domains.outside_title')}</strong><p>{forPeople(validationBlocker.message)}</p></div>}
      {redirectPreparations.map(item => <p key={item.hostname}>{redirectBlocker(item)
        ? rich(t('core.domains.redirect_blocked', { reason: redirectBlocker(item) ?? '' }), { host: <strong>{item.hostname}</strong> })
        : rich(t(item.action === 'verify' ? 'core.domains.redirect_active' : 'core.domains.redirect_ready', { target: item.target_host }), { host: <strong>{item.hostname}</strong> })}</p>)}
      {!validationBlocker && data.media_preparation && <p>{data.media_preparation.certificate_ready ? t('core.domains.media_cert_ok') : t('core.domains.media_cert_pending')}</p>}
      {!validationBlocker && <p>{data.preparation.certificate_ready ? t('core.domains.cert_ok') : t('core.domains.cert_pending')}</p>}
      <details>
        <summary>{t('core.domains.records_summary')}</summary>
        {[...data.preparation.requirements, ...(data.media_preparation?.requirements ?? []), ...redirectPreparations.flatMap(item => item.requirements)].map(record => <div key={record.phase + record.name} style={{ border: '1px solid var(--color-border)', borderRadius: 6, padding: '0.75rem', marginTop: '0.75rem' }}>
          <strong>{record.phase === 'traffic' ? t('core.domains.phase.traffic') : t('core.domains.phase.validation')}</strong>
          <dl style={{ display: 'grid', gridTemplateColumns: '4rem minmax(0, 1fr)', gap: '0.5rem', margin: '0.75rem 0 0' }}>
            <dt>{t('core.domains.type')}</dt><dd style={{ margin: 0 }}><code>{record.type}</code></dd>
            <dt>{t('core.domains.name')}</dt><dd style={{ margin: 0, overflowWrap: 'anywhere' }}><code>{record.name}</code></dd>
            <dt>{t('core.domains.value')}</dt><dd style={{ margin: 0, overflowWrap: 'anywhere' }}><code>{record.content}</code></dd>
          </dl>
        </div>)}
        {redirectPreparations.map(item => <div key={`rule-${item.hostname}`} style={{ border: '1px solid var(--color-border)', borderRadius: 6, padding: '0.75rem', marginTop: '0.75rem' }}>
          <strong>{t('core.domains.rule', { status: t(item.rule.status === 'configured' ? 'core.domains.rule.present' : item.rule.managed ? 'core.domains.rule.created' : 'core.domains.rule.create') })}</strong>
          <dl style={{ display: 'grid', gridTemplateColumns: '6rem minmax(0, 1fr)', gap: '0.5rem', margin: '0.75rem 0 0' }}>
            <dt>{t('core.domains.where')}</dt><dd style={{ margin: 0, overflowWrap: 'anywhere' }}>{t('core.domains.where_value', { zone: item.rule.zone_name ?? item.hostname })}</dd>
            <dt>{t('core.domains.expression')}</dt><dd style={{ margin: 0, overflowWrap: 'anywhere' }}><code>{item.rule.expression}</code></dd>
            <dt>{t('core.domains.dynamic_url')}</dt><dd style={{ margin: 0, overflowWrap: 'anywhere' }}><code>{item.rule.target_url_expression}</code></dd>
            <dt>{t('core.domains.status')}</dt><dd style={{ margin: 0 }}>{t('core.domains.status_value')}</dd>
          </dl>
        </div>)}
        {!validationBlocker && <p className="muted">{t('core.domains.cloudflare_steps')}</p>}
      </details>
    </details>}
    {data?.state === 'outdated' && <p role="alert">{t('core.domains.outdated')}</p>}
    {data?.candidate && data.state === 'ready_to_switch' && <>
      {data.candidate.sitewide_noindex === true && <p role="alert">{t('core.domains.noindex_alert')}</p>}
      {data.candidate.sitewide_noindex === undefined && <p>{t('core.domains.noindex_unknown')}</p>}
    </>}
    {!siteId && data && <OrganizationDomainSetup data={data} busy={busy || checking} onSetup={setupOrganization} feedback={feedbackLocation === 'setup' ? organizationFeedback : undefined} labels={labels} />}
    {data && <FormContainer open={siteId && (formOpen || !data.desired?.website_host) ? true : undefined} onToggle={event => setFormOpen((event.currentTarget as HTMLDetailsElement).open)}>
    <summary>{siteId ? t('core.domains.edit_summary') : t('core.domains.manual_summary')}</summary>
    <form className="stack" onSubmit={save} key={data.revision}>
      {siteId ? <>
        <label className="field">{t('core.domains.website_host')}<input name="website_host" defaultValue={data.desired?.website_host ?? ''} placeholder="www.example.com" autoCapitalize="none" spellCheck={false} /></label>
        <label className="field">{t('core.domains.redirect_hosts')}<input name="redirect_hosts" value={redirectHosts} onChange={event => setRedirectHosts(event.target.value)} placeholder={t('core.domains.redirect_hosts_placeholder')} autoCapitalize="none" spellCheck={false} /></label>
        <p className="muted">{t('core.domains.redirect_hosts_help')}</p>
        <input type="hidden" name="www_redirect" value="false" />
        <label className="field" style={{ display: 'flex', flexDirection: 'row', gap: '0.5rem', alignItems: 'center' }}><input type="checkbox" name="www_redirect" value="true" defaultChecked={data.www_redirect !== false} style={{ width: 'auto', margin: 0, flex: 'none' }} />{t('core.domains.www_auto')}</label>
        <p className="muted">{t('core.domains.www_help')}</p>
        <fieldset className="stack" style={{ border: 0, padding: 0, margin: '0.75rem 0 0', gap: '0.5rem', minWidth: 0 }}>
          <legend style={{ fontWeight: 600, padding: 0 }}>{t('core.domains.excluded_heading')}</legend>
          {excluded.map((item, index) => <div key={index} style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'end' }}>
            <label className="field" style={{ flex: '1 1 12rem', minWidth: 0 }}>{t('core.domains.excluded_host')}<input value={item.host} onChange={event => setExcluded(current => current.map((entry, at) => at === index ? { ...entry, host: event.target.value } : entry))} placeholder="shop.example.com" autoCapitalize="none" spellCheck={false} required /></label>
            <label className="field" style={{ flex: '2 1 14rem', minWidth: 0 }}>{t('core.domains.excluded_reason')}<input value={item.reason} onChange={event => setExcluded(current => current.map((entry, at) => at === index ? { ...entry, reason: event.target.value } : entry))} maxLength={200} required /></label>
            <button type="button" className="btn btn--secondary" onClick={() => setExcluded(current => current.filter((_, at) => at !== index))}>{t('core.common.remove')}</button>
          </div>)}
          <div><button type="button" className="btn btn--secondary btn--sm" onClick={() => setExcluded(current => [...current, { host: '', reason: '' }])}>{t('core.domains.excluded_add')}</button></div>
          <p className="muted">{t('core.domains.excluded_help')}</p>
        </fieldset>
        <label className="field">{t('core.domains.media_host')}<input name="media_host" defaultValue={data.desired?.media_host ?? ''} placeholder={data.desired?.website_host ? `media.${data.desired.website_host.replace(/^www\./, '')}` : 'media.example.com'} autoCapitalize="none" spellCheck={false} /></label>
        <p className="muted">{t('core.domains.media_help', { shared: data.media_host ? ` (${data.media_host})` : '', example: `media.${(data.desired?.website_host ?? 'example.com').replace(/^www\./, '')}` })}</p>
        <label className="field">{t('core.domains.prefix')}<input name="media_path_prefix" defaultValue={data.desired?.media_path_prefix ?? ''} placeholder={t('core.domains.prefix_placeholder')} autoCapitalize="none" spellCheck={false} /></label>
        <p className="muted">{t('core.domains.prefix_help')}</p>
        {data.active?.website_host && <p>{t('core.domains.current_host', { host: data.active.website_host })}</p>}
      </> : <>
        <label className="field">{t('core.domains.base')}<input name="sites_domain" defaultValue={(data.sites_domain === undefined ? data.default_domain : data.sites_domain) ?? ''} placeholder="sites.example.com" autoCapitalize="none" spellCheck={false} /></label>
        <p className="muted">{t('core.domains.base_help')}</p>
        <label className="field">{t('core.domains.shared_media')}<input name="media_host" defaultValue={(data.media_host === undefined ? data.default_domain : data.media_host) ?? ''} placeholder="media.example.com" autoCapitalize="none" spellCheck={false} /></label>
        <p className="muted">{t('core.domains.shared_media_help')}</p>
      </>}
      <label className="field">{t('core.domains.dns_management')}<select name="dns_mode" value={dnsMode} onChange={event => setDnsMode(event.target.value as 'automatic' | 'external')} style={{ width: '100%', minWidth: 0 }}>
        <option value="automatic">{t('core.domains.dns_auto')}</option>
        <option value="external">{t('core.domains.dns_external')}</option>
      </select></label>
      <p className="muted">{siteId ? t('core.domains.mode_site') : dnsMode === 'automatic' ? t('core.domains.mode_auto') : t('core.domains.mode_external')}</p>
      <p className="muted">{t('core.domains.external_r2')}</p>
      <div><button className="btn" type="submit" disabled={busy || checking}>{busy ? t('core.common.saving') : t('core.domains.save')}</button></div>
    {!siteId && feedbackLocation === 'manual' && organizationFeedback}
    </form></FormContainer>}
    {siteId && <PublishingDomainGuide siteId={siteId} canPublish={canPublish} labels={labels} />}
    {!siteId && data?.sites_domain && <p className="muted">{rich(t('core.domains.base_line'), { host: <strong>{data.sites_domain}</strong> })}</p>}
    {!siteId && data && <OrganizationDomainStatus key={data.revision} status={data.domain_status} checking={checking || busy} onRefresh={checkOrganizationDomain} labels={labels} />}
  </>;
  if (siteId) return <section className="card stack" style={{ maxWidth: 720, minWidth: 0, overflowWrap: 'anywhere', marginBottom: '1rem' }}><h2 style={{ fontSize: '1.125rem' }}>{t('core.domains.heading')}</h2>{content}</section>;
  const waiting = busy || checking || (!data && !error) || data?.domain_status?.state === 'pending';
  const ready = !error && data?.domain_status?.state === 'active';
  return <PublishingCard id="domains" title={t('core.domains.card.title')} state={waiting ? 'waiting' : ready ? 'ready' : 'error'}
    status={busy ? t('core.domains.card.saving') : checking ? t('core.domains.card.checking') : !data && !error ? t('core.common.loading') : error ? t('core.domains.card.attention') : data?.domain_status?.state === 'pending' ? t('core.domains.card.waiting') : ready ? t('core.domains.card.connected') : t('core.domains.card.setup')}>{content}</PublishingCard>;
}
