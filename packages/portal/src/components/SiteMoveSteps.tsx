import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { firstSentence } from './PublishingCloudflareConnection';
import { transferFailureMessage, transferSections, type TransferInventory } from '../lib/site-transfer-form';
import './SiteMove.css';

// The page of a transfer that takes the live domain along
// (/app/settings/transfers/{id}): where it stands, the one next step and who
// decides it. Both Organizations use the same page. Steps that change what
// visitors meet name it and need a tick. Everything technical is under Details.

type Item = { code: string; message: string };
type Plan = { digest: string; warnings: string[]; missing?: string[]; manual?: Array<{ item: string; reason: string }>; items: Array<{ action: string; record: { type: string; name: string; content: string; proxied?: boolean } }> };
type Migration = {
  state: string; step?: string | null; mode: 'dns_switch' | 'zone_moves'; error: Item | null; warnings: string[]; leftovers: string[];
  source: { website_host: string }; copy: { unique: number; cursor: number }; media?: { checked: number } | null;
  zone: { name: string; target_name_servers: string[]; source_name_servers?: string[]; plan: Plan | null; applied: unknown; registrar?: { registrar: string } | null } | null;
  activation_gap?: Array<{ code: string; hosts: string[]; message: string }>;
  proof: { ok: boolean; items: Array<{ id: string; ok: boolean; required: boolean; message: string }> } | null;
};
export type MoveView = {
  migration: Migration | null; next_action: string; next_step: string; rollback_available?: boolean; pending_zone_expires_at?: string;
  decided_by: 'sender_owner' | 'receiver_manager' | 'either_manager' | null; you_decide: boolean; your_roles?: { sender_owner: boolean; receiver_manager: boolean };
  current_inventory?: TransferInventory;
  check?: { ready: boolean; mode: string | null; modes?: { zone_moves: boolean; dns_switch: boolean }; media_hosts?: { hosts: string[]; move: boolean }; zone?: { name: string } | null; source?: { website_host: string | null }; blockers: Item[]; warnings: Item[]; steps: string[] };
  transfer: { id: string; status: string; direction: 'incoming' | 'outgoing' | null; digest: string; inventory: TransferInventory; expires_at: string; close_reason?: string | null;
    source: { site_id: string; site_name: string; organization_id: string }; target: { organization_name: string; site_id: string | null };
    execution: { step: string; notes: string[]; waiting: { message: string } | null } | null; cancellable: boolean; cancel_requested: unknown;
    cleanup: { serving_released: unknown } | null; domain?: { result?: { website_host: string } | null } | null };
};
type Requirements = { site_id: string; site_id_available: boolean; suggested_site_id?: string; hosting_groups: Array<{ id: string; name: string }> };

const DECIDER: Record<string, (view: MoveView) => string> = {
  sender_owner: view => `An owner of ${view.transfer.source.organization_id} decides this step.`,
  receiver_manager: view => `An owner or administrator of ${view.transfer.target.organization_name} decides this step.`,
  either_manager: () => 'An owner or administrator of either Organization can continue.',
};

/** The move as people read it, and which part is now. */
export function moveSteps(view: MoveView): { steps: string[]; now: number } {
  const migration = view.migration, zone = migration?.mode !== 'dns_switch';
  const steps = ['Copy the live site', ...(zone ? ['Prepare the domain', 'Approve the move', 'Move the domain'] : ['Approve the switch']), 'Prove who serves it', 'Hand over the site', 'Publish once and clean up'];
  const at = (name: string) => steps.indexOf(name);
  const status = view.transfer.status;
  if (status === 'completed') return { steps, now: view.transfer.cleanup?.serving_released ? steps.length : at('Publish once and clean up') };
  if (status !== 'executing' || !migration) return { steps, now: status === 'executing' ? 0 : -1 };
  if (view.transfer.execution && view.transfer.execution.step !== 'move_domain') return { steps, now: at('Hand over the site') };
  switch (migration.state) {
    case 'copying': case 'failed': return { steps, now: 0 };
    case 'preparing': return { steps, now: zone ? at('Prepare the domain') : 0 };
    case 'ready': return { steps, now: zone && !migration.zone?.applied ? at('Prepare the domain') : zone ? at('Approve the move') : at('Approve the switch') };
    case 'armed': return { steps, now: at('Move the domain') };
    case 'proven': case 'handing_over': return { steps, now: at('Hand over the site') };
    default: return { steps, now: at('Prove who serves it') };
  }
}

/** One plain sentence for where the move stands. The API's own text is under Details. */
export function moveSummary(view: MoveView): string {
  const { transfer, migration } = view, zone = migration?.zone, host = migration?.source.website_host ?? transfer.domain?.result?.website_host ?? 'The domain';
  if (transfer.status === 'pending') return view.check && !view.check.ready ? firstSentence(view.check.blockers[0]?.message ?? view.next_step)
    : transfer.direction === 'incoming' ? 'Choose where the site will be hosted, then accept.' : `Waiting for ${transfer.target.organization_name} to accept.`;
  if (transfer.status === 'completed') return transfer.cleanup?.serving_released ? 'The site and its domain have moved.'
    : transfer.direction === 'incoming' ? 'The site is yours. Publish it once, so nothing depends on the sender any more.' : `Waiting for ${transfer.target.organization_name} to publish once. Then your old hosting is removed.`;
  if (transfer.status !== 'executing') return 'The transfer ended. The site and its domain stayed where they were.';
  if (transfer.cancel_requested) return 'Cancelling. The site goes back to the sender.';
  if (transfer.execution && transfer.execution.step !== 'move_domain') return transfer.execution.waiting ? firstSentence(transfer.execution.waiting.message) : 'The site is being handed over. Visitors notice nothing.';
  if (view.next_action === 'confirm_inventory') return 'The site changed since it was accepted. The receiver confirms what moves now.';
  if (migration?.error && ['failed', 'attention'].includes(migration.state)) return firstSentence(migration.error.message);
  switch (view.next_action) {
    case 'create_zone': return `Add ${zone?.name} to your Cloudflare account. It answers nobody until the domain moves.`;
    case 'review_dns': return 'Read which DNS records follow the domain.';
    case 'apply_dns': return 'Copy the DNS records to the new zone.';
    case 'approve': return migration?.mode === 'zone_moves' ? `Everything is ready. Approve moving ${zone?.name}.` : `The copy is ready. Approve switching ${host} to it.`;
    case 'expect_activation': return zone?.registrar?.registrar === 'cloudflare' ? `Move ${zone.name} in Cloudflare, then confirm here.` : `Change the nameservers of ${zone?.name}, then confirm here.`;
    case 'check_activation': return `${zone?.name} is not active in the new account yet. The old hosting still serves the site.`;
    case 'hand_over': return `${host} is served by the new account. Hand the site over when you are ready.`;
    case 'wait': return migration?.state === 'copying' && migration.step === 'media' ? `Copying images and files (${migration.media?.checked ?? 0} checked).` : migration?.state === 'copying' ? `Copying the live site (${migration.copy.cursor} of ${migration.copy.unique} files).`
      : migration?.state === 'armed' ? `Checking whether ${zone?.name} is active in the new account.` : migration?.error?.code === 'edge_certificate_pending' ? 'The site is served. Its other addresses wait for Cloudflare.' : `Checking who serves ${host}.`;
    default: return firstSentence(view.next_step);
  }
}

const date = (value: string) => new Date(value).toLocaleDateString('en-GB', { dateStyle: 'medium' });
const Tick = ({ checked, onChange, children }: { checked: boolean; onChange: (value: boolean) => void; children: ReactNode }) =>
  <label className="site-move__confirm"><input type="checkbox" checked={checked} onChange={event => onChange(event.currentTarget.checked)} /><span>{children}</span></label>;

export function SiteMoveSteps({ orgId, transferId }: { orgId: string; transferId: string }) {
  const base = `/api/orgs/${encodeURIComponent(orgId)}/site-transfers/${encodeURIComponent(transferId)}`;
  const [view, setView] = useState<MoveView | null>(null);
  const [requirements, setRequirements] = useState<Requirements | null>(null);
  const [group, setGroup] = useState('');
  const [siteName, setSiteName] = useState('');
  const [mode, setMode] = useState('');
  const [approved, setApproved] = useState(false);
  const [gap, setGap] = useState(false);
  const [manual, setManual] = useState(false);
  const [ending, setEnding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const request = useCallback(async (path: string, body?: Record<string, unknown>) => {
    const response = await fetch(`${base}${path}`, { method: body ? 'POST' : 'GET', cache: 'no-store', headers: { 'content-type': 'application/json', accept: 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) }).catch(() => null);
    const data = response ? await response.json().catch(() => null) : null;
    if (!response?.ok) throw new Error(transferFailureMessage(response?.status ?? 0, data));
    return data;
  }, [base]);
  const load = useCallback(async () => {
    try {
      const next = await request(`/domain${group ? `?${new URLSearchParams({ hosting_group_id: group, ...(siteName ? { new_site_id: siteName } : {}), ...(mode ? { domain_mode: mode } : {}) })}` : ''}`) as MoveView;
      setView(next);
      if (next.transfer.status === 'pending' && next.transfer.direction === 'incoming' && !group) {
        const found = (await request('') as { requirements?: Requirements }).requirements ?? null;
        setRequirements(found);
        if (found) { setGroup(found.hosting_groups[0]?.id ?? 'default'); if (!found.site_id_available) setSiteName(found.suggested_site_id ?? ''); }
      }
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'The move could not be read.'); }
  }, [request, group, siteName, mode]);
  useEffect(() => { void load(); }, [request, group, mode]);
  // Read again while Typeroll works by itself; nothing is polled while it waits for a person.
  const working = view?.next_action === 'wait' && view.transfer.status === 'executing';
  useEffect(() => {
    if (!working) return;
    const timer = setTimeout(() => { void load(); }, 10_000);
    return () => clearTimeout(timer);
  }, [view, working, load]);

  const act = async (path: string, body: Record<string, unknown>) => {
    setBusy(true); setError('');
    let message = '';
    try { await request(path, body); setApproved(false); setGap(false); setManual(false); setEnding(false); }
    catch (failure) { message = failure instanceof Error ? failure.message : 'The step failed.'; }
    // A refused step can have recorded something to show.
    await load();
    setError(message); setBusy(false);
  };
  const step = (action: string, extra: Record<string, unknown> = {}) => act('/domain', { action, ...extra });

  if (!view) return <div className="site-move">{error ? <p role="alert" className="site-move__error">{error}</p> : <p className="muted">Reading the move…</p>}</div>;
  const { transfer, migration } = view, next = view.next_action, plan = migration?.zone?.plan ?? null, items = plan?.manual ?? [], gaps = migration?.activation_gap ?? [], check = view.check, missing = plan?.missing?.length ?? 0;
  const { steps, now } = moveSteps(view);
  const moving = transfer.status === 'executing' && transfer.execution?.step === 'move_domain' && !transfer.cancel_requested;
  const button = (label: string, action: () => void, disabled = false) => <button type="button" className="btn" disabled={busy || disabled} onClick={action}>{busy ? 'Working…' : label}</button>;

  let primary: ReactNode = null;
  if (transfer.status === 'pending' && transfer.direction === 'incoming') {
    primary = <>
      {requirements && <>
        <label className="site-move__field">Hosting Group
          <select value={group} onChange={event => setGroup(event.currentTarget.value)}>{requirements.hosting_groups.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
        {!requirements.site_id_available && <label className="site-move__field">Site id here ({requirements.site_id} is taken)
          <input value={siteName} autoComplete="off" spellCheck={false} onChange={event => setSiteName(event.currentTarget.value)} /></label>}
      </>}
      {check?.modes?.zone_moves && check.modes.dns_switch && check.media_hosts && <fieldset className="site-move__group">
        <legend>What moves of {check.zone?.name}</legend>
        <label className="site-move__confirm"><input type="radio" name="domain-mode" checked={(mode || check.mode) === 'zone_moves'} disabled={busy} onChange={() => { setMode('zone_moves'); setApproved(false); }} /><span>The whole domain. {check.media_hosts.hosts.join(', ')} keeps working.</span></label>
        <label className="site-move__confirm"><input type="radio" name="domain-mode" checked={(mode || check.mode) === 'dns_switch'} disabled={busy} onChange={() => { setMode('dns_switch'); setApproved(false); }} /><span>Only {check.source?.website_host}. {check.media_hosts.hosts.join(', ')} stays with the sender.</span></label>
      </fieldset>}
      {check?.ready && check.warnings.filter(item => item.code === 'media_host_stays').map(item => <p key={item.code}>{item.message}</p>)}
      {view.check && !view.check.ready && <ul className="site-move__error">{view.check.blockers.map(item => <li key={item.code + item.message}>{item.message}</li>)}</ul>}
      {view.check?.ready && <Tick checked={approved} onChange={setApproved}>I have read what moves and accept it for {transfer.target.organization_name}.</Tick>}
      <div className="site-move__actions">
        {view.check && !view.check.ready ? button('Check again', () => { void load(); }) : button('Accept and start', () => { void act('/accept', { confirm_digest: transfer.digest, hosting_group_id: group || 'default', ...(siteName ? { new_site_id: siteName } : {}), ...(mode ? { domain_mode: mode } : {}) }); }, !approved || (!!mode && check?.mode !== mode))}
      </div>
    </>;
  } else if (transfer.status === 'completed' && transfer.direction === 'incoming' && transfer.target.site_id && !transfer.cleanup?.serving_released) {
    primary = <div className="site-move__actions"><a className="btn" href={`/app/sites/${encodeURIComponent(transfer.target.site_id)}`}>Open the site</a></div>;
  } else if (moving && next !== 'wait' && !view.you_decide && view.decided_by) {
    primary = <p className="muted" data-site-move-decider>{DECIDER[view.decided_by](view)}</p>;
  } else if (moving) {
    switch (next) {
      case 'create_zone': primary = button('Add the domain', () => { void step('create_zone'); }); break;
      case 'review_dns': primary = button('Read the DNS records', () => { void step('review_dns'); }); break;
      case 'apply_dns': primary = <>
        {missing > 0 && <p>The new zone lacks {missing === 1 ? 'one record' : `${missing} records`}. Mail and other services need them before the domain moves.</p>}
        {items.length > 0 && <><h3>Not copied: set up yourself</h3><ul>{items.map(item => <li key={item.item}><strong>{item.item}</strong>. {item.reason}</li>)}</ul>
          <Tick checked={manual} onChange={setManual}>I take care of {items.length === 1 ? 'this' : `these ${items.length}`}.</Tick></>}
        <div className="site-move__actions">{button('Copy the records', () => { void step('apply_dns', { plan_digest: plan!.digest, ...(manual ? { acknowledge_manual_items: true } : {}) }); }, items.length > 0 && !manual)}
          <button type="button" className="btn btn--secondary" disabled={busy} onClick={() => { void step('review_dns'); }}>Read again</button></div>
      </>; break;
      case 'approve': {
        const switches = migration!.mode === 'dns_switch';
        primary = <>
          {switches && gaps.length > 0 && <><h3>What visitors may notice</h3><ul>{gaps.map(item => <li key={item.code}>{item.message}</li>)}</ul></>}
          {switches ? <Tick checked={gap} onChange={setGap}>{gaps.length > 0 && 'I accept this. '}{migration!.source.website_host} may be unavailable for a short time while Cloudflare checks it. If it is not served in time, Typeroll switches back.</Tick>
            : gaps.length > 0 && <><h3>What visitors may notice</h3><ul>{gaps.map(item => <li key={item.code}>{item.message}</li>)}</ul><Tick checked={gap} onChange={setGap}>I accept this.</Tick></>}
          {!switches && <p>{migration!.zone?.registrar?.registrar === 'cloudflare' ? '' : `If ${migration!.zone?.name} is registered with Cloudflare: `}Cloudflare locks the domain for 30 days after a move. Treat this step as final.</p>}
          <Tick checked={approved} onChange={setApproved}>I approve this change to the live site.</Tick>
          <div className="site-move__actions">{button(switches ? 'Approve the switch' : 'Approve the move', () => { void step('approve', { confirm_live_domains: true, ...(switches ? { accept_validation_window: gap } : {}), ...(gaps.length ? { accept_activation_gap: gap } : {}) }); }, !approved || ((switches || gaps.length > 0) && !gap))}</div>
        </>; break;
      }
      case 'expect_activation': {
        const zone = migration!.zone!;
        primary = <>
          {zone.registrar?.registrar === 'cloudflare' ? <ol>
            <li>Sender: in Cloudflare, open Domain Registration → Manage domains → {zone.name} → Configuration and start the move to the receiver’s account.</li>
            <li>Receiver: accept it under Domain Registration → Manage domains within 5 days.</li>
            <li>Come back here and confirm.</li>
          </ol> : <>
            <p>At the registrar, set the nameservers to:</p><ul>{zone.target_name_servers.map(server => <li key={server}><code>{server}</code></li>)}</ul>
            <p className="muted">Is {zone.name} registered with Cloudflare? Then move it between the accounts under Domain Registration instead.</p></>}
          <div className="site-move__actions">{button(zone.registrar?.registrar === 'cloudflare' ? 'The move is accepted' : 'The nameservers are changed', () => { void step('expect_activation'); })}</div>
        </>; break;
      }
      case 'check_activation': primary = button('Check now', () => { void step('check_activation'); }); break;
      case 'retry': primary = button('Try again', () => { void step('retry'); }); break;
      case 'rollback': primary = <><Tick checked={approved} onChange={setApproved}>I approve moving the live site back.</Tick>
        <div className="site-move__actions">{button('Roll back', () => { void step('rollback', { confirm_live_domains: true }); }, !approved)}</div></>; break;
      case 'confirm_inventory': primary = <>
        {view.current_inventory && transferSections(view.current_inventory).map(section => <div className="stack" key={section.heading}><h3>{section.heading}</h3><ul>{section.lines.map(line => <li key={line}>{line}</li>)}</ul></div>)}
        {view.current_inventory && !view.current_inventory.blockers.length && <><Tick checked={approved} onChange={setApproved}>I accept this for {transfer.target.organization_name}.</Tick>
          <div className="site-move__actions">{button('Confirm', () => { void step('confirm_inventory', { confirm_digest: view.current_inventory!.digest }); }, !approved)}</div></>}
      </>; break;
      case 'hand_over': primary = <>
        <p>The site is backed up, copied and checked, then removed from {transfer.source.organization_id}. After that it cannot be undone.</p>
        <Tick checked={approved} onChange={setApproved}>I approve handing over the site.</Tick>
        <div className="site-move__actions">{button('Hand over the site', () => { void step('hand_over', { confirm_live_domains: true }); }, !approved)}</div></>; break;
      default: primary = migration?.mode === 'zone_moves' && ['armed', 'validating'].includes(migration.state) ? <button type="button" className="btn btn--secondary" disabled={busy} onClick={() => { void step('check_activation'); }}>Check now</button> : null;
    }
  } else if (transfer.status === 'executing' && !moving) {
    primary = <button type="button" className="btn btn--secondary" disabled={busy} onClick={() => { void act('/continue', {}); }}>Continue now</button>;
  }

  const rollback = moving && view.rollback_available && next !== 'rollback' && view.your_roles?.sender_owner === true;
  const cancel = transfer.status === 'pending' || (transfer.status === 'executing' && transfer.cancellable);
  const inventory = transfer.inventory;
  return <div className="stack site-move" data-site-move={transfer.status} data-site-move-state={migration?.state ?? 'none'}>
    <section className="card stack" aria-label="Now">
      <p aria-live="polite" data-site-move-summary><strong>{moveSummary(view)}</strong></p>
      {primary}
      {view.pending_zone_expires_at && moving && ['ready', 'armed'].includes(migration!.state) && <p className="muted">Cloudflare deletes the prepared zone on {date(view.pending_zone_expires_at)} if the domain has not moved.</p>}
      {error && <p role="alert" className="site-move__error">{error}</p>}
    </section>

    {now >= 0 && <section className="card stack" aria-label="Steps">
      <h2>Steps</h2>
      <ol className="site-move__steps">{steps.map((name, index) => <li key={name} data-step={index < now ? 'done' : index === now ? 'now' : 'later'} aria-current={index === now ? 'step' : undefined}><span aria-hidden="true">{index < now ? '✓' : index + 1}</span><span>{name}{index < now && <span className="site-move__hidden"> (done)</span>}</span></li>)}</ol>
    </section>}

    {transfer.status === 'pending' && <section className="card stack" aria-label="What moves"><h2>What moves</h2>
      {transferSections(inventory).map(section => <div className="stack" key={section.heading}><h3>{section.heading}</h3><ul>{section.lines.map(line => <li key={line}>{line}</li>)}</ul></div>)}</section>}

    {plan && moving && <section className="card stack" aria-label="DNS records"><h2>DNS records</h2>
      <ul className="site-move__records">{plan.items.filter(item => item.action !== 'skip').map(item => <li key={item.record.type + item.record.name + item.record.content}><strong>{item.record.type} {item.record.name}</strong><span>{item.record.content}</span><span className="muted">{item.action === 'switch' ? 'Points at the new hosting' : 'Copied unchanged'}</span></li>)}</ul>
      {plan.warnings.map(warning => <p key={warning}>{warning}</p>)}</section>}

    {(rollback || cancel) && <details className="card"><summary>Stop or go back</summary><div className="stack">
      {rollback && <><Tick checked={ending} onChange={setEnding}>{migration!.state === 'armed' ? 'Withdraw the approval. Visitors notice nothing.' : 'Move the live site back to the old hosting.'}</Tick>
        <div><button type="button" className="btn btn--secondary" disabled={busy || !ending} onClick={() => { void step('rollback', { confirm_live_domains: true }); }}>{migration!.state === 'armed' ? 'Withdraw' : 'Roll back'}</button></div></>}
      {cancel && !(moving && !['copying', 'preparing', 'ready', 'armed', 'failed'].includes(migration?.state ?? 'copying')) && <>
        {!rollback && <Tick checked={ending} onChange={setEnding}>{moving || transfer.status === 'pending' ? 'End this. The site and its domain stay with the sender.' : 'Stop the hand-over. The site goes back to the sender; the domain stays on the new hosting.'}</Tick>}
        <div><button type="button" className="btn btn--secondary" disabled={busy || !ending} onClick={() => { void act(transfer.status === 'pending' && transfer.direction === 'incoming' ? '/decline' : '/cancel', {}); }}>{transfer.status === 'pending' && transfer.direction === 'incoming' ? 'Decline' : moving || transfer.status === 'pending' ? 'Cancel the transfer' : 'Stop the hand-over'}</button></div></>}
    </div></details>}

    <details className="card"><summary>Details</summary><div className="stack">
      <p>{view.next_step}</p>
      {migration?.error && <p><code>{migration.error.code}</code> {migration.error.message}</p>}
      {view.check?.ready && <ol>{view.check.steps.map(item => <li key={item}>{item}</li>)}</ol>}
      {[...(view.check?.warnings.map(item => item.message) ?? []), ...(migration?.warnings ?? [])].map(item => <p key={item}>{item}</p>)}
      {migration?.proof && <><h3>{migration.proof.ok ? 'Proven' : 'Not proven yet'}</h3><ul>{migration.proof.items.map(item => <li key={item.id}>{item.ok ? '✓' : item.required ? '✗' : '·'} {item.message}</li>)}</ul></>}
      {migration?.leftovers.map(item => <p key={item}>{item}</p>)}
      {transfer.execution?.notes.map(item => <p key={item}>{item}</p>)}
      <p><a href={`/app/settings/transfers?transfer=${encodeURIComponent(transfer.id)}`}>Backup, checks and removal</a></p>
      <p className="muted">Transfer <code>{transfer.id}</code></p>
    </div></details>
  </div>;
}
