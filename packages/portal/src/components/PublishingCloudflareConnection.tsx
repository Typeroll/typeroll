import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { ExternalLink } from 'lucide-react';
import CloudflarePermissionUpdate from './CloudflarePermissionUpdate';
import type { CloudflarePermissionReport } from '../lib/publishing/cloudflare-capabilities';
import type {
  CloudflareBlocker, CloudflareConnectionDiagnosis, CloudflareDiagnosisAccount, CloudflareDiagnosisAction,
} from '../lib/publishing/cloudflare-diagnosis';
import { cloudflareDiagnosisAt, cloudflarePrimaryReason, fallbackCloudflareDiagnosis, formatTime, sessionExpired } from './cloudflare-return';
import { coreT, ENGLISH, localeOf, type CoreT, type Labels } from './publishing-text';
import { AUTO_RECHECK_INTERVAL_MS } from './github-return';
import './PublishingCloudflareConnection.css';

export type CloudflareConnectionStatus = {
  status: 'connected' | 'disconnected' | string; revision: string;
  cloudflare: { account_id?: string; account_name: string } | null;
};

const API = '/api/orgs/publishing/cloudflare';
const FLOW_SIGN_IN = ['oauth_cancelled', 'state_expired', 'wrong_browser', 'session_expired'];

class CloudflareRequestError extends Error {
  constructor(message: string, public code?: string, public details?: { shared_with?: string[] }) { super(message); }
}
async function request(path: string, body: unknown, t: CoreT = ENGLISH) {
  const response = await fetch(`${API}${path}`, { method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new CloudflareRequestError(data.error || t('core.cloudflare.unreachable'), data.code, data.details);
  return data;
}
/** What a diagnosis names its fix (lib/publishing/cloudflare-diagnosis.ts). The labels stay English in the answer, where they also tell actions apart. */
const ACTION_LABELS = {
  'Connect Cloudflare': 'core.cloudflare.connect', 'Connect Cloudflare again': 'core.cloudflare.connect_again', 'Check again': 'core.cloudflare.check_again',
  'Try again': 'core.common.try_again', 'Reconnect Cloudflare': 'core.cloudflare.action.reconnect', 'How shared Cloudflare accounts work': 'core.cloudflare.action.how_shared_accounts_work',
  'What the publisher must change': 'core.cloudflare.action.publisher_must_change', 'Start Cloudflare sign-in again': 'core.cloudflare.action.start_sign_in_again',
} as const satisfies Record<string, Parameters<CoreT>[0]>;
/** An action's label in the person's language; one that names an account keeps the name, and an unknown label is shown as served. */
export function cloudflareActionLabel(label: string, t: CoreT): string {
  const key = (ACTION_LABELS as Record<string, Parameters<CoreT>[0] | undefined>)[label];
  if (key) return t(key);
  if (label.startsWith('Open members of ') && label.length > 16) return t('core.cloudflare.action.open_members', { name: accountWords(label.slice(16), t) });
  if (label.startsWith('Connect ') && label.endsWith(' again') && label.length > 14) return t('core.cloudflare.action.connect_account_again', { name: accountWords(label.slice(8, -6), t) });
  return label;
}
const accountWords = (name: string, t: CoreT) => (name === 'this Cloudflare account' ? t('core.cloudflare.action.this_account') : name);
type Choice = { id: string; name: string; shared_with?: string[] };

/** The first sentence of a reason: the card states one sentence; the full text is under Details. */
export function firstSentence(message: string): string {
  return message.split(/(?<=[.!?])\s+(?=[A-Z@“"])/)[0];
}

/** Every reason in full, collapsed, for support. Never the first thing a person reads. */
function Details({ blockers, t }: { blockers: Array<{ blocker: CloudflareBlocker; account: string | null }>; t: CoreT }) {
  if (!blockers.length) return null;
  return <details className="cloudflare-connection__details" data-cloudflare-details>
    <summary>{t('core.cloudflare.details')}</summary>
    <ul>{blockers.map(({ blocker, account }, index) => <li key={`${index}-${blocker.code}`} data-cloudflare-reason={blocker.code}>
      <code>{blocker.code}</code>{account ? ` · ${account}` : ''}
      <p>{blocker.message}</p>
      {blocker.action && blocker.action.url && blocker.action.kind === 'link' && <a href={blocker.action.url} target="_blank" rel="noopener noreferrer">{cloudflareActionLabel(blocker.action.label, t)}</a>}
      <a href={`https://typeroll.com/docs/guides/cloudflare-troubleshooting/#${blocker.code}`} target="_blank" rel="noopener noreferrer">{t('core.cloudflare.troubleshooting')}</a>
    </li>)}</ul>
  </details>;
}

/** The current time, renewed when an offered account choice closes, so every view of it changes together. */
export function useCloudflareClock(diagnosis: Pick<CloudflareConnectionDiagnosis, 'outcome' | 'selection_expires_at'> | undefined): [number, (value: number) => void] {
  const [now, setNow] = useState(() => Date.now());
  const expires = diagnosis?.outcome === 'choose' ? diagnosis.selection_expires_at : null;
  useEffect(() => {
    if (!expires) return;
    const remaining = Date.parse(expires) - Date.now();
    if (remaining <= 0) { setNow(Date.now()); return; }
    const timer = setTimeout(() => setNow(Date.now()), Math.min(remaining + 50, 2_147_000_000));
    return () => clearTimeout(timer);
  }, [expires]);
  return [now, setNow];
}

/**
 * The connection part of a Cloudflare card for one Hosting Group: the next step with its one primary action,
 * the account chooser when several accounts were authorized, and the steps of the connection.
 */
export default function PublishingCloudflareConnection({ groupId, connection, diagnosis: served, choices = [], available, apiKeys = false, returned, disabled, onRefresh, permissions, labels }: {
  /** The card's own words in the person's interface language; English when left out. */
  labels?: Labels;
  groupId: string; connection: CloudflareConnectionStatus; diagnosis?: CloudflareConnectionDiagnosis; choices?: Choice[];
  /** Optional permissions this installation requests and the connection lacks: one Approve update per Cloudflare account. */
  permissions?: CloudflarePermissionReport;
  available: boolean;
  /** The card around this one has the API key form, so a person can connect without Cloudflare sign-in. */
  apiKeys?: boolean;
  /** Value of ?cloudflare= when the person just came back from Cloudflare to this card. */
  returned: string | null;
  disabled?: boolean; onRefresh: () => Promise<unknown>;
}) {
  const t = coreT(labels);
  const clock = (iso: string | null) => formatTime(iso, localeOf(labels));
  const [busy, setBusy] = useState<'' | 'sign_in' | 'recheck' | 'select'>('');
  const [error, setError] = useState('');
  const [announcement, setAnnouncement] = useState('');
  const [checked, setChecked] = useState<CloudflareConnectionDiagnosis | null>(null);
  const [selected, setSelected] = useState('');
  // Joining an account other Organizations use needs a confirmation that names those this person administers.
  const [sharedConfirmed, setSharedConfirmed] = useState('');
  const [sharedByServer, setSharedByServer] = useState<{ accountId: string; names: string[] } | null>(null);
  const summaryRef = useRef<HTMLDivElement>(null);
  const focused = useRef(false);
  const connected = connection.status === 'connected' && Boolean(connection.cloudflare);
  // A diagnosis that disagrees with the connection state (for example right after a disconnect) is stale.
  const latest = checked && checked.revision === connection.revision && (!served || checked.checked_at >= served.checked_at) ? checked : served;
  const fresh = latest && (latest.outcome === 'unavailable' || connected === ['connected', 'needs_attention'].includes(latest.outcome));
  const base = fresh ? latest : fallbackCloudflareDiagnosis({ groupId, available, connection, choices }, t);
  const [now, setNow] = useCloudflareClock(base);
  const selectable = new Set(choices.map(choice => choice.id));
  const timed = cloudflareDiagnosisAt(base, now, false, t);
  // A choice the server no longer offers (it expired or was used elsewhere) must still leave a way forward.
  const diagnosis = timed.outcome === 'choose' && !timed.accounts.concat(choices.map(choice => ({ ...choice, usable: true, blockers: [] })))
    .some(account => account.usable && selectable.has(account.id)) ? cloudflareDiagnosisAt(timed, now, true, t) : timed;
  const sessionEnded = returned === 'session_expired' && !connected;
  const outcome = sessionEnded ? 'sign_in_required' : diagnosis.outcome;
  // Without Cloudflare sign-in the way in is the API key form in the same card, not a page for the operator.
  const keysInstead = outcome === 'unavailable' && !available && apiKeys && !connected;
  const expiredSession = sessionExpired(t);
  const primaryAction: CloudflareDiagnosisAction | null = sessionEnded ? expiredSession.action! : keysInstead ? null : diagnosis.primary_action;
  const primaryBlocker = sessionEnded ? expiredSession : cloudflarePrimaryReason(diagnosis, primaryAction);
  const unmatched = returned === 'state_expired' && !connected;
  const working = Boolean(disabled) || Boolean(busy);
  const offered: CloudflareDiagnosisAccount[] = diagnosis.accounts.length ? diagnosis.accounts : choices.map(choice => ({ ...choice, usable: true, blockers: [] }));
  const choosing = outcome === 'choose' && offered.some(account => account.usable && selectable.has(account.id));
  const usableChoices = offered.filter(account => account.usable && selectable.has(account.id));
  const summary = unmatched ? firstSentence(t('core.cloudflare.unmatched_return')) : keysInstead ? t('core.cloudflare.api_keys_instead') : primaryBlocker && (!connected || outcome === 'needs_attention' || diagnosis.blockers.includes(primaryBlocker)) ? firstSentence(primaryBlocker.message)
    // Connected, the card's status line names the account; the body adds nothing.
    : connected ? '' : outcome === 'sign_in_pending' ? t('core.cloudflare.summary.pending')
    : choosing ? (usableChoices.length === 1 ? t('core.cloudflare.summary.ready', { account: usableChoices[0].name }) : t('core.cloudflare.summary.choose'))
    : outcome === 'unavailable' ? t('core.cloudflare.summary.unavailable') : t('core.cloudflare.summary.default');
  const chosen = selected && usableChoices.some(account => account.id === selected) ? selected : usableChoices.length === 1 ? usableChoices[0].id : '';
  const expiresAt = clock(diagnosis.selection_expires_at);
  const chosenAccount = offered.find(account => account.id === chosen);
  const sharedWith = chosen ? (chosenAccount?.shared_with?.length ? chosenAccount.shared_with : choices.find(choice => choice.id === chosen)?.shared_with?.length
    ? choices.find(choice => choice.id === chosen)!.shared_with! : sharedByServer?.accountId === chosen ? sharedByServer.names : []) : [];
  const needsConfirmation = sharedWith.length > 0 && sharedConfirmed !== chosen;

  // Coming back from Cloudflare: move focus to the result in this card and announce it once.
  useEffect(() => {
    if (!returned || focused.current) return;
    focused.current = true;
    setAnnouncement(summary || t('core.cloudflare.connected_to', { account: connection.cloudflare?.account_name ?? 'Cloudflare' }));
    requestAnimationFrame(() => { summaryRef.current?.focus({ preventScroll: true }); summaryRef.current?.scrollIntoView({ block: 'center', behavior: 'instant' }); });
  }, [returned]);

  // After a fix made in Cloudflare (or by its administrator), check again when the person returns to this tab.
  const lastCheck = useRef<number | null>(null);
  useEffect(() => {
    const back = () => {
      if (document.visibilityState !== 'visible' || busy || !available || !diagnosis.recheck_available) return;
      if (outcome !== 'action_required' && outcome !== 'needs_attention') return;
      if (lastCheck.current !== null && Date.now() - lastCheck.current < AUTO_RECHECK_INTERVAL_MS) return;
      void recheck();
    };
    window.addEventListener('focus', back); document.addEventListener('visibilitychange', back);
    return () => { window.removeEventListener('focus', back); document.removeEventListener('visibilitychange', back); };
  });

  async function signIn() {
    setBusy('sign_in'); setError(''); setChecked(null);
    try {
      const result = await request('', { action: 'start', ...(groupId === 'default' ? {} : { hosting_group_id: groupId }) }, t);
      if (result.authorization_url) { window.location.assign(result.authorization_url); return; }
    } catch (failure) { setError(failure instanceof Error ? failure.message : t('core.cloudflare.open_failed')); }
    setBusy('');
  }
  async function recheck() {
    lastCheck.current = Date.now();
    setBusy('recheck'); setError('');
    try {
      const result = await request('/diagnosis', { action: 'recheck', hosting_group_id: groupId }, t);
      const next: CloudflareConnectionDiagnosis | undefined = result.diagnosis;
      // Refresh first, so a new choice and its accounts appear together.
      try { await onRefresh(); } finally { setChecked(next ?? null); setNow(Date.now()); }
      const nextReason = next ? cloudflarePrimaryReason(next, next.primary_action) : undefined;
      setAnnouncement(nextReason ? firstSentence(nextReason.message) : t('core.cloudflare.checked'));
    } catch (failure) { setError(failure instanceof Error ? failure.message : t('core.cloudflare.recheck_failed')); }
    finally { setBusy(''); }
  }
  async function select(accountId: string) {
    setBusy('select'); setError(''); setChecked(null);
    try {
      await request('', { action: 'select', account_id: accountId, ...(groupId === 'default' ? {} : { hosting_group_id: groupId }),
        ...(sharedWith.length && sharedConfirmed === accountId ? { confirm_shared_account: true } : {}) }, t);
      await onRefresh();
      setAnnouncement(t('core.cloudflare.connected_announcement'));
    } catch (failure) {
      if (failure instanceof CloudflareRequestError && failure.code === 'shared_account_confirmation_required') {
        // The choice stays open: ask for the confirmation, then the person selects again.
        setSharedByServer({ accountId, names: failure.details?.shared_with ?? [] }); setSharedConfirmed('');
        setAnnouncement(failure.message);
        return;
      }
      // The stored diagnosis explains the reason in the card; keep the server's sentence for screen readers too.
      setAnnouncement(failure instanceof Error ? failure.message : t('core.cloudflare.select_failed'));
      await onRefresh().catch(() => setError(t('core.cloudflare.select_failed_reload')));
    } finally { setBusy(''); }
  }
  function actionControl(action: CloudflareDiagnosisAction, primary = false): ReactNode {
    const className = primary ? 'btn' : 'btn btn--secondary';
    if ((action.kind === 'link' || action.kind === 'contact_publisher') && action.url) {
      return <a className={className} href={action.url} target="_blank" rel="noopener noreferrer">
        {cloudflareActionLabel(action.label, t)} <ExternalLink size={16} aria-hidden="true" /><span className="cloudflare-connection__visually-hidden"> {t('core.cloudflare.new_tab')}</span></a>;
    }
    const pending = (action.kind === 'retry' && busy === 'recheck') || (action.kind === 'sign_in' && busy === 'sign_in');
    return <button type="button" className={className} disabled={working || !available} onClick={() => void (action.kind === 'retry' ? recheck() : signIn())}>
      {pending ? (action.kind === 'retry' ? t('core.cloudflare.checking') : t('core.cloudflare.opening')) : cloudflareActionLabel(action.label, t)}</button>;
  }

  const details = [...(unmatched ? [{ blocker: { code: 'state_expired', who: 'you', message: t('core.cloudflare.unmatched_return') } as CloudflareBlocker, account: null }] : []),
    ...diagnosis.blockers.map(blocker => ({ blocker, account: null as string | null })),
    ...diagnosis.accounts.flatMap(account => connected && account.usable ? [] : account.blockers.map(blocker => ({ blocker, account: account.name as string | null })))];
  const action = unmatched && !primaryAction ? { kind: 'sign_in' as const, label: t('core.cloudflare.connect') } : primaryAction;

  return <div className="cloudflare-connection" data-hosting-group={groupId}>
    <div ref={summaryRef} tabIndex={-1} className="cloudflare-connection__next" data-outcome={outcome} aria-label={t('core.cloudflare.aria')}>
      {summary && <p data-cloudflare-summary>{summary}</p>}
      {connected && !available && outcome === 'connected' && <p className="muted" data-cloudflare-sign-in-note>{t('core.cloudflare.sign_in_not_offered')}</p>}
      {outcome === 'sign_in_pending' && diagnosis.sign_in_started_at && <p className="muted">{t('core.cloudflare.started_at', { time: clock(diagnosis.sign_in_started_at) })}</p>}
      {choosing && <form className="cloudflare-connection__choice" onSubmit={(event: FormEvent<HTMLFormElement>) => { event.preventDefault(); if (chosen && !needsConfirmation) void select(chosen); }}>
        <fieldset>
          <legend>{t('core.cloudflare.legend')}</legend>
          {expiresAt && <p className="muted" data-cloudflare-expiry>{t('core.cloudflare.choose_by', { time: expiresAt })}</p>}
          <ul className="cloudflare-connection__accounts" aria-label={t('core.cloudflare.accounts_aria')}>
            {offered.map(account => {
              const enabled = account.usable && selectable.has(account.id);
              return <li key={account.id} data-account={account.id} data-usable={enabled}>
                <label className="cloudflare-connection__account">
                  <input type="radio" name={`cloudflare-account-${groupId}`} value={account.id} disabled={!enabled || working} checked={chosen === account.id} onChange={() => setSelected(account.id)} />
                  <strong>{account.name}</strong>
                  {!enabled && <span className="muted">{account.blockers[0] ? firstSentence(account.blockers[0].message) : t('core.cloudflare.cannot')}</span>}
                </label>
              </li>;
            })}
          </ul>
        </fieldset>
        {sharedWith.length > 0 && <div className="cloudflare-connection__shared" data-cloudflare-shared role="group" aria-labelledby={`cloudflare-shared-${groupId}`}>
          <p id={`cloudflare-shared-${groupId}`}><strong>{t('core.cloudflare.also_used', { names: sharedWith.join(', ') })}</strong> {t('core.cloudflare.own_sites')}</p>
          <label className="cloudflare-connection__confirm">
            <input type="checkbox" checked={sharedConfirmed === chosen} disabled={working} onChange={event => setSharedConfirmed(event.currentTarget.checked ? chosen : '')} />
            {t('core.cloudflare.use_as_well', { account: chosenAccount?.name ?? t('core.cloudflare.this_account') })}
          </label>
        </div>}
        <div className="cloudflare-connection__actions">
          <button type="submit" className="btn" disabled={working || !chosen || needsConfirmation}>{busy === 'select' ? t('core.cloudflare.connecting')
            : chosen ? t('core.cloudflare.connect_named', { account: offered.find(account => account.id === chosen)?.name ?? t('core.cloudflare.selected_account') }) : t('core.cloudflare.select_prompt')}</button>
        </div>
      </form>}
      {action && !choosing && <div className="cloudflare-connection__actions">{actionControl(action, true)}</div>}
      {busy === 'recheck' && <p className="muted" role="status">{t('core.cloudflare.checking')}</p>}
      <p className="cloudflare-connection__visually-hidden" data-cloudflare-announcement aria-live="polite" aria-atomic="true">{announcement}</p>
      {error && <p role="alert" className="cloudflare-connection__error">{error}</p>}
      <Details blockers={details} t={t} />
    </div>

    {connected && available && permissions && <CloudflarePermissionUpdate groupId={groupId} report={permissions} disabled={working} labels={labels} />}
  </div>;
}
