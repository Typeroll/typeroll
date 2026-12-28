import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { firstSentence } from './PublishingCloudflareConnection';
import { clientTranslator, type ClientTranslator, type Labels } from '../i18n/client';
import english from '../i18n/catalogs/en/core.json' with { type: 'json' };
import { richLabel } from './rich-label';
import './HostingMigrationCard.css';

type Translate = ClientTranslator<keyof typeof english>;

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
async function call(url: string, t: Translate, body?: Record<string, unknown>): Promise<View> {
  const response = await fetch(url, { method: body ? 'POST' : 'GET', cache: 'no-store', headers: { 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const data = await response.json();
  if (!response.ok) throw new RequestError(data.error || t('core.hosting.migration.error.continue'), data.code);
  return data;
}

const LIVE_STEP = new Set(['approve', 'rollback', 'cleanup', 'finish']);
/** The card's status: a few words, like the connection cards' status line. */
const STATES = ['copying', 'preparing', 'ready', 'armed', 'switching', 'validating', 'live', 'cleaning', 'completed', 'attention', 'failed', 'cancelled'] as const;
const stateLabel = (state: string, t: Translate): string => (STATES as readonly string[]).includes(state) ? t(`core.hosting.migration.state.${state as typeof STATES[number]}`) : state;
const BUTTONS = ['start', 'create_zone', 'review_dns', 'apply_dns', 'expect_activation', 'check_activation', 'approve', 'cleanup', 'rollback', 'retry'] as const;
type Button = typeof BUTTONS[number];
const buttonLabel = (action: string, t: Translate): string | undefined => (BUTTONS as readonly string[]).includes(action) ? t(`core.hosting.migration.button.${action as Button}`) : undefined;

/** One plain sentence for the next step. The API's own instruction, with tool names and parameters, stays under Details. */
function summary(view: View, t: Translate): string {
  const migration = view.migration, check = view.check;
  if (!migration || ['completed', 'cancelled'].includes(migration.state)) {
    if (migration?.state === 'completed') return t('core.hosting.migration.summary.completed');
    if (!check) return t('core.hosting.migration.summary.choose');
    if (!check.ready) return firstSentence(check.blockers[0]?.message ?? view.next_step);
    return t('core.hosting.migration.summary.start');
  }
  if (migration.error && ['failed', 'attention'].includes(migration.state)) return firstSentence(migration.error.message);
  const zone = migration.zone;
  switch (view.next_action) {
    case 'create_zone': return t('core.hosting.migration.summary.create_zone', { zone: zone?.name ?? t('core.hosting.migration.the_zone') });
    case 'review_dns': return t('core.hosting.migration.summary.review_dns');
    case 'apply_dns': return t('core.hosting.migration.summary.apply_dns', { count: zone?.plan?.items.filter(item => item.action !== 'skip').length ?? 0 });
    case 'expect_activation': return t('core.hosting.migration.summary.expect_activation', {
      zone: zone?.name ?? t('core.hosting.migration.the_domain'),
      servers: zone?.target_name_servers.reduce((first, last) => first ? t('core.hosting.migration.list_and', { first, last }) : last, '') || t('core.hosting.migration.shown_servers'),
    });
    case 'check_activation': return t('core.hosting.migration.summary.check_activation', { zone: zone?.name ?? t('core.hosting.migration.the_zone_start') });
    case 'approve': return t('core.hosting.migration.summary.approve', { host: migration.source.website_host });
    case 'cleanup': return t('core.hosting.migration.summary.cleanup');
    default: return firstSentence(view.next_step);
  }
}

/** Shown instead of approving or rolling back to an owner without publish: both switch which account serves the live site. The English of `core.hosting.migration.no_publish`. */
export const HOSTING_NO_PUBLISH_TEXT = 'Approving or rolling back the move switches which account serves the live site, which needs the publish permission. Ask someone who can publish this site.';

export function HostingMigrationCard({ siteId, targetGroupId, onClose, canPublish = true, labels }: {
  siteId: string; targetGroupId?: string; onClose?: () => void; canPublish?: boolean;
  /** The card's words in the person's language (coreLabels(language, 'hosting')); English without them. */
  labels?: Labels | null;
}) {
  const t = useMemo<Translate>(() => clientTranslator(english, labels), [labels]);
  const noPublish = t('core.hosting.migration.no_publish');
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

  const load = () => call(`${url}${query}`, t).then(next => { setView(next); if (!mode && next.check?.mode) setMode(next.check.mode); }).catch(error => setMessage({ text: error.message, error: true }));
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
      const next = await call(url, t, { action, ...extra, ...(LIVE_STEP.has(action) ? { confirm_live_domains: confirmed } : {}) });
      setView(next); setApproved(false); setRollbackApproved(false); setFinishApproved(false); setAcceptWindow(false); setAcceptGap(false); setAcknowledged(false);
    } catch (error) {
      setMessage({ text: error instanceof Error ? firstSentence(error.message) : t('core.hosting.migration.error.step'), error: true });
      // A refused step can still have recorded something to show (for example the steps left for after activation).
      void call(`${url}${query}`, t).then(setView).catch(() => {});
    }
    finally { setBusy(false); }
  };

  if (!view) return message ? <p role="alert">{message.text}</p> : <p className="muted">{t('core.hosting.migration.reading')}</p>;
  const migration = view.migration, check = view.check;
  const open = Boolean(migration && !['completed', 'cancelled'].includes(migration.state));
  const next = view.next_action;
  const plan = migration?.zone?.plan ?? null;
  const manual = plan?.manual ?? [];
  const status = migration ? migration.state === 'copying' ? t('core.hosting.migration.status.copying', { state: stateLabel(migration.state, t), done: migration.copy.cursor, total: migration.copy.unique }) : stateLabel(migration.state, t)
    : check?.ready ? t('core.hosting.migration.status.ready_to_start') : t('core.hosting.migration.status.not_ready');

  // A move to another Organization is decided by both of them, on the transfer's own page.
  if (open && migration!.transfer_id) return <div className="card stack hosting-migration" aria-label={t('core.hosting.migration.aria')} data-hosting-migration-state={migration!.state}>
    <h3>{t('core.hosting.migration.transfer.title')}</h3>
    <p>{t('core.hosting.migration.transfer.body')}</p>
    <p><a className="btn" href={`/app/settings/transfers/${encodeURIComponent(migration!.transfer_id)}`}>{t('core.hosting.migration.transfer.open')}</a></p>
  </div>;

  // The single primary action, with the confirmations it needs right above it.
  let primary: ReactNode = null;
  if (!open && check?.ready) primary = <button className="btn" disabled={busy} onClick={() => act('start', { hosting_group_id: targetGroupId, mode })}>{buttonLabel('start', t)}</button>;
  else if (open && ['create_zone', 'review_dns', 'expect_activation', 'check_activation', 'retry'].includes(next)) {
    primary = <button className="btn" disabled={busy} onClick={() => act(next)}>{buttonLabel(next, t)}</button>;
  } else if (open && next === 'apply_dns' && plan) {
    primary = <>
      {!!plan.missing?.length && <p>{t('core.hosting.migration.missing', { count: plan.missing.length })}</p>}
      {manual.length > 0 && <label className="hosting-migration__confirm"><input type="checkbox" checked={acknowledged} onChange={event => setAcknowledged(event.currentTarget.checked)} />
        <span>{t('core.hosting.migration.manual', { count: manual.length })}</span></label>}
      <button className="btn" disabled={busy || (manual.length > 0 && !acknowledged)} onClick={() => act('apply_dns', { plan_digest: plan.digest, ...(acknowledged ? { acknowledge_manual_items: true } : {}) })}>{buttonLabel('apply_dns', t)}</button>
    </>;
  } else if (open && !canPublish && (next === 'approve' || next === 'rollback')) {
    primary = <p className="muted" role="note">{noPublish}</p>;
  } else if (open && LIVE_STEP.has(next)) {
    const needsWindow = next === 'approve' && migration?.mode === 'dns_switch';
    const offersGap = next === 'approve' && migration?.mode === 'zone_moves' && (migration.after_activation.length > 0 || Boolean(migration.activation_gap?.length));
    primary = <>
      {needsWindow && <label className="hosting-migration__confirm"><input type="checkbox" checked={acceptWindow} onChange={event => setAcceptWindow(event.currentTarget.checked)} />
        <span>{t('core.hosting.migration.accept_window', { host: migration!.source.website_host })}</span></label>}
      {offersGap && <label className="hosting-migration__confirm"><input type="checkbox" checked={acceptGap} onChange={event => setAcceptGap(event.currentTarget.checked)} />
        <span>{migration!.activation_gap?.length ? t('core.hosting.migration.accept_notice', { notes: migration!.activation_gap.map(item => item.message).join(' ') })
          : t('core.hosting.migration.accept_gap', { host: migration!.source.website_host })}</span></label>}
      <label className="hosting-migration__confirm"><input type="checkbox" checked={approved} onChange={event => setApproved(event.currentTarget.checked)} /><span>{t('core.hosting.migration.approve_change')}</span></label>
      <button className="btn" disabled={busy || !approved || (needsWindow && !acceptWindow)}
        onClick={() => act(next, next === 'approve' ? { ...(acceptWindow ? { accept_validation_window: true } : {}), ...(acceptGap ? { accept_activation_gap: true } : {}) } : {})}>{buttonLabel(next, t)}</button>
    </>;
  } else if (open && next === 'wait' && migration?.mode === 'zone_moves' && ['armed', 'validating', 'attention'].includes(migration.state)) {
    primary = <button className="btn btn--secondary" disabled={busy} onClick={() => act('check_activation')}>{buttonLabel('check_activation', t)}</button>;
  } else if (!open && onClose) primary = <button className="btn btn--secondary" onClick={onClose}>{t('core.common.close')}</button>;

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

  return <div className="card stack hosting-migration" aria-label={t('core.hosting.migration.aria')} data-hosting-migration-state={migration?.state ?? (check?.ready ? 'ready_to_start' : 'blocked')}>
    <div className="hosting-migration__header">
      <h3>{t('core.hosting.migration.title')}</h3>
      <p className="hosting-migration__status" aria-live="polite">{status}</p>
    </div>
    <p data-hosting-migration-summary>{summary(view, t)}</p>
    {primary && <div className="hosting-migration__action">{primary}</div>}
    {rollbackNote && <p className="muted" role="note">{noPublish}</p>}
    {message && <p role={message.error ? 'alert' : 'status'}>{message.text}</p>}

    {(rollback || withdraw || finish || cancel || chooseMode || closeAsOption) && <details className="hosting-migration__details" data-hosting-migration-options>
      <summary>{t('core.hosting.migration.options')}</summary>
      <div className="stack">
        {chooseMode && <label className="field">{t('core.hosting.migration.mode.label')}
          <select value={mode} onChange={event => setMode(event.currentTarget.value)}>
            <option value="dns_switch">{t('core.hosting.migration.mode.dns_switch')}</option>
            <option value="zone_moves">{t('core.hosting.migration.mode.zone_moves')}</option>
          </select></label>}
        {rollback && <div className="hosting-migration__option">
          <label className="hosting-migration__confirm"><input type="checkbox" checked={rollbackApproved} onChange={event => setRollbackApproved(event.currentTarget.checked)} /><span>{t('core.hosting.migration.rollback.approve')}</span></label>
          <button className="btn btn--secondary" disabled={busy || !rollbackApproved} onClick={() => act('rollback')}>{t('core.hosting.migration.button.rollback')}</button>
        </div>}
        {withdraw && <div className="hosting-migration__option"><button className="btn btn--secondary" disabled={busy} onClick={() => act('rollback')}>{t('core.hosting.migration.withdraw')}</button></div>}
        {finish && <div className="hosting-migration__option">
          <label className="hosting-migration__confirm"><input type="checkbox" checked={finishApproved} onChange={event => setFinishApproved(event.currentTarget.checked)} /><span>{t('core.hosting.migration.finish.keep')}</span></label>
          <button className="btn btn--secondary" disabled={busy || !finishApproved} onClick={() => act('finish')}>{t('core.hosting.migration.finish')}</button>
        </div>}
        {cancel && <div className="hosting-migration__option"><button className="btn btn--secondary" disabled={busy} onClick={() => act('cancel')}>{t('core.hosting.migration.cancel')}</button></div>}
        {closeAsOption && <div className="hosting-migration__option"><button className="btn btn--secondary" onClick={onClose}>{t('core.common.close')}</button></div>}
      </div>
    </details>}

    {hasDetails && <details className="hosting-migration__details" data-hosting-migration-details>
      <summary>{t('core.hosting.migration.details')}</summary>
      <div className="stack">
        {view.next_step && <p>{view.next_step}</p>}
        {migration?.error && <p><code>{migration.error.code}</code> {migration.error.message}</p>}
        {!open && !!check?.blockers.length && <ul>{check.blockers.map(item => <li key={item.code + item.message}><code>{item.code}</code> {item.message}</li>)}</ul>}
        {!open && check?.warnings.map(item => <p key={item.code}>{item.message}</p>)}
        {!open && check?.ready && <ol>{check.steps.map(step => <li key={step}>{step}</li>)}</ol>}
        {migration?.warnings.map(warning => <p key={warning}>{warning}</p>)}
        {plan && <>
          <table><thead><tr><th>{t('core.hosting.migration.table.action')}</th><th>{t('core.hosting.migration.table.record')}</th><th>{t('core.hosting.migration.table.proxy')}</th></tr></thead><tbody>
            {plan.items.filter(item => item.action !== 'skip').map(item => <tr key={`${item.record.type}${item.record.name}${item.record.content}`}>
              <td>{item.action === 'switch' ? t('core.hosting.migration.moves') : t('core.hosting.migration.copied')}</td><td>{item.record.type} {item.record.name} → {item.record.content}</td><td>{item.record.proxied ? t('core.hosting.migration.proxied') : t('core.hosting.migration.dns_only')}</td></tr>)}
          </tbody></table>
          {plan.warnings.map(warning => <p key={warning}>{warning}</p>)}
          {manual.length > 0 && <><p>{richLabel(t('core.hosting.migration.not_moved'))}</p>
            <ul>{manual.map(item => <li key={item.item}>{item.item}: {item.reason}</li>)}</ul></>}
        </>}
        {!!migration?.after_activation.length && <><p><strong>{t('core.hosting.migration.after_activation')}</strong></p><ul>{migration.after_activation.map(item => <li key={item}>{item}</li>)}</ul></>}
        {migration?.proof && <><p><strong>{migration.proof.ok ? t('core.hosting.migration.proven') : t('core.hosting.migration.not_proven')}</strong></p>
          <ul>{migration.proof.items.map(item => <li key={item.id}>{item.ok ? '✓' : item.required ? '✗' : '·'} {item.message}</li>)}</ul></>}
        {!!migration?.leftovers.length && <><p><strong>{t('core.hosting.migration.left')}</strong></p><ul>{migration.leftovers.map(item => <li key={item}>{item}</li>)}</ul></>}
      </div>
    </details>}
  </div>;
}
