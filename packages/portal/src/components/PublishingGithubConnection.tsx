import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ExternalLink } from 'lucide-react';
import PublishingCard, { type PublishingState } from './PublishingCard';
import PublishingGithubPermissions from './PublishingGithubPermissions';
import ConnectionMenu from './ConnectionMenu';
import type { GithubBlocker, GithubConnectionDiagnosis, GithubDiagnosisAction } from '../lib/publishing/github-diagnosis';
import { githubRepositoryAccessOptions, localizedRepositoryAccessOptions, type GithubRepositoryAccessMode } from '../lib/publishing/github-access-guide';
import { detailReasons, freshReturn, headlineReason, offerInstalledSignIn, shouldAutoRecheck, switchQuestion, type GithubAttempt } from './github-return';
import './PublishingGithubConnection.css';
import { coreT } from './publishing-text';
import { marked, useOrgWords, type OrgKey, type OrgTranslator } from './org-i18n';

export type GithubConnectionStatus = {
  status: 'connected' | 'disconnected'; revision: string;
  github: { owner: string; account_type?: 'Organization' | 'User'; repository_creation_state?: 'ready' | 'reconnect_required'; installation_id?: string } | null;
};
export type GithubPublishingData = {
  github: GithubConnectionStatus;
  github_setup: { available: boolean; app_configured?: boolean; encryption_available?: boolean; app_slug?: string | null; install_url: string | null };
  github_choices?: Array<{ owner: string; installation_id: string; account_type?: 'Organization' | 'User'; account_change?: { from_account_id: string; from_owner: string; dependent_sites?: number } }>;
  github_diagnosis?: GithubConnectionDiagnosis;
  github_attempt?: GithubAttempt;
  /** The active organization, which an account would connect to. Absent on older servers. */
  github_organization?: { id: string; name: string | null };
};

const API = '/api/orgs/publishing/github';
const HELP = 'https://typeroll.com/docs/guides/github-troubleshooting/';
const CONNECT: GithubDiagnosisAction = { kind: 'install', label: 'Connect GitHub' };
const TRY_AGAIN: GithubDiagnosisAction = { kind: 'install', label: 'Try again' };
const CONTINUE: GithubDiagnosisAction = { kind: 'sign_in', label: 'Continue on GitHub' };
/** Sign in to connect an installation the person already has: GitHub's page for it never returns here unless something changes. */
const CONTINUE_INSTALLED: GithubDiagnosisAction = { kind: 'sign_in', label: 'Continue with GitHub' };
/** The labels this card gives its own actions, in the person's language. The English label stays the action's identity. */
const ACTION_LABELS: Record<string, OrgKey> = { [CONNECT.label]: 'org.github.connect', [TRY_AGAIN.label]: 'org.common.try_again', [CONTINUE.label]: 'org.github.continue_on', [CONTINUE_INSTALLED.label]: 'org.github.continue_with',
  // What a diagnosis names its fix (lib/publishing/github-diagnosis.ts). The labels stay English in the answer, where they also tell actions apart.
  'Choose another account': 'org.github.action.choose_another', 'How to fix this': 'org.github.action.how_to_fix', 'Approve on GitHub': 'org.github.action.approve',
  'Sign in with single sign-on': 'org.github.action.single_sign_on', 'Select on GitHub': 'org.github.action.select', 'Resume on GitHub': 'org.github.action.resume',
  Switch: 'org.github.action.switch' };
/** Labels that name an account: the fixed words before the name, and the key that says them. The longest first. */
const NAMED_ACTION_LABELS: ReadonlyArray<readonly [string, OrgKey]> = [['Sign in to GitHub to connect ', 'org.github.action.sign_in_to_connect'], ['Connect ', 'org.github.action.connect_account'], ['Use ', 'org.github.action.use_account']];
/** An action's label in the person's language; a label the catalog has no words for is shown as served. */
export function githubActionLabel(label: string, t: OrgTranslator): string {
  const key = ACTION_LABELS[label];
  if (key) return t(key);
  // An account name has no spaces, so "Connect GitHub" or a sentence is never read as one.
  const named = NAMED_ACTION_LABELS.find(([words]) => label.startsWith(words) && label.length > words.length && !label.slice(words.length).includes(' '));
  return named ? t(named[1], { name: label.slice(named[0].length) }) : label;
}
/** The account of an installation this page already showed: the saved connection, or an account in this person's diagnosis. */
function knownInstallationName(installationId: string, diagnosis: Pick<GithubConnectionDiagnosis, 'installations'>,
  saved: { github?: { installation_id?: string; owner: string; account_type?: 'Organization' | 'User' } | null }) {
  const row = diagnosis.installations.find(item => item.installation_id === installationId);
  if (row) return row.account.type === 'User' ? `@${row.account.login}` : row.account.login;
  const github = saved.github;
  return github && github.installation_id === installationId ? (github.account_type === 'User' ? `@${github.owner}` : github.owner) : '';
}
const SESSION_EXPIRED: GithubBlocker = { code: 'session_expired', who: 'you',
  message: 'You were signed out of Typeroll while on GitHub, so nothing changed.', action: TRY_AGAIN };
/** ?github=state_expired: the return matched no sign-in started in this browser, so nothing was recorded. */
const UNMATCHED_RETURN: GithubBlocker = { code: 'state_expired', who: 'you',
  message: 'This GitHub sign-in expired, so nothing changed.', detail: 'The return from GitHub matched no sign-in started in this browser in the last 10 minutes.', action: TRY_AGAIN };

type OrganizationOption = { id: string; name: string };
/**
 * The person's other organizations where they may connect GitHub (owner or admin), loaded only while the card asks
 * which organization an account belongs to.
 */
function useOtherOrganizations(asking: boolean, currentOrgId: string | undefined) {
  const [organizations, setOrganizations] = useState<OrganizationOption[] | null>(null);
  useEffect(() => {
    if (!asking || organizations !== null) return;
    let cancelled = false;
    fetch('/api/orgs', { cache: 'no-store' }).then(response => response.ok ? response.json() : null).then((data: {
      organizations?: Array<{ id: string; name: string; role: string }>; active_org_id?: string | null } | null) => {
      if (cancelled) return;
      const active = data?.active_org_id ?? currentOrgId;
      setOrganizations((data?.organizations ?? []).filter(org => org.id !== active && (org.role === 'owner' || org.role === 'admin'))
        .map(({ id, name }) => ({ id, name })));
    }).catch(() => { if (!cancelled) setOrganizations([]); });
    return () => { cancelled = true; };
  }, [asking]);
  return organizations ?? [];
}

class GithubRequestError extends Error {}
async function send(failed: string, path: string, body: unknown) {
  const response = await fetch(`${API}${path}`, { method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new GithubRequestError(data.error || failed);
  return data;
}

/** Client fallback when the status response has no diagnosis (older servers or fixtures). */
function fallbackDiagnosis(data: GithubPublishingData): GithubConnectionDiagnosis {
  const connected = data.github.status === 'connected' && data.github.github;
  return { version: 1, checked_at: '', revision: data.github.revision, attempted_by: null, github_user: null,
    outcome: connected ? 'connected' : data.github_setup.available ? 'sign_in_required' : 'unavailable',
    primary_action: connected || !data.github_setup.available ? null : CONNECT, blockers: [],
    installations: connected ? [{ installation_id: data.github.github!.installation_id ?? '', account: { login: data.github.github!.owner, type: data.github.github!.account_type ?? 'Organization', id: '' }, usable: true, blockers: [] }] : [],
    app: { slug: data.github_setup.app_slug ?? null, install_url: data.github_setup.install_url } };
}

/** Technical reasons for support, collapsed. Never the first thing a person reads. */
function Details({ reasons, t }: { reasons: ReturnType<typeof detailReasons>; t: OrgTranslator }) {
  if (!reasons.length) return null;
  return <details className="github-connection__details" data-github-details>
    <summary>{t('org.common.details')}</summary>
    <ul>{reasons.map(({ blocker, account, installation }) => <li key={`${installation ?? 'top'}-${blocker.code}`} data-code={blocker.code}>
      <code>{blocker.code}</code>{account ? ` · ${account}` : ''}{installation ? ` · ${t('org.github.installation', { id: installation })}` : ''}
      <p>{blocker.detail ?? blocker.message}</p>
      <a href={`${HELP}#${blocker.code}`} target="_blank" rel="noopener noreferrer">{t('org.github.troubleshooting')}</a>
    </li>)}</ul>
  </details>;
}

export default function PublishingGithubConnection({ data, disabled, disconnecting, returned, returnedInstallation = null, onRefresh, onDisconnect, feedback }: {
  data: GithubPublishingData; disabled: boolean; disconnecting: boolean;
  /** Value of ?github= when the person just came back from GitHub. */
  returned: string | null;
  /**
   * The installation the person chose on GitHub, when GitHub returned without Typeroll's state. A re-check and a
   * sign-in then consider only that installation; the server explains it only to a proven owner.
   */
  returnedInstallation?: string | null;
  onRefresh: () => Promise<void>; onDisconnect: () => void; feedback?: ReactNode;
}) {
  const { t, labels } = useOrgWords();
  const request = (path: string, body: unknown) => send(t('org.github.unreachable'), path, body);
  const actionLabel = (next: GithubDiagnosisAction) => githubActionLabel(next.label, t);
  const sessionExpiredReason: GithubBlocker = { ...SESSION_EXPIRED, message: t('org.github.session_expired') };
  const unmatchedReturnReason: GithubBlocker = { ...UNMATCHED_RETURN, message: t('org.github.sign_in_expired'), detail: t('org.github.sign_in_expired_detail') };
  const [busy, setBusy] = useState<'' | 'sign_in' | 'install' | 'recheck' | 'select' | 'dismiss' | 'switch'>('');
  const [error, setError] = useState('');
  const [announcement, setAnnouncement] = useState('');
  const [selected, setSelected] = useState('');
  const [choosingOrganization, setChoosingOrganization] = useState(false);
  const [switchingTo, setSwitchingTo] = useState('');
  // Before GitHub's installation page: how the person will give repository access. Guidance only; the selection
  // made on GitHub is what counts. `created`: the placeholder page was opened, so Install Typeroll comes next.
  const [access, setAccess] = useState<{ intent: 'connect' | 'change'; step: 'choose' | 'guide'; mode: GithubRepositoryAccessMode; created?: boolean } | null>(null);
  // The result of a re-check, shown even if it could not be stored (for example after a concurrent change).
  const [checked, setChecked] = useState<GithubConnectionDiagnosis | null>(null);
  const summaryRef = useRef<HTMLDivElement>(null);
  const waiting = useRef(false);
  const focused = useRef(false);
  // A diagnosis that disagrees with the connection state (for example right after a disconnect) is stale.
  const stored = checked && checked.revision === data.github.revision && (!data.github_diagnosis || checked.checked_at >= data.github_diagnosis.checked_at)
    ? checked : data.github_diagnosis;
  const fresh = stored && (stored.outcome === 'unavailable' || (data.github.status === 'connected') === ['connected', 'needs_attention'].includes(stored.outcome));
  const diagnosis = fresh ? stored : fallbackDiagnosis(data);
  const connected = data.github.status === 'connected' && Boolean(data.github.github);
  const owner = data.github.github ? (data.github.github.account_type === 'User' ? `@${data.github.github.owner}` : data.github.github.owner) : '';
  const connectedInstallation = connected ? diagnosis.installations.find(row => row.account.login === data.github.github?.owner)?.installation_id ?? null : null;
  const renew = connected && data.github.github?.repository_creation_state === 'reconnect_required';
  const sessionExpired = returned === 'session_expired' && !connected;
  const unmatchedReturn = returned === 'state_expired' && !connected;
  const choices = (data.github_choices ?? []).filter(choice => !choice.account_change);
  const choosing = diagnosis.outcome === 'choose' && choices.length > 0;
  // A choice that is no longer offered (it expired) must still leave a way forward.
  const stalledChoice = diagnosis.outcome === 'choose' && !choices.length;
  const available = data.github_setup.available && diagnosis.outcome !== 'unavailable';
  let action: GithubDiagnosisAction | null = sessionExpired || unmatchedReturn ? TRY_AGAIN
    : renew && !diagnosis.primary_action ? { kind: 'sign_in', label: t('org.github.reconnect_owner', { owner }) }
    : stalledChoice ? diagnosis.primary_action ?? TRY_AGAIN : diagnosis.primary_action;
  if (connected && action?.kind === 'install' && action.label === CONNECT.label) action = null;
  // Back from GitHub's installation page without Typeroll's state and without a recent sign-in: Connect GitHub would
  // only open that page again. Signing in, bound to the installation the person chose, proves who they are; nothing
  // tied that installation to this organization, so it is connected only after the person confirms it here.
  const continueChosen = !connected && Boolean(returnedInstallation) && !data.github_attempt?.recheck_available
    && (!action || (action.kind === 'install' && action.label === CONNECT.label));
  // Name the account only when this page already showed it: the setup return's installation id alone proves nothing.
  const continueName = continueChosen ? knownInstallationName(returnedInstallation!, diagnosis, data.github) : '';
  if (continueChosen) action = continueName ? { ...CONTINUE, label: t('org.github.continue_with_name', { account: continueName }) } : CONTINUE;
  // An installation started here never came back, probably because the account already has the App (GitHub then
  // shows its settings, and Save stays disabled until something changes). Connect GitHub would open the same page.
  const installStalled = !continueChosen && !choosing && offerInstalledSignIn({ connected, attempt: data.github_attempt, action });
  if (installStalled && (!action || (action.kind === 'install' && action.label === CONNECT.label))) action = CONTINUE_INSTALLED;
  // Signing in connects the one account that can be connected: say so instead of a general line.
  const usableRows = action?.kind === 'sign_in' && !connected ? diagnosis.installations.filter(row => row.usable) : [];
  const readyAccount = usableRows.length === 1 ? (usableRows[0].account.type === 'User' ? `@${usableRows[0].account.login}` : usableRows[0].account.login) : '';
  const question = switchQuestion(diagnosis, action, coreT(labels));
  const reason: GithubBlocker | undefined = sessionExpired ? sessionExpiredReason : unmatchedReturn ? unmatchedReturnReason
    : headlineReason(diagnosis, action, connectedInstallation);
  // A question is a decision, not a problem: it has nothing to explain under Details.
  const problem = !question && (Boolean(reason) || renew || diagnosis.outcome === 'needs_attention');
  // Details explain a problem; progress (such as Connect @login) has none to explain.
  const reasons = sessionExpired || !problem ? [] : [...(unmatchedReturn ? [{ blocker: unmatchedReturnReason, account: null, installation: null }] : []), ...detailReasons(diagnosis, connectedInstallation)];
  // The reason's own fix is the one button; otherwise the next step.
  const fix = reason?.action && reason.action.kind !== 'confirm_account_change' ? reason.action : action;
  const working = disabled || Boolean(busy) || disconnecting;
  const lastCheck = useRef<number | null>(null);
  const autoCheck = (now = Date.now()) => shouldAutoRecheck({ available: data.github_setup.available, connected: data.github.status === 'connected',
    outcome: diagnosis.outcome, attempt: data.github_attempt, returned, working: Boolean(busy) || disconnecting, lastCheck: lastCheck.current, now });
  // The organization an account would connect to: every question that connects names it.
  const organizationName = data.github_organization?.name ?? '';
  const accountLabel = (choice: { owner: string; account_type?: 'Organization' | 'User' }) => choice.account_type === 'User' ? `@${choice.owner}` : choice.owner;
  const onlyChoice = choosing && choices.length === 1 ? choices[0] : null;
  const chooseSentence = onlyChoice
    ? organizationName ? t('org.github.connect_account_to', { account: accountLabel(onlyChoice), organization: organizationName }) : t('org.github.connect_account', { account: accountLabel(onlyChoice) })
    : organizationName ? t('org.github.choose_account_to', { organization: organizationName }) : t('org.github.choose_account');
  const summary = connected ? (problem && reason ? reason.message : t('org.github.connected_to_sentence', { account: owner })) : question ? question.question
    : choosing ? chooseSentence : reason?.message ?? t('org.github.not_connected');
  // Which organization an account belongs to is the person's choice: offer the others where they may connect GitHub.
  const otherOrganizations = useOtherOrganizations(!connected && (choosing || continueChosen), data.github_organization?.id);

  // Coming back from GitHub: move focus to the result in this card and announce it once.
  useEffect(() => {
    if (!returned || focused.current) return;
    focused.current = true;
    // Without a callback result the card checks again first and announces that result instead.
    setAnnouncement(autoCheck() && !freshReturn(returned) ? t('org.github.checking') : summary);
    requestAnimationFrame(() => { summaryRef.current?.focus({ preventScroll: true }); summaryRef.current?.scrollIntoView({ block: 'center', behavior: 'instant' }); });
  }, [returned]);

  async function recheck() {
    lastCheck.current = Date.now();
    setBusy('recheck'); setError('');
    try {
      const result = await request('/diagnosis', { action: 'recheck', ...(returnedInstallation ? { installation_id: returnedInstallation } : {}) });
      const next: GithubConnectionDiagnosis | undefined = result.diagnosis;
      // Refresh first, so a new choice and its account appear together.
      try { await onRefresh(); } finally { setChecked(next ?? null); }
      const nextReason = next ? headlineReason(next, next.primary_action) : undefined;
      setAnnouncement(nextReason?.message ?? (next?.outcome === 'choose' ? t('org.github.choose_account') : t('org.github.checked')));
    } catch (failure) { setError(failure instanceof Error ? failure.message : t('org.github.check_failed')); }
    finally { setBusy(''); }
  }
  // Back from GitHub without a callback (reload, or an App without a Setup URL): check once on page load.
  const loaded = useRef(false);
  useEffect(() => {
    if (loaded.current || !data.github_attempt) return;
    loaded.current = true;
    if (!freshReturn(returned) && autoCheck()) void recheck();
  }, [data.github_attempt]);
  // Back to this page from GitHub's installation page with the browser's Back button: the page is restored as it was
  // left ("Opening GitHub…"). Start over from the current state, which now knows the installation that was started.
  const refresh = useRef(onRefresh);
  refresh.current = onRefresh;
  useEffect(() => {
    const restored = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      setBusy(''); setAccess(null); setChecked(null);
      void refresh.current().catch(() => undefined);
    };
    window.addEventListener('pageshow', restored);
    return () => window.removeEventListener('pageshow', restored);
  }, []);
  // After a fix opened on GitHub, or while the person may still be finishing there, check again when they return to this tab.
  useEffect(() => {
    const returnedToTab = () => {
      if (document.visibilityState !== 'visible' || busy) return;
      if (waiting.current) { waiting.current = false; void recheck(); return; }
      // Focus and visibilitychange both fire on one return; the interval keeps it to one check.
      if (autoCheck()) void recheck();
    };
    window.addEventListener('focus', returnedToTab); document.addEventListener('visibilitychange', returnedToTab);
    return () => { window.removeEventListener('focus', returnedToTab); document.removeEventListener('visibilitychange', returnedToTab); };
  });

  /** intent: Connect GitHub or Change, the only starts that may replace the previous account without a question. */
  async function navigate(kind: 'sign_in' | 'install', intent?: 'connect' | 'change') {
    setBusy(kind); setError(''); setChecked(null);
    try {
      const result = await request('', kind === 'install' ? { action: 'install', ...(intent ? { intent } : {}) }
        : returnedInstallation ? { chosen_installation_id: returnedInstallation } : {});
      if (result.authorization_url) { window.location.assign(result.authorization_url); return; }
    } catch (failure) { setError(failure instanceof Error ? failure.message : t('org.github.open_failed')); }
    setBusy('');
  }
  async function select(installationId: string, confirmAccountChange?: string) {
    setBusy('select'); setError(''); setChecked(null);
    try {
      await request('', { installation_id: installationId, ...(confirmAccountChange ? { confirm_account_change: confirmAccountChange } : {}) });
      await onRefresh();
      setAnnouncement(t('org.github.connected'));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : t('org.github.connect_failed'));
      await onRefresh().catch(() => undefined);
    } finally { setBusy(''); }
  }
  async function keepPrevious() {
    setBusy('dismiss'); setError('');
    try {
      const result = await request('', { action: 'dismiss_choice' });
      await onRefresh();
      setChecked(result.diagnosis ?? null);
    } catch (failure) { setError(failure instanceof Error ? failure.message : t('org.github.keep_failed')); }
    finally { setBusy(''); }
  }
  async function switchOrganization(organization: OrganizationOption) {
    setBusy('switch'); setSwitchingTo(organization.id); setError('');
    try {
      const response = await fetch('/api/orgs/switch', { method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ orgId: organization.id }) });
      if (!response.ok) throw new Error(t('org.github.switch_failed_reload'));
      // The same question, now for the chosen organization. Nothing is connected until the person answers it there.
      window.location.assign(`/app/settings/publishing${returnedInstallation ? `?github=installation_returned&installation_id=${encodeURIComponent(returnedInstallation)}` : ''}#github`);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : t('org.github.switch_failed'));
      setBusy(''); setSwitchingTo('');
    }
  }
  // A quiet way out for an account that already has the App: sign in instead of opening GitHub's installation page.
  const installedHint = <p className="github-connection__hint" data-github-installed>{t('org.github.already_installed')}{' '}
    <button type="button" className="github-connection__link" disabled={working} onClick={() => void navigate('sign_in')}>
      {busy === 'sign_in' ? t('org.github.opening') : t('org.github.continue_with')}</button></p>;
  const organizationChoice = otherOrganizations.length > 0 && <button type="button" className="btn btn--secondary" disabled={working}
    aria-expanded={choosingOrganization} onClick={() => setChoosingOrganization(value => !value)}>{t('org.github.choose_other_organization')}</button>;
  const organizationList = choosingOrganization && otherOrganizations.length > 0
    && <ul className="github-connection__organizations" aria-label={t('org.github.organizations_label')}>
      {otherOrganizations.map(organization => <li key={organization.id}><button type="button" className="btn btn--secondary" disabled={working}
        onClick={() => void switchOrganization(organization)}>{switchingTo === organization.id ? t('org.github.switching') : organization.name}</button></li>)}
    </ul>;

  function run(next: GithubDiagnosisAction) {
    if (next.kind === 'sign_in' || next.kind === 'switch_account') return void navigate('sign_in');
    if (next.kind === 'install' && next.label === CONNECT.label) return setAccess({ intent: 'connect', step: 'choose', mode: 'placeholder' });
    if (next.kind === 'install') return void navigate('install');
    if (next.kind === 'retry') return void recheck();
  }
  function actionControl(next: GithubDiagnosisAction) {
    if ((next.kind === 'link' || next.kind === 'contact_publisher') && next.url) {
      return <a className="btn" href={next.url} target="_blank" rel="noopener noreferrer" onClick={() => { waiting.current = next.kind === 'link'; }}>
        {actionLabel(next)} <ExternalLink size={16} aria-hidden="true" /><span className="github-connection__visually-hidden"> {t('org.common.opens_new_tab')}</span></a>;
    }
    const pending = (next.kind === 'retry' && busy === 'recheck') || (['sign_in', 'switch_account'].includes(next.kind) && busy === 'sign_in') || (next.kind === 'install' && busy === 'install');
    return <button type="button" className="btn" disabled={working} onClick={() => run(next)}>{pending ? t('org.github.opening') : actionLabel(next)}</button>;
  }

  const cardState: PublishingState = disconnecting ? 'waiting' : connected ? (problem ? 'waiting' : 'ready')
    : !available || (reason && !question) ? 'error' : 'waiting';
  // Connected, the status line is the summary: the account, its check mark and a quiet Change.
  const status: ReactNode = disconnecting ? t('org.publishing.disconnecting') : connected
    ? (problem ? t('org.cloudflare.connected_attention', { account: owner }) : <>{marked(t('org.publishing.connected_to', { account: owner }))}{'\u00a0'}<span className="publishing-card__check" aria-hidden="true">✓</span></>)
    : !available ? t('org.github.unavailable') : t('org.github.status_not_connected');
  const change = connected && !disconnecting && !question && !access ? <button type="button" className="github-connection__link" data-github-change disabled={working}
    onClick={() => setAccess({ intent: 'change', step: 'choose', mode: 'placeholder' })}>{busy === 'install' ? t('org.github.opening') : t('org.common.change')}</button> : null;
  const accessOptions = diagnosis.repository_access?.length ? localizedRepositoryAccessOptions(diagnosis.repository_access, t) : githubRepositoryAccessOptions(null, t);
  const accessOption = access ? accessOptions.find(option => option.mode === access.mode) ?? accessOptions[0] : null;
  const back = <button type="button" className="github-connection__link" disabled={working}
    onClick={() => setAccess(access && access.step === 'guide' ? { ...access, step: 'choose', created: false } : null)}>{access?.step === 'guide' ? t('org.common.back') : t('org.common.cancel')}</button>;
  const toGithub = (label: string) => <button type="button" className="btn" disabled={working} data-github-install
    onClick={() => void navigate('install', access!.intent)}>{busy === 'install' ? t('org.github.opening') : label}</button>;

  let body: ReactNode;
  if (access && accessOption && !question) {
    if (access.step === 'choose') {
      // One question; each answer has one line. Continue shows what to do on GitHub's page.
      body = <>
        <p data-github-summary>{t('org.github.access_question')}</p>
        <fieldset className="github-connection__choices github-connection__access" data-github-access>
          <legend className="github-connection__visually-hidden">{t('org.github.repository_access')}</legend>
          {accessOptions.map(option => <label key={option.mode}><input type="radio" name="github-access" value={option.mode}
            checked={access.mode === option.mode} disabled={working} onChange={() => setAccess({ ...access, mode: option.mode })} />
            <span>{option.label}{option.recommended ? ` ${t('org.github.recommended')}` : ''}<small>{option.summary}</small></span></label>)}
        </fieldset>
        <div className="github-connection__actions">
          <button type="button" className="btn" disabled={working} onClick={() => setAccess({ ...access, step: 'guide' })}>{t('org.common.continue')}</button>
          {back}
        </div>
        {installedHint}
      </>;
    } else if (accessOption.mode === 'placeholder' && accessOption.create_url && !access.created) {
      body = <>
        <p data-github-summary>{accessOption.create_instruction ?? accessOption.summary}</p>
        <div className="github-connection__actions">
          <a className="btn" href={accessOption.create_url} target="_blank" rel="noopener noreferrer" data-github-placeholder
            onClick={() => setAccess({ ...access, created: true })}>{t('org.github.create_placeholder')} <ExternalLink size={16} aria-hidden="true" />
            <span className="github-connection__visually-hidden"> {t('org.common.opens_new_tab')}</span></a>
          {back}
        </div>
      </>;
    } else {
      body = <>
        <p data-github-summary>{accessOption.instruction}</p>
        <div className="github-connection__actions">{toGithub(accessOption.mode === 'placeholder' ? t('org.github.install_typeroll') : t('org.github.continue_to'))}{back}</div>
      </>;
    }
  } else if (question) {
    body = <>
      <p data-github-summary>{question.question}</p>
      <div className="github-connection__actions">
        <button type="button" className="btn" disabled={working} onClick={() => void select(question.installationId, question.previous.id)}>{busy === 'select' ? t('org.github.switching') : githubActionLabel(question.label, t)}</button>
        <button type="button" className="btn btn--secondary" disabled={working} onClick={() => void keepPrevious()}>{t('org.github.keep', { name: question.previous.name })}</button>
      </div>
    </>;
  } else if (choosing) {
    // One explicit question naming the account and the organization; only Connect connects.
    const chosen = onlyChoice?.installation_id ?? (choices.some(choice => choice.installation_id === selected) ? selected : '');
    body = <>
      <p data-github-summary>{chooseSentence}</p>
      {!onlyChoice && <fieldset className="github-connection__choices"><legend className="github-connection__visually-hidden">{t('org.github.account')}</legend>
        {choices.map(choice => <label key={choice.installation_id}><input type="radio" name="github-account" value={choice.installation_id}
          checked={chosen === choice.installation_id} disabled={working} onChange={() => setSelected(choice.installation_id)} /> {accountLabel(choice)}</label>)}
      </fieldset>}
      <div className="github-connection__actions">
        <button type="button" className="btn" disabled={working || !chosen} onClick={() => void select(chosen)}>
          {busy === 'select' ? t('org.github.connecting') : t('org.github.connect_button')}</button>
        {organizationChoice}
      </div>
      {organizationList}
    </>;
  } else if (connected) {
    body = <>
      {reason && <p data-github-reason>{reason.message}</p>}
      {renew && !reason && <p data-github-reason>{t('org.github.reconnect_reason', { owner })}</p>}
      {fix && (reason || renew) && <div className="github-connection__actions">{actionControl(fix)}</div>}
      <PublishingGithubPermissions revision={data.github.revision} compact />
    </>;
  } else if (!available || reason) {
    body = <>
      <p data-github-summary>{reason?.message ?? t('org.github.cannot_connect')}</p>
      {fix && <div className="github-connection__actions">{actionControl(fix)}</div>}
      {installStalled && available && fix?.kind !== 'sign_in' && installedHint}
    </>;
  } else {
    body = <>
      <p data-github-summary>{continueChosen ? (organizationName ? t('org.github.confirm_chosen_to', { organization: organizationName }) : t('org.github.confirm_chosen'))
        : readyAccount ? t('org.github.ready_to_connect', { account: readyAccount })
        : action === CONTINUE_INSTALLED ? t('org.github.installed_continue') : t('org.github.stores_source')}</p>
      <div className="github-connection__actions">{actionControl(action ?? CONNECT)}{continueChosen && organizationChoice}
        {action === CONTINUE_INSTALLED && <button type="button" className="github-connection__link" disabled={working} data-github-install-other
          onClick={() => setAccess({ intent: 'connect', step: 'choose', mode: 'placeholder' })}>{t('org.github.install_other')}</button>}</div>
      {continueChosen && organizationList}
    </>;
  }

  const menu = connected ? <ConnectionMenu label="GitHub" labels={labels ?? undefined} disabled={working} busy={disconnecting}
    consequence={t('org.github.disconnect_consequence')}
    onDisconnect={onDisconnect} /> : null;
  return <PublishingCard id="github" title={t('org.github.account')} state={cardState} status={status} statusAction={change} actions={menu}>
    <div ref={summaryRef} tabIndex={-1} className="github-connection" data-outcome={sessionExpired ? 'sign_in_required' : diagnosis.outcome} aria-labelledby="github-title">
      {body}
      {busy === 'recheck' && <p className="muted" role="status">{t('org.github.checking')}</p>}
      {error && <p role="alert" className="github-connection__error">{error}</p>}
      <p className="github-connection__visually-hidden" data-github-announcement aria-live="polite" aria-atomic="true">{announcement}</p>
      <Details reasons={reasons} t={t} />
    </div>
    {feedback}
  </PublishingCard>;
}
