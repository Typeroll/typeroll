import { useEffect, useState } from 'react';

// One guided card for moving a published site to another Hosting Group.
// It shows the single next step and only the problems of the chosen target;
// every step that affects the published site asks for an explicit approval.

type Item = { code: string; message: string };
type Proof = { checked_at: string; ok: boolean; items: Array<{ id: string; ok: boolean; required: boolean; message: string }> };
type Migration = {
  id: string; state: string; mode: 'dns_switch' | 'zone_moves'; error: { code: string; message: string } | null;
  source: { website_host: string }; target: { hosting_group_id: string; project: string };
  copy: { unique: number; cursor: number };
  zone: { name: string; target_name_servers: string[]; plan: { digest: string; items: Array<{ action: string; record: { type: string; name: string; content: string; proxied?: boolean } }>; manual?: Array<{ item: string; reason: string }>; warnings: string[] } | null } | null;
  proof: Proof | null; warnings: string[]; leftovers: string[]; after_activation: string[];
};
type View = {
  migration: Migration | null; next_action: string; next_step: string; rollback_available?: boolean; cancel_available?: boolean; finish_available?: boolean;
  check?: { ready: boolean; mode: string | null; suggested_mode: string | null; blockers: Item[]; warnings: Item[]; steps: string[] };
};

class RequestError extends Error { constructor(message: string, public code?: string) { super(message); } }
async function call(url: string, body?: Record<string, unknown>): Promise<View> {
  const response = await fetch(url, { method: body ? 'POST' : 'GET', cache: 'no-store', headers: { 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const data = await response.json();
  if (!response.ok) throw new RequestError(data.error || 'The hosting migration could not continue.', data.code);
  return data;
}

const LIVE_STEP = new Set(['approve', 'rollback', 'cleanup', 'finish']);
const STATE_LABEL: Record<string, string> = {
  copying: 'Copying the live site', preparing: 'Preparing the new project', ready: 'Ready for your approval', armed: 'Waiting for the nameserver change',
  switching: 'Switching', validating: 'Proving who serves the site', live: 'Served by the new account', cleaning: 'Removing the old project',
  completed: 'Completed', attention: 'Needs attention', failed: 'Stopped', cancelled: 'Cancelled',
};

export function HostingMigrationCard({ siteId, targetGroupId, onClose }: { siteId: string; targetGroupId?: string; onClose?: () => void }) {
  const url = `/api/sites/${encodeURIComponent(siteId)}/publishing/hosting-migration`;
  const [view, setView] = useState<View | null>(null);
  const [mode, setMode] = useState<string>('');
  const [approved, setApproved] = useState(false);
  const [rollbackApproved, setRollbackApproved] = useState(false);
  const [acceptWindow, setAcceptWindow] = useState(false);
  const [acceptGap, setAcceptGap] = useState(false);
  const [acknowledged, setAcknowledged] = useState(false);
  const [finishApproved, setFinishApproved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);
  const query = targetGroupId ? `?hosting_group_id=${encodeURIComponent(targetGroupId)}${mode ? `&mode=${mode}` : ''}` : '';

  const load = () => call(`${url}${query}`).then(next => { setView(next); if (!mode && next.check?.mode) setMode(next.check.mode); }).catch(error => setMessage({ text: error.message, error: true }));
  useEffect(() => { void load(); }, [url, query]);
  // Steps that run in the background are re-read while they run; nothing polls while waiting for the owner.
  useEffect(() => {
    if (view?.next_action !== 'wait') return;
    const timer = setTimeout(() => { void load(); }, 15_000);
    return () => clearTimeout(timer);
  }, [view]);

  const act = async (action: string, extra: Record<string, unknown> = {}) => {
    setBusy(true); setMessage(null);
    try {
      const confirmed = action === 'finish' ? finishApproved : action === 'rollback' && view?.next_action !== 'rollback' ? rollbackApproved : approved;
      const next = await call(url, { action, ...extra, ...(LIVE_STEP.has(action) ? { confirm_live_domains: confirmed } : {}) });
      setView(next); setApproved(false); setRollbackApproved(false); setFinishApproved(false); setAcceptWindow(false); setAcceptGap(false); setAcknowledged(false);
    } catch (error) {
      setMessage({ text: error instanceof Error ? error.message : 'The step failed.', error: true });
      // A refused step can still have recorded something to show (for example the steps left for after activation).
      void call(`${url}${query}`).then(setView).catch(() => {});
    }
    finally { setBusy(false); }
  };

  if (!view) return message ? <p role="alert">{message.text}</p> : <p className="muted">Reading the hosting migration…</p>;
  const migration = view.migration, check = view.check;
  const open = migration && !['completed', 'cancelled'].includes(migration.state);
  const next = view.next_action;

  return <div className="card stack" aria-label="Hosting migration">
    <h3 style={{ fontSize: '1rem' }}>Move this site to another hosting account</h3>
    {migration && <p><strong>{STATE_LABEL[migration.state] ?? migration.state}</strong>{migration.state === 'copying' ? ` (${migration.copy.cursor}/${migration.copy.unique} files)` : ''}</p>}
    <p>{view.next_step}</p>
    {migration?.error && migration.state !== 'failed' && <p role="alert">{migration.error.message}</p>}

    {!open && check && <div className="stack">
      {check.blockers.length > 0 && <ul role="alert">{check.blockers.map(item => <li key={item.code + item.message}>{item.message}</li>)}</ul>}
      {check.warnings.map(item => <p key={item.code} className="muted">{item.message}</p>)}
      {check.suggested_mode && <label className="field">How the domain moves
        <select value={mode} onChange={event => setMode(event.currentTarget.value)}>
          <option value="dns_switch">The zone stays; Typeroll switches the website record</option>
          <option value="zone_moves">The zone moves to the new account with the site</option>
        </select></label>}
      {check.ready && <ol>{check.steps.map(step => <li key={step}>{step}</li>)}</ol>}
      {check.ready && <button className="btn" disabled={busy} onClick={() => act('start', { hosting_group_id: targetGroupId, mode })}>Start copying</button>}
    </div>}

    {open && next === 'create_zone' && <button className="btn" disabled={busy} onClick={() => act('create_zone')}>Create the zone in the new account</button>}
    {open && next === 'review_dns' && <button className="btn" disabled={busy} onClick={() => act('review_dns')}>Review the DNS records</button>}
    {open && next === 'apply_dns' && migration?.zone?.plan && <div className="stack">
      <table><thead><tr><th>Action</th><th>Record</th><th>Proxy</th></tr></thead><tbody>
        {migration.zone.plan.items.filter(item => item.action !== 'skip').map(item => <tr key={`${item.record.type}${item.record.name}${item.record.content}`}>
          <td>{item.action === 'switch' ? 'Moves to the new project' : 'Copied'}</td><td>{item.record.type} {item.record.name} → {item.record.content}</td><td>{item.record.proxied ? 'Proxied' : 'DNS only'}</td></tr>)}
      </tbody></table>
      {migration.zone.plan.warnings.map(warning => <p key={warning} className="muted">{warning}</p>)}
      {!!migration.zone.plan.manual?.length && <div className="stack">
        <p><strong>Not moved with the zone</strong>: set these up in the new account yourself.</p>
        <ul>{migration.zone.plan.manual.map(item => <li key={item.item}>{item.item}: {item.reason}</li>)}</ul>
        <label><input type="checkbox" checked={acknowledged} onChange={event => setAcknowledged(event.currentTarget.checked)} /> I will handle these myself in the new account.</label>
      </div>}
      <button className="btn" disabled={busy || (!!migration.zone.plan.manual?.length && !acknowledged)} onClick={() => act('apply_dns', { plan_digest: migration.zone!.plan!.digest, ...(acknowledged ? { acknowledge_manual_items: true } : {}) })}>Copy these records to the new zone</button>
    </div>}
    {open && next === 'expect_activation' && <div className="stack">
      <button className="btn" disabled={busy} onClick={() => act('expect_activation')}>I changed the nameservers</button>
    </div>}
    {open && LIVE_STEP.has(next) && <div className="stack">
      {next === 'approve' && migration?.mode === 'dns_switch' && <label><input type="checkbox" checked={acceptWindow} onChange={event => setAcceptWindow(event.currentTarget.checked)} /> I accept that {migration.source.website_host} may not answer for a short time while Cloudflare validates it for the new project.</label>}
      {next === 'approve' && migration?.mode === 'zone_moves' && migration.after_activation.length > 0 && <label><input type="checkbox" checked={acceptGap} onChange={event => setAcceptGap(event.currentTarget.checked)} /> I accept that {migration.source.website_host} may not answer between the zone’s activation and the steps Cloudflare refuses until then.</label>}
      <label><input type="checkbox" checked={approved} onChange={event => setApproved(event.currentTarget.checked)} /> I approve this change to the published site.</label>
      <button className="btn" disabled={busy || !approved || (next === 'approve' && migration?.mode === 'dns_switch' && !acceptWindow)}
        onClick={() => act(next, next === 'approve' ? { ...(acceptWindow ? { accept_validation_window: true } : {}), ...(acceptGap ? { accept_activation_gap: true } : {}) } : {})}>
        {next === 'approve' ? 'Approve the move' : next === 'cleanup' ? 'Remove the old project' : 'Roll back'}</button>
    </div>}
    {open && ['wait', 'check_activation', 'expect_activation'].includes(next) && migration?.mode === 'zone_moves' && ['armed', 'validating', 'attention'].includes(migration.state) &&
      <button className="btn btn-secondary" disabled={busy} onClick={() => act('check_activation')}>Check now</button>}
    {open && next === 'retry' && <button className="btn" disabled={busy} onClick={() => act('retry')}>Retry</button>}

    {migration?.proof && <details><summary>{migration.proof.ok ? 'Proven: the new account serves the site' : 'Not proven yet'}</summary>
      <ul>{migration.proof.items.map(item => <li key={item.id}>{item.ok ? '✓' : item.required ? '✗' : '·'} {item.message}</li>)}</ul></details>}
    {migration && migration.leftovers.length > 0 && <details><summary>Left in place</summary><ul>{migration.leftovers.map(item => <li key={item}>{item}</li>)}</ul></details>}

    <div className="row" style={{ gap: '0.5rem' }}>
      {open && view.rollback_available && next !== 'rollback' && migration!.state !== 'armed' && <>
        <label><input type="checkbox" checked={rollbackApproved} onChange={event => setRollbackApproved(event.currentTarget.checked)} /> Approve rollback</label>
        <button className="btn btn-secondary" disabled={busy || !rollbackApproved} onClick={() => act('rollback')}>Roll back</button></>}
      {open && migration!.state === 'armed' && <button className="btn btn-secondary" disabled={busy} onClick={() => act('rollback')}>Withdraw approval</button>}
      {open && view.finish_available && <>
        <label><input type="checkbox" checked={finishApproved} onChange={event => setFinishApproved(event.currentTarget.checked)} /> Keep the new account and end the migration without removing the old project</label>
        <button className="btn btn-secondary" disabled={busy || !finishApproved} onClick={() => act('finish')}>Finish</button></>}
      {open && view.cancel_available && <button className="btn btn-secondary" disabled={busy} onClick={() => act('cancel')}>Cancel migration</button>}
      {!open && onClose && <button className="btn btn-secondary" onClick={onClose}>Close</button>}
    </div>
    {message && <p role={message.error ? 'alert' : 'status'}>{message.text}</p>}
  </div>;
}
