import { useState } from 'react';
import { coreT, rich, type Labels } from './publishing-text';
export default function PublishingDomainOnboarding({ siteId, labels }: { siteId: string; labels?: Labels }) {
  const t = coreT(labels);
  const [zone, setZone] = useState(''), [result, setResult] = useState<any>(null), [busy, setBusy] = useState(false), [error, setError] = useState(''), [confirmed, setConfirmed] = useState(false);
  async function run(action: string) {
    setBusy(true); setError('');
    try {
      const response = await fetch('/api/orgs/publishing/domain-onboarding', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ site_id: siteId, zone_name: zone, action, plan_revision: result?.revision, confirm_inventory: confirmed }) });
      const body = await response.json(); if (!response.ok) throw new Error(body.error || t('core.domain_onboarding.failed'));
      setResult(body); setConfirmed(false); window.dispatchEvent(new Event('typeroll:site-domains-changed'));
    } catch (err) { setError(err instanceof Error ? err.message : t('core.domain_onboarding.failed')); }
    finally { setBusy(false); }
  }
  return <details>
    <summary>{t('core.domain_onboarding.summary')}</summary>
    <div className="stack" style={{ paddingBlock: '1rem' }}>
      <p>{t('core.domain_onboarding.intro')}</p>
      <label className="field">{t('core.domain_onboarding.zone_label')}<input value={zone} onChange={event => { setZone(event.target.value); setResult(null); setConfirmed(false); }} placeholder="example.com" autoCapitalize="none" spellCheck={false} /></label>
      {error && <p role="alert">{error}</p>}{result?.message && <p role="status">{result.message}</p>}
      {result?.zone && <p>{rich(t('core.domain_onboarding.zone_line', { status: result.zone.status }), { zone: <strong>{result.zone.name}</strong> })}<br />{t('core.domain_onboarding.nameservers', { servers: (result.zone.name_servers ?? []).join(', ') || t('core.domain_onboarding.waiting') })}</p>}
      {!result && <button type="button" className="btn" disabled={busy || !zone} onClick={() => void run('create_zone')}>{t('core.domain_onboarding.create')}</button>}
      {result?.next_action === 'scan_dns' && <button type="button" className="btn" disabled={busy} onClick={() => void run('scan_dns')}>{t('core.domain_onboarding.scan')}</button>}
      {(result?.next_action === 'review_dns' || result?.comparisons) && <button type="button" className="btn" disabled={busy} onClick={() => void run('review_dns')}>{t('core.domain_onboarding.review')}</button>}
      {result?.comparisons && <>
        <p>{result.warning}</p>
        <div role="region" aria-label={t('core.domain_onboarding.comparison')} tabIndex={0} style={{ overflowX: 'auto', maxWidth: '100%' }}><table>
          <thead><tr><th>{t('core.domain_onboarding.th_type')}</th><th>{t('core.domain_onboarding.th_name')}</th><th>{t('core.domain_onboarding.th_import')}</th><th>{t('core.domain_onboarding.th_current')}</th></tr></thead>
          <tbody>{result.comparisons.map((item: any, index: number) => <tr key={index}><td>{item.record.type}</td><td>{item.record.name}</td><td style={{ overflowWrap: 'anywhere' }}>{item.record.content}</td><td style={{ overflowWrap: 'anywhere' }}>{item.lookup === 'answered' ? JSON.stringify(item.current_public_answers) : item.lookup}</td></tr>)}</tbody>
        </table></div>
        {!result.comparisons.length && <p>{t('core.domain_onboarding.empty')}</p>}
        {!!result.conflicts?.length && <p role="alert">{t('core.domain_onboarding.conflicts')}</p>}
        <label><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} /> {t('core.domain_onboarding.confirm')}</label>
        <button type="button" className="btn" disabled={busy || !confirmed || !result.comparisons.length || !!result.conflicts?.length} onClick={() => void run('apply_dns')}>{t('core.domain_onboarding.apply')}</button>
      </>}
    </div>
  </details>;
}
