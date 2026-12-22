import { useState } from 'react';
import { transferFailureMessage, transferSections, type TransferInventory } from '../lib/site-transfer-form';
import './SiteMove.css';

// The page where an owner moves a site to another Organization, with its live
// domain when it has one (/app/sites/{siteId}/move). It reads the inventory,
// shows it in the page and proposes the transfer with exactly what was shown.
// A person who also runs the receiving Organization approves once, for both.

export interface ManagedOrganization { id: string; name: string; groups: Array<{ id: string; name: string }> }

export function SiteMoveProposal({ siteId, domain, organizations }: { siteId: string; domain: string | null; organizations: ManagedOrganization[] }) {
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
    if (!response?.ok) { setError(transferFailureMessage(response?.status ?? 0, body)); return; }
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
    setError(transferFailureMessage(response?.status ?? 0, body));
  };

  return <div className="stack site-move" data-site-move-proposal>
    <section className="card stack" aria-label="What moves">
      <label className="site-move__field">Receiving Organization
        <input list="site-move-organizations" value={target} autoComplete="off" spellCheck={false} onChange={event => change(setTarget)(event.currentTarget.value)} placeholder="Organization id" />
        <datalist id="site-move-organizations">{organizations.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</datalist>
      </label>
      {domain && <label className="site-move__confirm"><input type="checkbox" checked={moveDomain} onChange={event => change(setMoveDomain)(event.currentTarget.checked)} />
        <span>Move {domain} too, with no break for visitors where Cloudflare allows it</span></label>}
      <fieldset className="site-move__group">
        <legend>Existing form submissions</legend>
        <label className="site-move__confirm"><input type="radio" name="submissions" checked={submissions === 'follow'} onChange={() => change(setSubmissions)('follow')} /><span>Move with the site</span></label>
        <label className="site-move__confirm"><input type="radio" name="submissions" checked={submissions === 'export_then_delete'} onChange={() => change(setSubmissions)('export_then_delete')} /><span>Export for this Organization, then delete</span></label>
      </fieldset>
      {!inventory && <div className="site-move__actions"><button type="button" className="btn" disabled={busy || !target.trim()} onClick={read}>{busy ? 'Reading…' : 'Show what moves'}</button></div>}
    </section>

    {inventory && <section className="card stack" aria-label="Review">
      <h2>Review</h2>
      {transferSections(inventory).map(section => <div className="stack" key={section.heading}>
        <h3>{section.heading}</h3>
        <ul>{section.lines.map(line => <li key={line}>{line}</li>)}</ul>
      </div>)}
      {inventory.confirm && <>
        {own && moveDomain && <fieldset className="site-move__group">
          <legend>You also run {own.name}</legend>
          <label className="site-move__confirm"><input type="checkbox" checked={forBoth} onChange={event => setForBoth(event.currentTarget.checked)} /><span>Accept for {own.name} now</span></label>
          {forBoth && <>
            <label className="site-move__field">Hosting Group
              <select value={group} onChange={event => setGroup(event.currentTarget.value)}>{own.groups.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
            <label className="site-move__field">Site id there, if it must change
              <input value={siteName} autoComplete="off" spellCheck={false} placeholder={siteId} onChange={event => setSiteName(event.currentTarget.value)} /></label>
          </>}
        </fieldset>}
        <label className="site-move__confirm"><input type="checkbox" checked={approved} onChange={event => setApproved(event.currentTarget.checked)} /><span>{forBoth ? `I approve this for both Organizations.` : 'I approve this as an owner.'}</span></label>
        <div className="site-move__actions">
          <button type="button" className="btn" disabled={busy || !approved} onClick={propose}>{busy ? 'Working…' : forBoth ? 'Approve and start' : 'Send to the receiver'}</button>
        </div>
      </>}
    </section>}
    {error && <p role="alert" className="site-move__error">{error}</p>}
  </div>;
}
