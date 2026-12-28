import { useEffect, useId, useState, type FormEvent, type ReactNode } from 'react';
import { RefreshCw } from 'lucide-react';
import './OrganizationDomainSetup.css';
import type { PublishingZone } from '../lib/publishing/organization-domain-setup';
import { coreT, rich, type Labels } from './publishing-text';

type Settings = { media_host_change_allowed?: boolean; revision: string; media_host?: string | null; sites_domain?: string | null };
export default function OrganizationDomainSetup({ data, busy, onSetup, feedback, labels }: { feedback?: ReactNode; data: Settings; busy: boolean; onSetup: (body: Record<string, string>) => Promise<void>; labels?: Labels }) {
  const selectId = useId();
  const t = coreT(labels);
  const [zones, setZones] = useState<PublishingZone[]>([]);
  const [zoneId, setZoneId] = useState('');
  const [account, setAccount] = useState('');
  const [connectionRequired, setConnectionRequired] = useState(false);
  const [approvalRequired, setApprovalRequired] = useState(false);
  const [authorizing, setAuthorizing] = useState(false);
  const [notice, setNotice] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [media, setMedia] = useState('media');
  const [sites, setSites] = useState('sites');
  const zone = zones.find(value => value.id === zoneId);
  function selectZone(id: string, available = zones) {
    setZoneId(id);
    const selected = available.find(value => value.id === id);
    const label = (host?: string | null) => selected && host?.endsWith(`.${selected.name}`) ? host.slice(0, -selected.name.length - 1) : null;
    setMedia(label(data.media_host) ?? 'media');
    setSites(label(data.sites_domain) ?? 'sites');
  }
  async function load(manual = false) {
    setLoading(true); setError(''); setNotice('');
    try {
      const response = await fetch('/api/orgs/publishing/zones', { cache: 'no-store' });
      const result = await response.json();
      if (result.code === 'cloudflare_required') { setZones([]); setZoneId(''); setConnectionRequired(true); setApprovalRequired(false); return; }
      // An API token gets its zone permissions in Cloudflare; there is something to approve only where Cloudflare sign-in exists.
      if (result.code === 'domain_access_required') setApprovalRequired(result.details?.auth_method !== 'api_token' || result.details?.sign_in_available === true);
      if (!response.ok) throw new Error(result.error || t('core.domain_setup.load_failed_refresh'));
      setConnectionRequired(false); setZones(result.zones); setAccount(result.account_name);
      setApprovalRequired(result.domain_access === 'approval_required');
      if (manual) setNotice(t('core.domain_setup.list_updated'));
      // Refreshing provider status must not erase edits or silently select a different domain.
      if (!zoneId) {
        const preferred = result.zones.find((candidate: PublishingZone) => data.media_host?.endsWith(`.${candidate.name}`))
          ?? result.zones.find((candidate: PublishingZone) => candidate.status === 'active' && candidate.type === 'full');
        if (preferred) selectZone(preferred.id, result.zones);
      }
    } catch (error) { setError(error instanceof Error ? error.message : t('core.domain_setup.load_failed')); }
    finally { setLoading(false); }
  }
  useEffect(() => {
    void load();
    const changed = () => { setZones([]); setZoneId(''); setApprovalRequired(false); void load(); };
    window.addEventListener('typeroll:publishing-connection-changed', changed);
    return () => window.removeEventListener('typeroll:publishing-connection-changed', changed);
  }, []);
  async function allowDomainAccess() {
    setAuthorizing(true); setError('');
    try {
      const response = await fetch('/api/orgs/publishing/cloudflare', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'start' }) });
      const result = await response.json();
      if (!response.ok || !result.authorization_url) throw new Error(result.error || t('core.domain_setup.approval_failed_retry'));
      window.location.assign(result.authorization_url);
    } catch (error) { setError(error instanceof Error ? error.message : t('core.domain_setup.approval_failed')); setAuthorizing(false); }
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    await onSetup({ revision: data.revision, zone_id: zoneId, media_subdomain: media, sites_subdomain: sites });
  }
  const differentMedia = Boolean(data.media_host && zone && `${media.trim().toLowerCase()}.${zone.name}` !== data.media_host);
  const mediaChangeBlocked = differentMedia && data.media_host_change_allowed !== true;
  return <div className="stack">
    <p>{t('core.domain_setup.intro')}</p>
    {error && <p role="alert">{error}</p>}
    {loading && <p role="status">{t('core.domain_setup.loading')}</p>}
    {!loading && notice && <p role="status">{notice}</p>}
    {approvalRequired && <div className="stack">
      <p>{t('core.domain_setup.allow_text', { account: account || t('core.domain_setup.your_account') })}</p>
      <div><button type="button" className="btn" disabled={busy || authorizing} onClick={() => void allowDomainAccess()}>{authorizing ? t('core.domain_setup.opening') : t('core.domain_setup.allow')}</button></div>
    </div>}
    {connectionRequired && <p>{t('core.domain_setup.connect_first')}</p>}
    {!loading && !error && !connectionRequired && !approvalRequired && !zones.length && <p>{t('core.domain_setup.none', { account: account || t('core.domain_setup.the_account') })}</p>}
    <form className="stack" onSubmit={submit}>
      <div className="field"><label htmlFor={selectId}>{t('core.domain_setup.domain_label')}</label>
      <div className="publishing-domain-picker"><select id={selectId} value={zoneId} onChange={event => selectZone(event.target.value)} disabled={busy || loading} style={{ minWidth: 0, width: '100%' }}>
        <option value="">{t('core.domain_setup.choose')}</option>
        {zones.map(value => <option key={value.id} value={value.id}>{value.status !== 'active' ? t('core.domain_setup.option_pending', { name: value.name }) : value.type !== 'full' ? t('core.domain_setup.option_external', { name: value.name }) : value.name}</option>)}
      </select>
      <button type="button" className="publishing-domain-refresh" aria-label={t('core.domain_setup.refresh')} title={t('core.domain_setup.refresh')} disabled={busy || loading} onClick={() => void load(true)}>
        <RefreshCw size={20} aria-hidden="true" className={loading ? 'publishing-domain-refresh__spinner' : undefined} />
      </button></div></div>
      {zone && <>
        <label className="field">{t('core.domain_setup.media_subdomain')}<input value={media} onChange={event => setMedia(event.target.value)} required maxLength={63} pattern={"[a-zA-Z0-9](?:[a-zA-Z0-9\\-]{0,61}[a-zA-Z0-9])?"} autoCapitalize="none" spellCheck={false} disabled={busy} /></label>
        <p className="muted">{rich(t('core.domain_setup.media_example'), { address: <strong>{media.trim().toLowerCase() || 'media'}.{zone.name}</strong> })}</p>
        <label className="field">{t('core.domain_setup.sites_subdomain')}<input value={sites} onChange={event => setSites(event.target.value)} required maxLength={63} pattern={"[a-zA-Z0-9](?:[a-zA-Z0-9\\-]{0,61}[a-zA-Z0-9])?"} autoCapitalize="none" spellCheck={false} disabled={busy} /></label>
        <p className="muted">{rich(t('core.domain_setup.sites_example'), { address: <strong>site-123.{sites.trim().toLowerCase() || 'sites'}.{zone.name}</strong> })}</p>
        {zone.status !== 'active' && <p>{t('core.domain_setup.activating')}</p>}
        {zone.type !== 'full' && <p>{t('core.domain_setup.external')}</p>}
        {differentMedia && !mediaChangeBlocked && <p>{t('core.domain_setup.replace_ok')}</p>}
        {mediaChangeBlocked && <p>{t('core.domain_setup.keep_media', { host: data.media_host ?? '' })}</p>}
      </>}
      <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
        <button type="submit" className="btn" disabled={busy || loading || approvalRequired || !zone || zone.status !== 'active' || zone.type !== 'full' || mediaChangeBlocked}>{busy ? t('core.domain_setup.configuring') : t('core.domain_setup.configure')}</button>

      </div>
      {feedback}
    </form>
  </div>;
}
