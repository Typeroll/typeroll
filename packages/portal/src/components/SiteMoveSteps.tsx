import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { firstSentence } from './PublishingCloudflareConnection';
import { transferFailureMessage, transferSections, type TransferInventory } from '../lib/site-transfer-form';
import { words } from '../i18n/model-words';
import { TRANSFER_ENGLISH } from '../i18n/shared/transfer';
import { formatLocale, orgTranslator, rich, useOrgWords, type Labels, type OrgTranslator } from './org-i18n';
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

const decider = (view: MoveView, t: OrgTranslator): string => view.decided_by === 'sender_owner' ? t('org.move.decider_sender_owner', { organization: view.transfer.source.organization_id })
  : view.decided_by === 'receiver_manager' ? t('org.move.decider_receiver_manager', { organization: view.transfer.target.organization_name }) : t('org.move.decider_either_manager');

type StepId = 'copy' | 'prepare' | 'approve_move' | 'move' | 'approve_switch' | 'prove' | 'hand_over' | 'publish';

/** The move as people read it, in their language, and which part is now. */
export function moveSteps(view: MoveView, t: OrgTranslator = orgTranslator()): { steps: string[]; now: number } {
  const migration = view.migration, zone = migration?.mode !== 'dns_switch';
  const ids: StepId[] = ['copy', ...(zone ? ['prepare', 'approve_move', 'move'] as const : ['approve_switch'] as const), 'prove', 'hand_over', 'publish'];
  const steps = ids.map(id => t(`org.move.step_${id}`));
  const at = (id: StepId) => ids.indexOf(id);
  const status = view.transfer.status;
  if (status === 'completed') return { steps, now: view.transfer.cleanup?.serving_released ? steps.length : at('publish') };
  if (status !== 'executing' || !migration) return { steps, now: status === 'executing' ? 0 : -1 };
  if (view.transfer.execution && view.transfer.execution.step !== 'move_domain') return { steps, now: at('hand_over') };
  switch (migration.state) {
    case 'copying': case 'failed': return { steps, now: 0 };
    case 'preparing': return { steps, now: zone ? at('prepare') : 0 };
    case 'ready': return { steps, now: zone && !migration.zone?.applied ? at('prepare') : zone ? at('approve_move') : at('approve_switch') };
    case 'armed': return { steps, now: at('move') };
    case 'proven': case 'handing_over': return { steps, now: at('hand_over') };
    default: return { steps, now: at('prove') };
  }
}

/** One plain sentence for where the move stands. The API's own text is under Details. */
export function moveSummary(view: MoveView, t: OrgTranslator = orgTranslator()): string {
  const { transfer, migration } = view, zone = migration?.zone, host = migration?.source.website_host ?? transfer.domain?.result?.website_host ?? t('org.move.the_domain');
  const domain = `${zone?.name}`, receiver = transfer.target.organization_name;
  if (transfer.status === 'pending') return view.check && !view.check.ready ? firstSentence(view.check.blockers[0]?.message ?? view.next_step)
    : transfer.direction === 'incoming' ? t('org.move.summary_choose') : t('org.move.summary_waiting_accept', { organization: receiver });
  if (transfer.status === 'completed') return transfer.cleanup?.serving_released ? t('org.move.summary_moved')
    : transfer.direction === 'incoming' ? t('org.move.summary_yours') : t('org.move.summary_waiting_publish', { organization: receiver });
  if (transfer.status !== 'executing') return t('org.move.summary_ended');
  if (transfer.cancel_requested) return t('org.move.summary_cancelling');
  if (transfer.execution && transfer.execution.step !== 'move_domain') return transfer.execution.waiting ? firstSentence(transfer.execution.waiting.message) : t('org.move.summary_handing_over');
  if (view.next_action === 'confirm_inventory') return t('org.move.summary_changed');
  if (migration?.error && ['failed', 'attention'].includes(migration.state)) return firstSentence(migration.error.message);
  switch (view.next_action) {
    case 'create_zone': return t('org.move.summary_create_zone', { domain });
    case 'review_dns': return t('org.move.summary_review_dns');
    case 'apply_dns': return t('org.move.summary_apply_dns');
    case 'approve': return migration?.mode === 'zone_moves' ? t('org.move.summary_approve_move', { domain }) : t('org.move.summary_approve_switch', { host });
    case 'expect_activation': return zone?.registrar?.registrar === 'cloudflare' ? t('org.move.summary_move_in_cloudflare', { domain }) : t('org.move.summary_change_nameservers', { domain });
    case 'check_activation': return t('org.move.summary_not_active', { domain });
    case 'hand_over': return t('org.move.summary_hand_over', { host });
    case 'wait': return migration?.state === 'copying' && migration.step === 'media' ? t('org.move.summary_copying_media', { checked: migration.media?.checked ?? 0 }) : migration?.state === 'copying' ? t('org.move.summary_copying', { done: migration.copy.cursor, total: migration.copy.unique })
      : migration?.state === 'armed' ? t('org.move.summary_checking_active', { domain }) : migration?.error?.code === 'edge_certificate_pending' ? t('org.move.summary_served') : t('org.move.summary_checking_serves', { host });
    default: return firstSentence(view.next_step);
  }
}

const Tick = ({ checked, onChange, children }: { checked: boolean; onChange: (value: boolean) => void; children: ReactNode }) =>
  <label className="site-move__confirm"><input type="checkbox" checked={checked} onChange={event => onChange(event.currentTarget.checked)} /><span>{children}</span></label>;

export function SiteMoveSteps({ orgId, transferId, labels }: { orgId: string; transferId: string; labels?: Labels | null }) {
  const { t, language, labels: wordLabels } = useOrgWords(labels);
  const tw = words(TRANSFER_ENGLISH, wordLabels);
  const date = (value: string) => new Date(value).toLocaleDateString(formatLocale(language), { dateStyle: 'medium' });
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
    if (!response?.ok) throw new Error(transferFailureMessage(response?.status ?? 0, data, tw));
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
    } catch (failure) { setError(failure instanceof Error ? failure.message : t('org.move.read_failed')); }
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
    catch (failure) { message = failure instanceof Error ? failure.message : t('org.move.step_failed'); }
    // A refused step can have recorded something to show.
    await load();
    setError(message); setBusy(false);
  };
  const step = (action: string, extra: Record<string, unknown> = {}) => act('/domain', { action, ...extra });

  if (!view) return <div className="site-move">{error ? <p role="alert" className="site-move__error">{error}</p> : <p className="muted">{t('org.move.reading')}</p>}</div>;
  const { transfer, migration } = view, next = view.next_action, plan = migration?.zone?.plan ?? null, items = plan?.manual ?? [], gaps = migration?.activation_gap ?? [], check = view.check, missing = plan?.missing?.length ?? 0;
  const { steps, now } = moveSteps(view, t);
  const moving = transfer.status === 'executing' && transfer.execution?.step === 'move_domain' && !transfer.cancel_requested;
  const button = (label: string, action: () => void, disabled = false) => <button type="button" className="btn" disabled={busy || disabled} onClick={action}>{busy ? t('org.move.working') : label}</button>;

  let primary: ReactNode = null;
  if (transfer.status === 'pending' && transfer.direction === 'incoming') {
    primary = <>
      {requirements && <>
        <label className="site-move__field">{t('org.transfers.hosting_group')}
          <select value={group} onChange={event => setGroup(event.currentTarget.value)}>{requirements.hosting_groups.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
        {!requirements.site_id_available && <label className="site-move__field">{t('org.move.site_id_here', { id: requirements.site_id })}
          <input value={siteName} autoComplete="off" spellCheck={false} onChange={event => setSiteName(event.currentTarget.value)} /></label>}
      </>}
      {check?.modes?.zone_moves && check.modes.dns_switch && check.media_hosts && <fieldset className="site-move__group">
        <legend>{t('org.move.what_moves_of', { domain: check.zone?.name ?? '' })}</legend>
        <label className="site-move__confirm"><input type="radio" name="domain-mode" checked={(mode || check.mode) === 'zone_moves'} disabled={busy} onChange={() => { setMode('zone_moves'); setApproved(false); }} /><span>{t('org.move.whole_domain', { hosts: check.media_hosts.hosts.join(', ') })}</span></label>
        <label className="site-move__confirm"><input type="radio" name="domain-mode" checked={(mode || check.mode) === 'dns_switch'} disabled={busy} onChange={() => { setMode('dns_switch'); setApproved(false); }} /><span>{t('org.move.only_host', { host: check.source?.website_host ?? '', hosts: check.media_hosts.hosts.join(', ') })}</span></label>
      </fieldset>}
      {check?.ready && check.warnings.filter(item => item.code === 'media_host_stays').map(item => <p key={item.code}>{item.message}</p>)}
      {view.check && !view.check.ready && <ul className="site-move__error">{view.check.blockers.map(item => <li key={item.code + item.message}>{item.message}</li>)}</ul>}
      {view.check?.ready && <Tick checked={approved} onChange={setApproved}>{t('org.move.accept_tick', { organization: transfer.target.organization_name })}</Tick>}
      <div className="site-move__actions">
        {view.check && !view.check.ready ? button(t('org.common.check_again'), () => { void load(); }) : button(t('org.move.accept_start'), () => { void act('/accept', { confirm_digest: transfer.digest, hosting_group_id: group || 'default', ...(siteName ? { new_site_id: siteName } : {}), ...(mode ? { domain_mode: mode } : {}) }); }, !approved || (!!mode && check?.mode !== mode))}
      </div>
    </>;
  } else if (transfer.status === 'completed' && transfer.direction === 'incoming' && transfer.target.site_id && !transfer.cleanup?.serving_released) {
    primary = <div className="site-move__actions"><a className="btn" href={`/app/sites/${encodeURIComponent(transfer.target.site_id)}`}>{t('org.transfers.open_site')}</a></div>;
  } else if (moving && next !== 'wait' && !view.you_decide && view.decided_by) {
    primary = <p className="muted" data-site-move-decider>{decider(view, t)}</p>;
  } else if (moving) {
    switch (next) {
      case 'create_zone': primary = button(t('org.move.add_domain'), () => { void step('create_zone'); }); break;
      case 'review_dns': primary = button(t('org.move.read_dns'), () => { void step('review_dns'); }); break;
      case 'apply_dns': primary = <>
        {missing > 0 && <p>{t('org.move.lacks_records', { count: missing })}</p>}
        {items.length > 0 && <><h3>{t('org.move.not_copied')}</h3><ul>{items.map(item => <li key={item.item}><strong>{item.item}</strong>. {item.reason}</li>)}</ul>
          <Tick checked={manual} onChange={setManual}>{t('org.move.take_care', { count: items.length })}</Tick></>}
        <div className="site-move__actions">{button(t('org.move.copy_records'), () => { void step('apply_dns', { plan_digest: plan!.digest, ...(manual ? { acknowledge_manual_items: true } : {}) }); }, items.length > 0 && !manual)}
          <button type="button" className="btn btn--secondary" disabled={busy} onClick={() => { void step('review_dns'); }}>{t('org.move.read_again')}</button></div>
      </>; break;
      case 'approve': {
        const switches = migration!.mode === 'dns_switch';
        primary = <>
          {switches && gaps.length > 0 && <><h3>{t('org.move.visitors_notice')}</h3><ul>{gaps.map(item => <li key={item.code}>{item.message}</li>)}</ul></>}
          {switches ? <Tick checked={gap} onChange={setGap}>{gaps.length > 0 && `${t('org.move.accept_this')} `}{t('org.move.may_be_unavailable', { host: migration!.source.website_host })}</Tick>
            : gaps.length > 0 && <><h3>{t('org.move.visitors_notice')}</h3><ul>{gaps.map(item => <li key={item.code}>{item.message}</li>)}</ul><Tick checked={gap} onChange={setGap}>{t('org.move.accept_this')}</Tick></>}
          {!switches && <p>{migration!.zone?.registrar?.registrar === 'cloudflare' ? t('org.move.locks') : t('org.move.locks_if', { domain: `${migration!.zone?.name}` })}</p>}
          <Tick checked={approved} onChange={setApproved}>{t('org.move.approve_live')}</Tick>
          <div className="site-move__actions">{button(switches ? t('org.move.step_approve_switch') : t('org.move.step_approve_move'), () => { void step('approve', { confirm_live_domains: true, ...(switches ? { accept_validation_window: gap } : {}), ...(gaps.length ? { accept_activation_gap: gap } : {}) }); }, !approved || ((switches || gaps.length > 0) && !gap))}</div>
        </>; break;
      }
      case 'expect_activation': {
        const zone = migration!.zone!;
        primary = <>
          {zone.registrar?.registrar === 'cloudflare' ? <ol>
            <li>{t('org.move.registrar_sender', { domain: zone.name })}</li>
            <li>{t('org.move.registrar_receiver')}</li>
            <li>{t('org.move.registrar_confirm')}</li>
          </ol> : <>
            <p>{t('org.move.set_nameservers')}</p><ul>{zone.target_name_servers.map(server => <li key={server}><code>{server}</code></li>)}</ul>
            <p className="muted">{t('org.move.registered_with_cloudflare', { domain: zone.name })}</p></>}
          <div className="site-move__actions">{button(zone.registrar?.registrar === 'cloudflare' ? t('org.move.move_accepted') : t('org.move.nameservers_changed'), () => { void step('expect_activation'); })}</div>
        </>; break;
      }
      case 'check_activation': primary = button(t('org.move.check_now'), () => { void step('check_activation'); }); break;
      case 'retry': primary = button(t('org.common.try_again'), () => { void step('retry'); }); break;
      case 'rollback': primary = <><Tick checked={approved} onChange={setApproved}>{t('org.move.approve_back')}</Tick>
        <div className="site-move__actions">{button(t('org.move.roll_back'), () => { void step('rollback', { confirm_live_domains: true }); }, !approved)}</div></>; break;
      case 'confirm_inventory': primary = <>
        {view.current_inventory && transferSections(view.current_inventory, tw).map(section => <div className="stack" key={section.heading}><h3>{section.heading}</h3><ul>{section.lines.map(line => <li key={line}>{line}</li>)}</ul></div>)}
        {view.current_inventory && !view.current_inventory.blockers.length && <><Tick checked={approved} onChange={setApproved}>{t('org.move.accept_for', { organization: transfer.target.organization_name })}</Tick>
          <div className="site-move__actions">{button(t('org.move.confirm'), () => { void step('confirm_inventory', { confirm_digest: view.current_inventory!.digest }); }, !approved)}</div></>}
      </>; break;
      case 'hand_over': primary = <>
        <p>{t('org.move.hand_over_note', { organization: transfer.source.organization_id })}</p>
        <Tick checked={approved} onChange={setApproved}>{t('org.move.approve_hand_over')}</Tick>
        <div className="site-move__actions">{button(t('org.move.step_hand_over'), () => { void step('hand_over', { confirm_live_domains: true }); }, !approved)}</div></>; break;
      default: primary = migration?.mode === 'zone_moves' && ['armed', 'validating'].includes(migration.state) ? <button type="button" className="btn btn--secondary" disabled={busy} onClick={() => { void step('check_activation'); }}>{t('org.move.check_now')}</button> : null;
    }
  } else if (transfer.status === 'executing' && !moving) {
    primary = <button type="button" className="btn btn--secondary" disabled={busy} onClick={() => { void act('/continue', {}); }}>{t('org.transfers.continue_now')}</button>;
  }

  const rollback = moving && view.rollback_available && next !== 'rollback' && view.your_roles?.sender_owner === true;
  const cancel = transfer.status === 'pending' || (transfer.status === 'executing' && transfer.cancellable);
  const inventory = transfer.inventory;
  return <div className="stack site-move" data-site-move={transfer.status} data-site-move-state={migration?.state ?? 'none'}>
    <section className="card stack" aria-label={t('org.move.now')}>
      <p aria-live="polite" data-site-move-summary><strong>{moveSummary(view, t)}</strong></p>
      {primary}
      {view.pending_zone_expires_at && moving && ['ready', 'armed'].includes(migration!.state) && <p className="muted">{t('org.move.zone_expires', { date: date(view.pending_zone_expires_at) })}</p>}
      {error && <p role="alert" className="site-move__error">{error}</p>}
    </section>

    {now >= 0 && <section className="card stack" aria-label={t('org.move.steps')}>
      <h2>{t('org.move.steps')}</h2>
      <ol className="site-move__steps">{steps.map((name, index) => <li key={name} data-step={index < now ? 'done' : index === now ? 'now' : 'later'} aria-current={index === now ? 'step' : undefined}><span aria-hidden="true">{index < now ? '✓' : index + 1}</span><span>{name}{index < now && <span className="site-move__hidden"> {t('org.move.done')}</span>}</span></li>)}</ol>
    </section>}

    {transfer.status === 'pending' && <section className="card stack" aria-label={t('org.move.what_moves')}><h2>{t('org.move.what_moves')}</h2>
      {transferSections(inventory, tw).map(section => <div className="stack" key={section.heading}><h3>{section.heading}</h3><ul>{section.lines.map(line => <li key={line}>{line}</li>)}</ul></div>)}</section>}

    {plan && moving && <section className="card stack" aria-label={t('org.move.dns_records')}><h2>{t('org.move.dns_records')}</h2>
      <ul className="site-move__records">{plan.items.filter(item => item.action !== 'skip').map(item => <li key={item.record.type + item.record.name + item.record.content}><strong>{item.record.type} {item.record.name}</strong><span>{item.record.content}</span><span className="muted">{item.action === 'switch' ? t('org.move.record_switched') : t('org.move.record_copied')}</span></li>)}</ul>
      {plan.warnings.map(warning => <p key={warning}>{warning}</p>)}</section>}

    {(rollback || cancel) && <details className="card"><summary>{t('org.move.stop_or_back')}</summary><div className="stack">
      {rollback && <><Tick checked={ending} onChange={setEnding}>{migration!.state === 'armed' ? t('org.move.withdraw_note') : t('org.move.roll_back_note')}</Tick>
        <div><button type="button" className="btn btn--secondary" disabled={busy || !ending} onClick={() => { void step('rollback', { confirm_live_domains: true }); }}>{migration!.state === 'armed' ? t('org.move.withdraw') : t('org.move.roll_back')}</button></div></>}
      {cancel && !(moving && !['copying', 'preparing', 'ready', 'armed', 'failed'].includes(migration?.state ?? 'copying')) && <>
        {!rollback && <Tick checked={ending} onChange={setEnding}>{moving || transfer.status === 'pending' ? t('org.move.end_note') : t('org.move.stop_hand_over_note')}</Tick>}
        <div><button type="button" className="btn btn--secondary" disabled={busy || !ending} onClick={() => { void act(transfer.status === 'pending' && transfer.direction === 'incoming' ? '/decline' : '/cancel', {}); }}>{transfer.status === 'pending' && transfer.direction === 'incoming' ? t('org.transfers.decline') : moving || transfer.status === 'pending' ? t('org.move.cancel_transfer') : t('org.move.stop_hand_over')}</button></div></>}
    </div></details>}

    <details className="card"><summary>{t('org.common.details')}</summary><div className="stack">
      <p>{view.next_step}</p>
      {migration?.error && <p><code>{migration.error.code}</code> {migration.error.message}</p>}
      {view.check?.ready && <ol>{view.check.steps.map(item => <li key={item}>{item}</li>)}</ol>}
      {[...(view.check?.warnings.map(item => item.message) ?? []), ...(migration?.warnings ?? [])].map(item => <p key={item}>{item}</p>)}
      {migration?.proof && <><h3>{migration.proof.ok ? t('org.move.proven') : t('org.move.not_proven')}</h3><ul>{migration.proof.items.map(item => <li key={item.id}>{item.ok ? '✓' : item.required ? '✗' : '·'} {item.message}</li>)}</ul></>}
      {migration?.leftovers.map(item => <p key={item}>{item}</p>)}
      {transfer.execution?.notes.map(item => <p key={item}>{item}</p>)}
      <p><a href={`/app/settings/transfers?transfer=${encodeURIComponent(transfer.id)}`}>{t('org.move.backup_checks')}</a></p>
      <p className="muted">{rich(t('org.move.transfer_id'), { id: <code>{transfer.id}</code> })}</p>
    </div></details>
  </div>;
}
