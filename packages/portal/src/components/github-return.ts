// Pure decisions of the GitHub card: which one sentence and button it shows,
// and when it checks GitHub again by itself after the person comes back.
import type { GithubBlocker, GithubConnectionDiagnosis, GithubDiagnosisAction, GithubDiagnosisOutcome } from '../lib/publishing/github-diagnosis';
import { ENGLISH, type CoreT } from './publishing-text';

/** The person's own GitHub flow, from GET /api/orgs/publishing. Absent on older servers. */
export type GithubAttempt = {
  /** A re-check can use the GitHub identity this person proved by sign-in within the hour. */
  recheck_available: boolean;
  /** An App installation this person opened from Typeroll, with no return from GitHub since. */
  installation_started_at: string | null;
};

/** Codes that explain without blocking the next step (GITHUB_NOTE_CODES on the server). Shown only under Details. */
export const NOTE_CODES: readonly string[] = ['setup_url_missing'];
export const isNote = (blocker: Pick<GithubBlocker, 'code'>) => NOTE_CODES.includes(blocker.code);

const sameAction = (a: GithubDiagnosisAction | undefined, b: GithubDiagnosisAction | null) => Boolean(a && b && a.kind === b.kind
  && a.url === b.url && a.installation_id === b.installation_id);

/**
 * The one reason the card states, and whose own fix is its button:
 * 1. a failed step of the person's own (sign-in cancelled or expired, GitHub unavailable) when it is the next step;
 * 2. otherwise the reason of the one account the person chose on GitHub, which is more specific than
 *    "The account you chose cannot be connected";
 * 3. otherwise the top-level reason the next step fixes. Accounts the person did not choose (an older sign-in that
 *    listed several) are never named.
 * A next step that fixes no reason (such as Connect @login) is progress, not a problem: there is no reason then.
 * `connectedInstallation` is skipped: on a working connection only the person's own failed step is a reason.
 */
export function headlineReason(diagnosis: Pick<GithubConnectionDiagnosis, 'blockers' | 'installations'>, action: GithubDiagnosisAction | null,
  connectedInstallation: string | null = null): GithubBlocker | undefined {
  const others = diagnosis.installations.filter(row => row.installation_id !== connectedInstallation);
  const chosen = others.length === 1 ? others[0].blockers.filter(blocker => !isNote(blocker)) : [];
  const top = diagnosis.blockers.filter(blocker => !isNote(blocker));
  const own = top.find(blocker => blocker.code !== 'no_installation' && sameAction(blocker.action, action));
  if (own) return own;
  if (chosen.length) return chosen[0];
  return top.find(blocker => sameAction(blocker.action, action)) ?? (action ? undefined : top[0]);
}

/**
 * Every reason, notes included, for the collapsed Details. Reasons of an account are listed only when it is the one
 * account the person chose: an older sign-in that listed several never names the others, not even here.
 */
export function detailReasons(diagnosis: Pick<GithubConnectionDiagnosis, 'blockers' | 'installations'>, connectedInstallation: string | null = null) {
  const others = diagnosis.installations.filter(row => row.installation_id !== connectedInstallation);
  return [
    ...(others.length === 1 ? others : [])
      .flatMap(row => row.blockers.map(blocker => ({ blocker, account: row.account.login, installation: row.installation_id }))),
    ...diagnosis.blockers.map(blocker => ({ blocker, account: null as string | null, installation: null as string | null })),
  ];
}

/** The account switch the button asks about: "Switch to X? N sites keep their repositories in Y." or "Use X instead of Y?" */
export function switchQuestion(diagnosis: Pick<GithubConnectionDiagnosis, 'installations'>, action: GithubDiagnosisAction | null, t: CoreT = ENGLISH) {
  if (action?.kind !== 'confirm_account_change') return null;
  const row = diagnosis.installations.find(item => item.installation_id === action.installation_id);
  const blocker = row?.blockers.find(item => item.code === 'locked_to_account' && item.previous_account);
  if (!row || !blocker?.previous_account) return null;
  const name = (account: { login: string; type?: string }) => account.type === 'User' ? `@${account.login}` : account.login;
  return { installationId: row.installation_id, question: blocker.message, account: name(row.account), label: blocker.action?.label ?? t('core.github_return.switch'),
    previous: { id: blocker.previous_account.id, name: name(blocker.previous_account) } };
}

/** Outcomes a check after returning from GitHub can change. Choices, a saved connection and publisher setup cannot. */
const RECHECKABLE: GithubDiagnosisOutcome[] = ['action_required', 'waiting_on_owner'];
const SETTLED: GithubDiagnosisOutcome[] = ['unavailable', 'choose', 'connected', 'needs_attention'];
/** At most one automatic check per this interval. The server also answers repeated checks within five seconds from storage. */
export const AUTO_RECHECK_INTERVAL_MS = 10_000;

/**
 * Whether the card checks GitHub again by itself, on page load or when the tab regains focus. Only with an
 * identity a re-check can use; a check never triggers another one.
 */
export function shouldAutoRecheck(input: {
  available: boolean; connected: boolean; outcome: GithubDiagnosisOutcome; attempt?: GithubAttempt | null;
  returned?: string | null; working: boolean; lastCheck: number | null; now: number;
}): boolean {
  if (!input.available || input.connected || input.working || !input.attempt?.recheck_available) return false;
  if (SETTLED.includes(input.outcome)) return false;
  if (input.lastCheck !== null && input.now - input.lastCheck < AUTO_RECHECK_INTERVAL_MS) return false;
  return RECHECKABLE.includes(input.outcome) || Boolean(input.attempt.installation_started_at) || input.returned === 'installation_returned';
}

/** The callback values after which the page load itself already shows a fresh result. */
export const freshReturn = (returned: string | null) => Boolean(returned) && !['installation_returned', 'install_requested'].includes(returned!);

/**
 * Whether the card offers the sign-in for an account that already has the App, after an installation this person
 * started here never came back. For such an account GitHub's installation page shows the installation's settings,
 * whose Save stays disabled until something changes, so GitHub never returns to Typeroll. Opening that page again
 * (Connect GitHub) only loops; signing in finds the installations the person owns, and connects one or asks which.
 */
export function offerInstalledSignIn(input: { connected: boolean; attempt?: GithubAttempt | null; action: GithubDiagnosisAction | null }): boolean {
  if (input.connected || !input.attempt?.installation_started_at) return false;
  return !input.action || input.action.kind === 'install';
}
