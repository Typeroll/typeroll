import { useState } from 'react';
import { words } from '../i18n/model-words';
import { TRANSFER_ENGLISH } from '../i18n/shared/transfer';
import { transferFailureMessage, transferSections, type TransferInventory } from '../lib/site-transfer-form';
import { clientTranslator, type Labels } from '../i18n/client';
import english from '../i18n/catalogs/en/site.json' with { type: 'json' };
import './SiteMove.css';

// The page where an owner moves a site to another Organization, with its live
// domain when it has one (/app/sites/{siteId}/move). It reads the inventory,
// shows it in the page and proposes the transfer with exactly what was shown.
// A person who also runs the receiving Organization approves once, for both.

export interface ManagedOrganization { id: string; name: string; groups: Array<{ id: string; name: string }> }

export function SiteMoveProposal({ siteId, domain, organizations, labels }: { siteId: string; domain: string | null; organizations: ManagedOrganization[]; labels?: Labels }) {
  const t = clientTranslator(english, labels);
  const tw = words(TRANSFER_ENGLISH, labels);
  const url = `/api/sites/${encodeURIComponent(siteId)}/transfer`;
  const [target, setTarget] = useState('');
  const [moveDomain, setMoveDomain] = useState(Boolean(domain));
  const [submissions, setSubmissions] = useState('follow');
  const [inventory, setInventory] = useState<TransferInventory | null>(null);
  const [group, setGroup] = useState('');
  const [siteName, setSiteName] = useState('');
  const [approved, setApproved] = useState(false);
  const [forBoth, setForBoth] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const own = organizations.find(item => item.id === target.trim()) ?? null;
  // Anything changed after the inventory was read needs a new one.
  const change = <T,>(set: (value: T) => void) => (value: T) => { set(value); setInventory(null); setApproved(false); setForBoth(false); setError(''); };

  const read = async () => {
    setBusy(true); setError(''); setInventory(null);
    const query = new URLSearchParams({ target_organization_id: target.trim(), submissions, ...(moveDomain ? { move_domain: 'true' } : {}) });
    const response = await fetch(`${url}?${query}`, { cache: 'no-store', headers: { accept: 'application/json' } }).catch(() => null);
    const body = response ? await response.json().catch(() => null) : null;
    setBusy(false);
    if (!response?.ok) { setError(transferFailureMessage(response?.status ?? 0, body, tw)); return; }
    setInventory(body as TransferInventory);
    setGroup(own?.groups[0]?.id ?? '');
  };
  const propose = async () => {
    if (!inventory?.confirm) return;
    setBusy(true); setError('');
    const response = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ ...inventory.confirm.body, ...(forBoth ? { accept: true, hosting_group_id: group || 'default', ...(siteName.trim() ? { new_site_id: siteName.trim() } : {}) } : {}) }) }).catch(() => null);
    const body = response ? await response.json().catch(() => null) : null;
    const id = (body as { transfer?: { id?: string } } | null)?.transfer?.id;
    if (response?.ok && id) { window.location.assign(moveDomain ? `/app/settings/transfers/${encodeURIComponent(id)}` : `/app/settings/transfers?transfer=${encodeURIComponent(id)}`); return; }
    setBusy(false);
    setError(transferFailureMessage(response?.status ?? 0, body, tw));
  };

  return <div className="stack site-move" data-site-move-proposal>
    <section className="card stack" aria-label={t('site.move.what_moves')}>
      <label className="site-move__field">{t('site.move.receiving')}
        <input list="site-move-organizations" value={target} autoComplete="off" spellCheck={false} onChange={event => change(setTarget)(event.currentTarget.value)} placeholder={t('site.move.organization_id')} />
        <datalist id="site-move-organizations">{organizations.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</datalist>
      </label>
      {domain && <label className="site-move__confirm"><input type="checkbox" checked={moveDomain} onChange={event => change(setMoveDomain)(event.currentTarget.checked)} />
        <span>{t('site.move.move_domain', { domain })}</span></label>}
      <fieldset className="site-move__group">
        <legend>{t('site.move.submissions')}</legend>
        <label className="site-move__confirm"><input type="radio" name="submissions" checked={submissions === 'follow'} onChange={() => change(setSubmissions)('follow')} /><span>{t('site.move.submissions_follow')}</span></label>
        <label className="site-move__confirm"><input type="radio" name="submissions" checked={submissions === 'export_then_delete'} onChange={() => change(setSubmissions)('export_then_delete')} /><span>{t('site.move.submissions_export')}</span></label>
      </fieldset>
      {!inventory && <div className="site-move__actions"><button type="button" className="btn" disabled={busy || !target.trim()} onClick={read}>{busy ? t('site.common.reading') : t('site.move.show')}</button></div>}
    </section>

    {inventory && <section className="card stack" aria-label={t('site.move.review')}>
      <h2>{t('site.move.review')}</h2>
      {transferSections(inventory, tw).map(section => <div className="stack" key={section.heading}>
        <h3>{section.heading}</h3>
        <ul>{section.lines.map(line => <li key={line}>{line}</li>)}</ul>
      </div>)}
      {inventory.confirm && <>
        {own && moveDomain && <fieldset className="site-move__group">
          <legend>{t('site.move.also_run', { name: own.name })}</legend>
          <label className="site-move__confirm"><input type="checkbox" checked={forBoth} onChange={event => setForBoth(event.currentTarget.checked)} /><span>{t('site.move.accept_now', { name: own.name })}</span></label>
          {forBoth && <>
            <label className="site-move__field">{t('site.move.hosting_group')}
              <select value={group} onChange={event => setGroup(event.currentTarget.value)}>{own.groups.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
            <label className="site-move__field">{t('site.move.site_id')}
              <input value={siteName} autoComplete="off" spellCheck={false} placeholder={siteId} onChange={event => setSiteName(event.currentTarget.value)} /></label>
          </>}
        </fieldset>}
        <label className="site-move__confirm"><input type="checkbox" checked={approved} onChange={event => setApproved(event.currentTarget.checked)} /><span>{forBoth ? t('site.move.approve_both') : t('site.move.approve_owner')}</span></label>
        <div className="site-move__actions">
          <button type="button" className="btn" disabled={busy || !approved} onClick={propose}>{busy ? t('site.move.working') : forBoth ? t('site.move.approve_start') : t('site.move.send')}</button>
        </div>
      </>}
    </section>}
    {error && <p role="alert" className="site-move__error">{error}</p>}
  </div>;
}
