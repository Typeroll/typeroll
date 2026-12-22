import { useEffect, useState, type ReactNode } from 'react';
import { firstSentence } from './PublishingCloudflareConnection';
import './HostingMigrationCard.css';

// One guided card for moving a published site to another Hosting Group, in the
// style of the publishing connection cards: one sentence, one button, and the
// technical text (API steps, codes, records, proofs) under a collapsed Details.
// Every step that affects the published site asks for an explicit approval.

type Item = { code: string; message: string };
type Proof = { checked_at: string; ok: boolean; items: Array<{ id: string; ok: boolean; required: boolean; message: string }> };
type Migration = {
  id: string; state: string; mode: 'dns_switch' | 'zone_moves'; error: { code: string; message: string } | null;
  source: { website_host: string }; target: { hosting_group_id: string; project: string };
  copy: { unique: number; cursor: number };
  zone: { name: string; target_name_servers: string[]; plan: { digest: string; items: Array<{ action: string; record: { type: string; name: string; content: string; proxied?: boolean } }>; manual?: Array<{ item: string; reason: string }>; warnings: string[]; missing?: string[] } | null } | null;
  proof: Proof | null; warnings: string[]; leftovers: string[]; after_activation: string[];
  activation_gap?: Array<{ code: string; message: string }>; transfer_id?: string | null;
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
/** The card's status: a few words, like the connection cards' status line. */
const STATE_LABEL: Record<string, string> = {
  copying: 'Copying the live site', preparing: 'Preparing the new project', ready: 'Ready for your approval', armed: 'Waiting for the nameserver change',
  switching: 'Switching', validating: 'Proving who serves the site', live: 'Served by the new account', cleaning: 'Removing the old project',
  completed: 'Completed', attention: 'Needs attention', failed: 'Stopped', cancelled: 'Cancelled',
};
const BUTTON_LABEL: Record<string, string> = {
  start: 'Start copying', create_zone: 'Create the zone', review_dns: 'Review the DNS records', apply_dns: 'Copy the records',
  expect_activation: 'I changed the nameservers', check_activation: 'Check now', approve: 'Approve the move', cleanup: 'Remove the old project',
  rollback: 'Roll back', retry: 'Retry',
};

/** One plain sentence for the next step. The API's own instruction, with tool names and parameters, stays under Details. */
function summary(view: View): string {
  const migration = view.migration, check = view.check;
  if (!migration || ['completed', 'cancelled'].includes(migration.state)) {
    if (migration?.state === 'completed') return 'The site is served by the new hosting account.';
    if (!check) return 'Choose another Hosting Group to move this site.';
    if (!check.ready) return firstSentence(check.blockers[0]?.message ?? view.next_step);
    return 'Typeroll copies the live site to the new account first; nothing changes for visitors until you approve the move.';
  }
  if (migration.error && ['failed', 'attention'].includes(migration.state)) return firstSentence(migration.error.message);
  const zone = migration.zone;
  switch (view.next_action) {
    case 'create_zone': return `The copy is verified; create ${zone?.name ?? 'the zone'} in the new account next, without changing anything for visitors.`;
    case 'review_dns': return 'Review the DNS records that will be copied to the new zone.';
    case 'apply_dns': return `Copy the ${zone?.plan?.items.filter(item => item.action !== 'skip').length ?? 0} reviewed records to the new zone.`;
    case 'expect_activation': return `At your registrar, set the nameservers of ${zone?.name ?? 'the domain'} to ${zone?.target_name_servers.join(' and ') || 'the ones Cloudflare shows for the new zone'}, then confirm here.`;
    case 'check_activation': return `${zone?.name ?? 'The zone'} is not active in the new account yet; check the nameservers at your registrar.`;
    case 'approve': return `The copy in the new account is ready; approve to move ${migration.source.website_host} to it.`;
    case 'cleanup': return 'The new account serves the site; remove the old project when you are satisfied.';
    default: return firstSentence(view.next_step);
  }
}

/** Shown instead of approving or rolling back to an owner without publish: both switch which account serves the live site. */
export const HOSTING_NO_PUBLISH_TEXT = 'Approving or rolling back the move switches which account serves the live site, which needs the publish permission. Ask someone who can publish this site.';

export function HostingMigrationCard({ siteId, targetGroupId, onClose, canPublish = true }: { siteId: string; targetGroupId?: string; onClose?: () => void; canPublish?: boolean }) {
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
      setMessage({ text: error instanceof Error ? firstSentence(error.message) : 'The step failed.', error: true });
      // A refused step can still have recorded something to show (for example the steps left for after activation).
      void call(`${url}${query}`).then(setView).catch(() => {});
    }
    finally { setBusy(false); }
  };

  if (!view) return message ? <p role="alert">{message.text}</p> : <p className="muted">Reading the hosting migration…</p>;
  const migration = view.migration, check = view.check;
  const open = Boolean(migration && !['completed', 'cancelled'].includes(migration.state));
  const next = view.next_action;
  const plan = migration?.zone?.plan ?? null;
  const manual = plan?.manual ?? [];
  const status = migration ? `${STATE_LABEL[migration.state] ?? migration.state}${migration.state === 'copying' ? ` · ${migration.copy.cursor}/${migration.copy.unique} files` : ''}` : check?.ready ? 'Ready to start' : 'Not ready';

  // A move to another Organization is decided by both of them, on the transfer's own page.
  if (open && migration!.transfer_id) return <div className="card stack hosting-migration" aria-label="Hosting migration" data-hosting-migration-state={migration!.state}>
    <h3>This site is moving to another Organization</h3>
    <p>Its domain moves with it. Publishing waits until the move is done.</p>
    <p><a className="btn" href={`/app/settings/transfers/${encodeURIComponent(migration!.transfer_id)}`}>Open the move</a></p>
  </div>;

  // The single primary action, with the confirmations it needs right above it.
  let primary: ReactNode = null;
  if (!open && check?.ready) primary = <button className="btn" disabled={busy} onClick={() => act('start', { hosting_group_id: targetGroupId, mode })}>{BUTTON_LABEL.start}</button>;
  else if (open && ['create_zone', 'review_dns', 'expect_activation', 'check_activation', 'retry'].includes(next)) {
    primary = <button className="btn" disabled={busy} onClick={() => act(next)}>{BUTTON_LABEL[next]}</button>;
  } else if (open && next === 'apply_dns' && plan) {
    primary = <>
      {!!plan.missing?.length && <p>The new zone lacks {plan.missing.length === 1 ? 'one record' : `${plan.missing.length} records`}. Mail and other services need them before the domain moves.</p>}
      {manual.length > 0 && <label className="hosting-migration__confirm"><input type="checkbox" checked={acknowledged} onChange={event => setAcknowledged(event.currentTarget.checked)} />
        <span>I will set up the {manual.length === 1 ? 'item' : `${manual.length} items`} that do not move with the zone myself (listed under Details).</span></label>}
      <button className="btn" disabled={busy || (manual.length > 0 && !acknowledged)} onClick={() => act('apply_dns', { plan_digest: plan.digest, ...(acknowledged ? { acknowledge_manual_items: true } : {}) })}>{BUTTON_LABEL.apply_dns}</button>
    </>;
  } else if (open && !canPublish && (next === 'approve' || next === 'rollback')) {
    primary = <p className="muted" role="note">{HOSTING_NO_PUBLISH_TEXT}</p>;
  } else if (open && LIVE_STEP.has(next)) {
    const needsWindow = next === 'approve' && migration?.mode === 'dns_switch';
    const offersGap = next === 'approve' && migration?.mode === 'zone_moves' && (migration.after_activation.length > 0 || Boolean(migration.activation_gap?.length));
    primary = <>
      {needsWindow && <label className="hosting-migration__confirm"><input type="checkbox" checked={acceptWindow} onChange={event => setAcceptWindow(event.currentTarget.checked)} />
        <span>I accept that {migration!.source.website_host} may not answer for a short time while Cloudflare validates it for the new project.</span></label>}
      {offersGap && <label className="hosting-migration__confirm"><input type="checkbox" checked={acceptGap} onChange={event => setAcceptGap(event.currentTarget.checked)} />
        <span>{migration!.activation_gap?.length ? <>I accept what visitors may notice right after the move: {migration!.activation_gap.map(item => item.message).join(' ')}</>
          : <>I accept that {migration!.source.website_host} may not answer between the zone’s activation and the steps Cloudflare refuses until then.</>}</span></label>}
      <label className="hosting-migration__confirm"><input type="checkbox" checked={approved} onChange={event => setApproved(event.currentTarget.checked)} /><span>I approve this change to the published site.</span></label>
      <button className="btn" disabled={busy || !approved || (needsWindow && !acceptWindow)}
        onClick={() => act(next, next === 'approve' ? { ...(acceptWindow ? { accept_validation_window: true } : {}), ...(acceptGap ? { accept_activation_gap: true } : {}) } : {})}>{BUTTON_LABEL[next]}</button>
    </>;
  } else if (open && next === 'wait' && migration?.mode === 'zone_moves' && ['armed', 'validating', 'attention'].includes(migration.state)) {
    primary = <button className="btn btn--secondary" disabled={busy} onClick={() => act('check_activation')}>{BUTTON_LABEL.check_activation}</button>;
  } else if (!open && onClose) primary = <button className="btn btn--secondary" onClick={onClose}>Close</button>;

  const rollback = canPublish && open && view.rollback_available && next !== 'rollback' && migration!.state !== 'armed';
  const withdraw = canPublish && open && migration!.state === 'armed';
  // Without publish the rollback is not offered; say so where it would be, unless the primary note already does.
  const rollbackNote = !canPublish && open && next !== 'approve' && next !== 'rollback' && (Boolean(view.rollback_available) || migration!.state === 'armed');
  const finish = open && view.finish_available;
  const cancel = open && view.cancel_available;
  const chooseMode = !open && Boolean(check?.suggested_mode);
  const closeAsOption = !open && check?.ready && onClose;
  const hasDetails = Boolean(view.next_step || migration?.error || check?.blockers.length || check?.warnings.length || check?.steps.length || migration?.warnings.length
    || plan || migration?.proof || migration?.leftovers.length || migration?.after_activation.length);

  return <div className="card stack hosting-migration" aria-label="Hosting migration" data-hosting-migration-state={migration?.state ?? (check?.ready ? 'ready_to_start' : 'blocked')}>
    <div className="hosting-migration__header">
      <h3>Move this site to another hosting account</h3>
      <p className="hosting-migration__status" aria-live="polite">{status}</p>
    </div>
    <p data-hosting-migration-summary>{summary(view)}</p>
    {primary && <div className="hosting-migration__action">{primary}</div>}
    {rollbackNote && <p className="muted" role="note">{HOSTING_NO_PUBLISH_TEXT}</p>}
    {message && <p role={message.error ? 'alert' : 'status'}>{message.text}</p>}

    {(rollback || withdraw || finish || cancel || chooseMode || closeAsOption) && <details className="hosting-migration__details" data-hosting-migration-options>
      <summary>Other options</summary>
      <div className="stack">
        {chooseMode && <label className="field">How the domain moves
          <select value={mode} onChange={event => setMode(event.currentTarget.value)}>
            <option value="dns_switch">The zone stays; Typeroll switches the website record</option>
            <option value="zone_moves">The zone moves to the new account with the site</option>
          </select></label>}
        {rollback && <div className="hosting-migration__option">
          <label className="hosting-migration__confirm"><input type="checkbox" checked={rollbackApproved} onChange={event => setRollbackApproved(event.currentTarget.checked)} /><span>Approve rollback to the previous account.</span></label>
          <button className="btn btn--secondary" disabled={busy || !rollbackApproved} onClick={() => act('rollback')}>Roll back</button>
        </div>}
        {withdraw && <div className="hosting-migration__option"><button className="btn btn--secondary" disabled={busy} onClick={() => act('rollback')}>Withdraw approval</button></div>}
        {finish && <div className="hosting-migration__option">
          <label className="hosting-migration__confirm"><input type="checkbox" checked={finishApproved} onChange={event => setFinishApproved(event.currentTarget.checked)} /><span>Keep the new account and end the migration without removing the old project.</span></label>
          <button className="btn btn--secondary" disabled={busy || !finishApproved} onClick={() => act('finish')}>Finish</button>
        </div>}
        {cancel && <div className="hosting-migration__option"><button className="btn btn--secondary" disabled={busy} onClick={() => act('cancel')}>Cancel migration</button></div>}
        {closeAsOption && <div className="hosting-migration__option"><button className="btn btn--secondary" onClick={onClose}>Close</button></div>}
      </div>
    </details>}

    {hasDetails && <details className="hosting-migration__details" data-hosting-migration-details>
      <summary>Details</summary>
      <div className="stack">
        {view.next_step && <p>{view.next_step}</p>}
        {migration?.error && <p><code>{migration.error.code}</code> {migration.error.message}</p>}
        {!open && !!check?.blockers.length && <ul>{check.blockers.map(item => <li key={item.code + item.message}><code>{item.code}</code> {item.message}</li>)}</ul>}
        {!open && check?.warnings.map(item => <p key={item.code}>{item.message}</p>)}
        {!open && check?.ready && <ol>{check.steps.map(step => <li key={step}>{step}</li>)}</ol>}
        {migration?.warnings.map(warning => <p key={warning}>{warning}</p>)}
        {plan && <>
          <table><thead><tr><th>Action</th><th>Record</th><th>Proxy</th></tr></thead><tbody>
            {plan.items.filter(item => item.action !== 'skip').map(item => <tr key={`${item.record.type}${item.record.name}${item.record.content}`}>
              <td>{item.action === 'switch' ? 'Moves to the new project' : 'Copied'}</td><td>{item.record.type} {item.record.name} → {item.record.content}</td><td>{item.record.proxied ? 'Proxied' : 'DNS only'}</td></tr>)}
          </tbody></table>
          {plan.warnings.map(warning => <p key={warning}>{warning}</p>)}
          {manual.length > 0 && <><p><strong>Not moved with the zone</strong>: set these up in the new account yourself.</p>
            <ul>{manual.map(item => <li key={item.item}>{item.item}: {item.reason}</li>)}</ul></>}
        </>}
        {!!migration?.after_activation.length && <><p><strong>After activation</strong></p><ul>{migration.after_activation.map(item => <li key={item}>{item}</li>)}</ul></>}
        {migration?.proof && <><p><strong>{migration.proof.ok ? 'Proven: the new account serves the site' : 'Not proven yet'}</strong></p>
          <ul>{migration.proof.items.map(item => <li key={item.id}>{item.ok ? '✓' : item.required ? '✗' : '·'} {item.message}</li>)}</ul></>}
        {!!migration?.leftovers.length && <><p><strong>Left in place</strong></p><ul>{migration.leftovers.map(item => <li key={item}>{item}</li>)}</ul></>}
      </div>
    </details>}
  </div>;
}
