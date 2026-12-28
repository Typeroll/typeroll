import { useEffect, useMemo, useState } from 'react';
import english from '../i18n/catalogs/en/site.json' with { type: 'json' };
import { clientTranslator, type Labels } from '../i18n/client';
interface Route { route_id: string; alias: string; target: string; revision: string; enabled: boolean; last_receipt?: { status: string; reason?: string; delivery?: { status: string } } | null }
/** `labels`: the section's words in the person's interface language (labelsFor(language, 'site.email.')); English when left out. */
export default function InboundEmailSettings({ siteId, labels }: { siteId: string; labels?: Labels }) {
  const t = useMemo(() => clientTranslator(english, labels), [labels]);
  const [routes, setRoutes] = useState<Route[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const endpoint = `/api/sites/${encodeURIComponent(siteId)}/integrations/inbound-email`;
  useEffect(() => {
    let active = true;
    fetch(endpoint).then(async response => {
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? t('site.email.inbound.load_failed'));
      if (active) setRoutes(result.routes);
    }).catch(error => { if (active) setError(error.message); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [endpoint]);
  async function toggle(route: Route) {
    setBusy(true); setError(''); setMessage('');
    try {
      const response = await fetch(endpoint, { method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ route_id: route.route_id, revision: route.revision, enabled: !route.enabled }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? t('site.email.inbound.save_failed'));
      setRoutes(result.routes); setMessage(t('site.email.inbound.saved'));
    } catch (error) { setError(error instanceof Error ? error.message : t('site.email.inbound.save_failed')); }
    finally { setBusy(false); }
  }
  return <section style={{ marginTop: '2rem', overflowWrap: 'anywhere' }}>
    <h2>{t('site.email.inbound.heading')}</h2>
    <p>{t('site.email.inbound.intro')}</p>
    {error && <p role="alert">{error}</p>}
    {message && <p role="status">{message}</p>}
    {loading ? <p>{t('site.email.inbound.loading')}</p> : routes.length === 0 ?
      <p>{t('site.email.inbound.empty')}</p> : routes.map(route =>
        <div key={route.route_id} className="card" style={{ padding: '1rem', marginBottom: '1rem' }}>
          <p><strong>{route.alias}</strong> → {route.target}</p>
          <p>{t(route.enabled ? 'site.email.inbound.enabled' : 'site.email.inbound.disabled')}</p>
          {route.last_receipt && <p>{t('site.email.inbound.last_message', { status: route.last_receipt.delivery?.status ?? route.last_receipt.status })}
            {route.last_receipt.reason ? ` (${route.last_receipt.reason.replaceAll('_', ' ')})` : ''}.
            {['unknown', 'processing'].includes(route.last_receipt.status) && ` ${t('site.email.inbound.not_confirmed')}`}
          </p>}
          <button type="button" className="btn" disabled={busy} onClick={() => toggle(route)}>{t(route.enabled ? 'site.email.inbound.disable' : 'site.email.inbound.enable')}</button>
        </div>)}
    <p>{t('site.email.inbound.outro')}</p>
  </section>;
}
