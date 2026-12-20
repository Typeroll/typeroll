import { fallBack, logSkipped } from '../runtime/error-log';
import { createHash, randomBytes } from 'node:crypto';
import { githubUserGrant, type GithubUserGrant } from './github-user';
import type { FullSession } from '../access';
import type { Session } from '../auth';
import { getStore } from '../datastore';
import { createProviderClient, githubAppClient, assertInstallation, ProviderError, type ProviderClient, PROVIDER_USER_AGENT } from './providers.mjs';
import { claimAccount, ConnectionError, getConnection, githubAccountHolder, openCredentials, saveConnection, sealCredentials, type Connection } from './connections';
import { paths, siteTransferPaths, usesCustomerPublishing, type Site, type SiteTransfer } from '@typeroll/shared';
import { engineConfigurationPath, type EngineConfiguration } from '../builds/state';
import { CALLBACK_PATH, githubConfiguration, githubSetup } from './github-config';
import {
  blockerFromError, composeDiagnosis, githubBlocker, GithubFlowError, GITHUB_IDENTITY_TRUST_MS, primaryAction, recordGithubDiagnosis, storedGithubDiagnosis,
  synthesizedDiagnosis, trustedGithubIdentity,
  type BlockerContext, type GithubBlocker, type GithubConnectionDiagnosis, type GithubDiagnosisInstallation, type GithubIdentity,
} from './github-diagnosis';
import { withoutRedirects } from '../net/no-redirect.mjs';
import { indexedOrganizationIds, organizationMembership, rememberOrganization } from '../organization-session';
import { missingDependentRepositories } from './github-repositories';

export { CALLBACK_PATH, githubConfiguration, githubSetup, GithubFlowError };
/** The buttons that ask for an account: Connect GitHub (connect) and Change (change). Any other start asks before switching accounts. */
export type GithubConnectIntent = 'connect' | 'change';
export const githubConnectIntent = (value: unknown): GithubConnectIntent | undefined => value === 'connect' || value === 'change' ? value : undefined;
export const GITHUB_COOKIE = 'typeroll_publishing_github';
const TTL_MS = 10 * 60 * 1000;
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const nonce = () => randomBytes(32).toString('base64url');

interface Authorization {
  kind?: 'authorize' | 'install';
  state_hash: string;
  browser_hash: string;
  user_id: string;
  /**
   * The organization where the person started this flow. Only that organization can complete it: a return while
   * another organization is active continues there, or connects nothing.
   */
  org_id: string;
  expires_at: number;
  consumed: boolean;
  owner: string;
  /** The installation the person chose on GitHub. The sign-in then considers only that installation. */
  installation_id?: string;
  /** Set when the person selected Connect GitHub or Change: only then may another account replace the previous one without a question. */
  intent?: GithubConnectIntent;
  /**
   * Started from a return without Typeroll's state (installed on GitHub directly): nothing tied that installation to
   * this organization, so the sign-in only proves who the person is and the account is connected after they confirm
   * it for this organization.
   */
  confirm_choice?: true;
  revision: string;
  encrypted_verifier: string | null;
}
const INSTALLATION_ID = /^\d{1,20}$/;
/** A GitHub installation id from a query or body, or undefined. Never trusted as proof of anything. */
export const installationIdHint = (value: unknown) => typeof value === 'string' && INSTALLATION_ID.test(value) ? value : undefined;
const grantPath = (orgId: string) => `organizations/${orgId}/publishing_authorizations/github`;
/** The pending flow of this person in this organization. A grant without the organization it was started in matches nothing. */
const ownGrant = (grant: Pick<Authorization, 'org_id' | 'user_id'>, session: Pick<FullSession, 'orgId' | 'userId'>) =>
  grant.org_id === session.orgId && grant.user_id === session.userId;

/**
 * Open the App installation page. Installation callbacks are navigation only
 * (a fresh PKCE sign-in proves authority afterwards), so this can start from
 * any diagnosis that asks for an installation. Another admin's sign-in that
 * is still in progress is not replaced.
 */
export async function startGithubInstallation(session: FullSession, options: { intent?: GithubConnectIntent } = {}) {
  const config = githubConfiguration();
  const connection = await getConnection(session.orgId, 'github');
  const previous = await getStore().getDoc<Authorization>(grantPath(session.orgId));
  const replaceable = (grant: Authorization) => grant.user_id === session.userId || grant.consumed || grant.expires_at <= Date.now();
  if (previous && !replaceable(previous)) throw othersSignIn(previous);
  const state = `install_${nonce()}`;
  const browser = nonce();
  const grant = { kind: 'install', state_hash: hash(state), browser_hash: hash(browser), user_id: session.userId, org_id: session.orgId,
    expires_at: Date.now() + TTL_MS, consumed: false, owner: '', ...(options.intent ? { intent: options.intent } : {}),
    revision: connection.revision, encrypted_verifier: null } satisfies Authorization;
  if (previous) {
    const changed = await getStore().compareAndUpdateDoc<Authorization>(grantPath(session.orgId),
      current => current.state_hash === previous.state_hash && replaceable(current), grant);
    if (!changed) throw new ConnectionError('The GitHub connection changed. Reload the page and continue.', 409, 'revision_conflict');
  } else if (!await getStore().createDocIfMissing(grantPath(session.orgId), grant)) {
    throw new ConnectionError('The GitHub connection changed. Reload the page and continue.', 409, 'revision_conflict');
  }
  // The return from GitHub finds this organization among the person's organizations, also while another one is active.
  await rememberOrganization(session.userId, session.orgId);
  const url = new URL(`https://github.com/apps/${config.slug}/installations/new`);
  url.searchParams.set('state', state);
  return { url: url.toString(), browser, maxAge: TTL_MS / 1000 };
}

/**
 * When this person opened the App installation from Typeroll and GitHub has not returned to the callback since,
 * or null. Only the last hour counts. Starting a sign-in replaces the installation grant.
 */
export async function pendingGithubInstallation(session: Pick<FullSession, 'orgId' | 'userId'>, now = Date.now()): Promise<number | null> {
  const grant = await getStore().getDoc<Authorization>(grantPath(session.orgId));
  if (!grant || grant.kind !== 'install' || grant.consumed || !ownGrant(grant, session)) return null;
  if (grant.revision !== (await getConnection(session.orgId, 'github')).revision) return null;
  const startedAt = grant.expires_at - TTL_MS;
  return now - startedAt < GITHUB_IDENTITY_TRUST_MS ? startedAt : null;
}

/**
 * What the Publishing page needs when the person comes back from GitHub without a callback: whether
 * Check again can use their proven GitHub identity, and whether an installation they started is pending.
 * Contains no identity or state values.
 */
export async function githubReturnState(session: Pick<FullSession, 'orgId' | 'userId'>, now = Date.now()) {
  const trusted = Boolean(trustedGithubIdentity(await storedGithubDiagnosis(session.orgId), session.userId, now));
  const started = await pendingGithubInstallation(session, now);
  return { recheck_available: trusted, installation_started_at: started === null ? null : new Date(started).toISOString() };
}

function othersSignIn(grant: Authorization) {
  const minutes = Math.max(1, Math.ceil((grant.expires_at - Date.now()) / 60_000));
  return new ConnectionError(`Another publishing admin is connecting GitHub for this organization right now. Try again in ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}, or ask them to finish first.`, 409, 'github_sign_in_in_progress');
}

/**
 * Installation callbacks are navigation only. A fresh PKCE exchange proves authority.
 * `setup_action=request` means a member asked the organization's owners to
 * install the App; nothing is installed yet, so the person waits for an owner.
 * Otherwise `installationId` is the account the person chose on GitHub: the
 * sign-in that follows considers only that installation.
 */
export async function resumeGithubInstallation(session: FullSession, input: { state: string; browser: string; setupAction?: string | null; installationId?: string | null }) {
  const attempt = await newAttempt(session);
  try {
    if (!/^install_[\w-]{43}$/.test(input.state)) throw unrecorded(githubBlocker('state_expired'));
    const revision = (await getConnection(session.orgId, 'github')).revision;
    const grant = /^[\w-]{43}$/.test(input.browser) ? await getStore().compareAndUpdateDoc<Authorization>(grantPath(session.orgId),
      current => current.kind === 'install' && !current.consumed && current.expires_at > Date.now()
        && ownGrant(current, session) && current.revision === revision
        && current.state_hash === hash(input.state) && current.browser_hash === hash(input.browser),
      { consumed: true }) : null;
    if (!grant) throw await expiredOrWrongBrowser(session, input.state, input.browser);
    attempt.stateHash = grant.state_hash;
    if (input.setupAction === 'request') {
      const diagnosis = await recordAttempt(session, attempt, { blockers: [githubBlocker('install_request_pending')] });
      return { owner: grant.owner, waiting: true as const, diagnosis };
    }
    return { owner: grant.owner, installationId: installationIdHint(input.installationId), intent: githubConnectIntent(grant.intent), waiting: false as const };
  } catch (error) { return failed(session, attempt, error); }
}

/**
 * The organization where this person started the GitHub flow that `state` belongs to, in this browser, or null.
 * Reads nothing but the person's own flows and consumes nothing. A return from GitHub continues there while another
 * organization is active, for example after signing in to Typeroll again. Expired and finished flows are found
 * too, so their result is shown where they started.
 */
export async function githubFlowOrganization(session: Pick<Session, 'userId' | 'orgId'>, input: { state: string; browser: string }): Promise<string | null> {
  if (!/^(install_)?[\w-]{43}$/.test(input.state) || !/^[\w-]{43}$/.test(input.browser)) return null;
  // Membership is not checked here: a flow in an organization where the person is no longer an owner or admin is
  // found, and then refused, instead of continuing in the active organization.
  const candidates = new Set([...(session.orgId ? [session.orgId] : []), ...await indexedOrganizationIds(session.userId)]);
  for (const orgId of candidates) {
    const grant = await getStore().getDoc<Authorization>(grantPath(orgId));
    if (grant && ownGrant(grant, { orgId, userId: session.userId }) && grant.state_hash === hash(input.state) && grant.browser_hash === hash(input.browser)) return orgId;
  }
  return null;
}

/**
 * A sign-in whose return reached Typeroll after the person's session ended. The OAuth code is not carried through
 * the Typeroll sign-in, so the sign-in cannot finish: close it (single use) without recording or connecting anything.
 */
export async function closeGithubSignIn(session: FullSession, input: { state: string; browser: string }): Promise<boolean> {
  if (!/^[\w-]{43}$/.test(input.state) || !/^[\w-]{43}$/.test(input.browser)) return false;
  return Boolean(await getStore().compareAndUpdateDoc<Authorization>(grantPath(session.orgId),
    current => current.kind !== 'install' && !current.consumed && ownGrant(current, session)
      && current.state_hash === hash(input.state) && current.browser_hash === hash(input.browser),
    { consumed: true, encrypted_verifier: null }));
}

/**
 * Start a PKCE sign-in. `installationId` binds it to the account the person chose on GitHub: only that
 * installation is evaluated and, when usable, connected. Right after an installation the person is
 * signed in to GitHub as the account that installed, so GitHub's account picker is skipped.
 */
export async function startGithubConnection(session: FullSession, owner = '',
  options: { installationId?: string; selectAccount?: boolean; intent?: GithubConnectIntent; confirmChoice?: boolean } = {}) {
  const config = githubConfiguration();
  if (owner && !/^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/i.test(owner)) throw new ConnectionError('Use the organization’s GitHub address name, such as moveria-ab, without spaces. You can also leave it blank and choose after signing in.');
  if (options.installationId !== undefined && !installationIdHint(options.installationId)) throw new ConnectionError('installation_id must be a GitHub installation id.', 400);
  const connection = await getConnection(session.orgId, 'github');
  await getStore().deleteDoc(choicePath(session.orgId));
  const state = nonce();
  const browser = nonce();
  const verifier = nonce();
  await getStore().setDoc(grantPath(session.orgId), {
    state_hash: hash(state), browser_hash: hash(browser), user_id: session.userId, org_id: session.orgId,
    expires_at: Date.now() + TTL_MS, consumed: false, owner, ...(options.installationId ? { installation_id: options.installationId } : {}),
    ...(options.intent ? { intent: options.intent } : {}), ...(options.confirmChoice ? { confirm_choice: true as const } : {}),
    revision: connection.revision, encrypted_verifier: sealCredentials(session.orgId, 'github', { verifier }),
  } satisfies Authorization);
  await rememberOrganization(session.userId, session.orgId);
  const url = new URL('https://github.com/login/oauth/authorize');
  url.search = new URLSearchParams({ client_id: config.clientId, redirect_uri: config.callback,
    state, code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256', allow_signup: 'false', ...(options.selectAccount === false ? {} : { prompt: 'select_account' }) }).toString();
  return { url: url.toString(), browser, maxAge: TTL_MS / 1000 };
}

// ─── Diagnosis bookkeeping ───────────────────────────────────────────────

interface Attempt {
  revision: string;
  connected: boolean;
  githubUser: { id: string; login: string } | null;
  /** Set only when this attempt's OAuth sign-in proved githubUser. */
  identity?: GithubIdentity;
  installations: GithubDiagnosisInstallation[];
  /** Grant that this attempt consumed; a newer sign-in replaces it and wins. */
  stateHash?: string;
}

async function newAttempt(session: FullSession): Promise<Attempt> {
  const connection = await getConnection(session.orgId, 'github');
  return { revision: connection.revision, connected: connection.status === 'connected', githubUser: null, installations: [] };
}

async function recordAttempt(session: FullSession, attempt: Attempt, input: { blockers?: GithubBlocker[]; choose?: boolean; connected?: boolean;
  revision?: string; selectionExpiresAt?: number; organization?: GithubConnectionDiagnosis }): Promise<GithubConnectionDiagnosis> {
  const diagnosis = composeDiagnosis({ revision: input.revision ?? attempt.revision, attemptedBy: session.userId, githubUser: attempt.githubUser,
    blockers: input.blockers, installations: attempt.installations, choose: input.choose, connected: input.connected ?? attempt.connected });
  if (attempt.stateHash) {
    // An older callback must not replace what a newer sign-in reports.
    const grant = await getStore().getDoc<Authorization>(grantPath(session.orgId));
    if (grant && grant.state_hash !== attempt.stateHash) return diagnosis;
  }
  await recordGithubDiagnosis(session.orgId, diagnosis, { userId: session.userId, selectionExpiresAt: input.selectionExpiresAt ?? null,
    ...(attempt.identity ? { identity: attempt.identity } : {}), ...(input.organization ? { organization: input.organization } : {}) });
  return diagnosis;
}

/**
 * A callback that matches no sign-in this person started in this browser. A
 * link to the callback can be opened from any site, so it records nothing.
 */
function unrecorded(blocker: GithubBlocker) {
  const error = new GithubFlowError(blocker);
  error.unrecorded = true;
  return error;
}

/** Record why an attempt stopped and rethrow it as a GithubFlowError carrying that diagnosis. */
async function failed(session: FullSession, attempt: Attempt, error: unknown): Promise<never> {
  const flow = error instanceof GithubFlowError ? error
    : new GithubFlowError(blockerFromError(error, { retry: 'sign_in', user: attempt.githubUser }), error instanceof ConnectionError ? error.status : 502);
  if (!flow.diagnosis && !flow.unrecorded) {
    try { flow.diagnosis = await recordAttempt(session, attempt, { blockers: [flow.blocker] }); }
    catch (error) { logSkipped('github-connection/failed/recordAttempt', error); /* The flow result is still returned; the card falls back to the connection state. */ }
  }
  throw flow;
}

/**
 * Distinguish a sign-in that returned to another browser from one that expired, without consuming anything.
 * A state this person never started is not recorded: it proves nothing about their sign-in.
 */
async function expiredOrWrongBrowser(session: FullSession, state: string, browser: string) {
  const grant = await getStore().getDoc<Authorization>(grantPath(session.orgId));
  if (!grant || !ownGrant(grant, session) || grant.state_hash !== hash(state)) return unrecorded(githubBlocker('state_expired'));
  const pending = !grant.consumed && grant.expires_at > Date.now();
  return new GithubFlowError(githubBlocker(pending && grant.browser_hash !== hash(browser) ? 'wrong_browser' : 'state_expired'));
}

/**
 * OAuth error parameters GitHub appends to the callback, mapped without echoing
 * them. Only the pending sign-in that this person started in this browser
 * records the result, once; any other request records nothing and returns null.
 */
export async function recordGithubCallbackError(session: FullSession, input: { error: string; state: string; browser: string }): Promise<GithubConnectionDiagnosis | null> {
  const attempt = await newAttempt(session);
  const grant = /^(install_)?[\w-]{43}$/.test(input.state) && /^[\w-]{43}$/.test(input.browser)
    ? await getStore().compareAndUpdateDoc<Authorization>(grantPath(session.orgId),
      current => !current.consumed && current.expires_at > Date.now() && ownGrant(current, session)
        && current.state_hash === hash(input.state) && current.browser_hash === hash(input.browser),
      { consumed: true, encrypted_verifier: null }) : null;
  if (!grant) return null;
  attempt.stateHash = grant.state_hash;
  const code = input.error === 'access_denied' ? 'oauth_cancelled'
    : ['redirect_uri_mismatch', 'application_suspended', 'incorrect_client_credentials'].includes(input.error) ? 'publisher_app_misconfigured'
    : 'github_unavailable';
  return recordAttempt(session, attempt, { blockers: [githubBlocker(code, { detail: code === 'publisher_app_misconfigured' ? 'GitHub rejected its sign-in settings' : undefined })] });
}

/** Record a callback failure that happened before any GitHub call, such as a missing cookie. */
export async function recordGithubFlowFailure(session: FullSession, error: unknown): Promise<GithubConnectionDiagnosis | undefined> {
  if (error instanceof GithubFlowError && error.diagnosis) return error.diagnosis;
  try { await failed(session, await newAttempt(session), error); } catch (flow) { return (flow as GithubFlowError).diagnosis; }
}

// ─── Installation evaluation ─────────────────────────────────────────────

export interface GithubChoice {
  owner: string; installation_id: string; account_id: string; account_type?: 'Organization' | 'User';
  /** Set when connecting this account replaces a previous one that sites depend on, and needs explicit confirmation. */
  account_change?: { from_account_id: string; from_owner: string; dependent_sites?: number };
}
export interface InstallationEvaluation {
  installations: GithubDiagnosisInstallation[];
  choices: GithubChoice[];
  /** Whether any installation is on an account the signed-in GitHub user owns. */
  ownsAny: boolean;
  /** Installations on accounts the signed-in GitHub user was proven to own. */
  owned: string[];
  /** Whether this evaluation followed Connect GitHub or Change, so a choice may replace the previous account without a question. */
  switchAllowed: boolean;
}

const REQUIRED: Array<[string, string[]]> = [['administration', ['write']], ['contents', ['write']]];
const grants = (value: unknown, accepted: string[]) => typeof value === 'string' && (accepted.includes(value) || (accepted.includes('read') && value === 'write'));

/**
 * Suspension, repository and permission problems of one installation, in a fixed order. "Only select repositories"
 * is usable: GitHub adds the repositories the App creates to the selection. `missingRepositories` names existing
 * repositories this organization depends on that the selection does not include; it is not asked for a suspended
 * installation, which cannot be read.
 */
export async function installationConfigurationBlockers(installation: any, context: BlockerContext,
  appPermissions: () => Promise<Record<string, string> | null>, missingRepositories?: () => Promise<string[]>): Promise<GithubBlocker[]> {
  const blockers: GithubBlocker[] = [];
  if (installation.suspended_at) blockers.push(githubBlocker('installation_suspended', context));
  else if (missingRepositories && installation.repository_selection !== 'all') {
    try {
      const missing = await missingRepositories();
      if (missing.length) blockers.push(githubBlocker('repository_not_selected', { ...context, repositories: missing }));
    } catch (error) { blockers.push(blockerFromError(error, context)); }
  }
  const missing = REQUIRED.filter(([name, accepted]) => !grants(installation.permissions?.[name], accepted)).map(([name]) => name);
  if (missing.length) {
    const app = await appPermissions();
    const notRequested = Boolean(app) && missing.some(name => !grants(app![name], REQUIRED.find(([key]) => key === name)![1]));
    blockers.push(githubBlocker(app && !notRequested ? 'permissions_update_pending' : 'permissions_missing',
      { ...context, permissions: missing.map(name => `${name[0].toUpperCase()}${name.slice(1)} (write)`), notRequested }));
  }
  return blockers;
}

/**
 * The existing repositories of this organization that a selected installation on `account` does not reach. Only
 * the account the organization already publishes with holds such repositories; another account gets new ones.
 */
export function dependentRepositoryCheck(orgId: string, current: Connection, account: { login: string; id: string },
  installation: any, client: () => Promise<ProviderClient>): (() => Promise<string[]>) | undefined {
  if (current.github && current.github.account_id !== account.id) return undefined;
  return () => missingDependentRepositories(installation, orgId, account, client);
}

/**
 * Explain every installation of the publisher App that GitHub showed for this
 * user. Each installation is checked independently: an SSO, permission or
 * transport failure on one never hides or aborts the others, and a rejected
 * installation never changes which usable ones are offered.
 */
export async function evaluateInstallations(input: {
  orgId: string; appId: string; user: { id: string | number; login: string }; current: Connection;
  /** The Typeroll user connecting. An organization that already holds an account is named only to its members. */
  userId?: string;
  installations: any[];
  /** Organization membership of the user, or null when GitHub reports none. Throws ProviderError. */
  membership: (installation: any) => Promise<any | null>;
  /** Permissions the publisher App requests, or null when unknown. */
  appPermissions: () => Promise<Record<string, string> | null>;
  /** A client with the installation's own token, to read which repositories a selected installation reaches. */
  installationClient?: (installation: any) => Promise<ProviderClient>;
  personalGrant: 'available' | 'expiring_tokens_disabled' | 'sign_in_required';
  retry: 'sign_in' | 'recheck';
  /** The person selected Connect GitHub or Change: another account may replace the previous one without a question. */
  switchAllowed?: boolean;
}): Promise<InstallationEvaluation> {
  const result: InstallationEvaluation = { installations: [], choices: [], ownsAny: false, owned: [], switchAllowed: Boolean(input.switchAllowed) };
  const userId = String(input.user.id);
  let requested: Promise<Record<string, string> | null> | undefined;
  const seen = new Set<string>();
  let dependents: GithubDependents | undefined;
  for (const installation of input.installations) {
    if (String(installation?.app_id) !== input.appId || !['Organization', 'User'].includes(installation.account?.type) ||
        !Number.isSafeInteger(installation.account?.id) || !Number.isSafeInteger(installation.id) ||
        typeof installation.account.login !== 'string' || !/^[a-z0-9-]+$/i.test(installation.account.login)) continue;
    const installationId = String(installation.id);
    if (seen.has(installationId)) continue;
    seen.add(installationId);
    const account = { login: installation.account.login as string, type: installation.account.type as 'Organization' | 'User', id: String(installation.account.id) };
    const blockers: GithubBlocker[] = [];
    let owner: boolean | null = null;
    const context = (): BlockerContext => ({ account, installationId, owner: owner === true, user: input.user, retry: input.retry });
    try {
      if (account.type === 'User') {
        owner = account.id === userId && account.login.toLowerCase() === input.user.login.toLowerCase();
        if (!owner) blockers.push(githubBlocker('other_users_personal_account', context()));
      } else if (!grants(installation.permissions?.members, ['read'])) {
        blockers.push(githubBlocker('membership_unverifiable', context()));
      } else {
        const membership = await input.membership(installation);
        owner = membership?.state === 'active' && membership.role === 'admin' && String(membership.user?.id) === userId && String(membership.organization?.id) === account.id;
        if (!owner) blockers.push(githubBlocker('not_org_owner', context()));
      }
    } catch (error) {
      // SSO, rate limits and outages affect only this installation.
      blockers.push(blockerFromError(error, context()));
    }
    // Installation settings and claims by other Typeroll organizations are shown only to a proven owner of the account.
    if (owner) {
      result.ownsAny = true;
      result.owned.push(installationId);
      try {
        const client = input.installationClient;
        blockers.push(...await installationConfigurationBlockers(installation, context(), () => requested ??= input.appPermissions().catch(fallBack('github-connection/evaluateInstallations/appPermissions', null)),
          client && dependentRepositoryCheck(input.orgId, input.current, account, installation, () => client(installation))));
        // Any Organization's saved connection holds its account, also one saved before claims existed.
        const holder = await githubAccountHolder(account.id, input.orgId);
        if (holder && holder !== input.orgId) {
          const member = input.userId ? await organizationMembership(input.userId, holder) : null;
          blockers.push(githubBlocker('claimed_by_other_organization', { ...context(), claimedBy: member ? { name: member.name } : null }));
        }
        if (account.type === 'User' && input.personalGrant === 'expiring_tokens_disabled') blockers.push(githubBlocker('expiring_tokens_disabled', context()));
      } catch (error) { blockers.push(blockerFromError(error, context())); }
    }
    const previous = input.current.github;
    let accountChange: GithubChoice['account_change'];
    // Another account than the one this organization used: switch without asking only after Connect GitHub or
    // Change, and only while nothing depends on the previous account. Otherwise ask one question that names both
    // accounts. Only for an account the person may connect.
    if (previous && previous.account_id !== account.id && !blockers.length) {
      dependents ??= await githubDependents(input.orgId, previous);
      if (dependents.sites > 0 || dependents.build_engine || !input.switchAllowed) {
        blockers.push(githubBlocker('locked_to_account', { ...context(), sites: dependents.sites, buildEngine: dependents.build_engine,
          previous: { login: previous.owner, id: previous.account_id, type: previous.account_type ?? 'Organization', connected: input.current.status === 'connected' } }));
        accountChange = { from_account_id: previous.account_id, from_owner: previous.owner, dependent_sites: dependents.sites };
      }
    }
    const usable = blockers.length === 0;
    result.installations.push({ installation_id: installationId, account, usable, blockers });
    const choice: GithubChoice = { owner: account.login, installation_id: installationId, account_id: account.id, account_type: account.type };
    if (usable) result.choices.push(choice);
    else if (accountChange && blockers.length === 1) result.choices.push({ ...choice, account_change: accountChange });
  }
  return result;
}

/**
 * The top-level reason when nothing can be connected right away. It is always present, so the person always has a
 * next step of their own (choose or install on an account they own), and an unrelated installation never becomes
 * the next step. A fix for an account the person owns still ranks first.
 */
export function unusableBlocker(evaluation: Pick<InstallationEvaluation, 'installations' | 'owned'>, chosen = false): GithubBlocker {
  const owned = evaluation.installations.filter(item => evaluation.owned.includes(item.installation_id));
  // An account that already publishes for another organization is not something to fix here.
  const fixable = owned.some(item => item.blockers.some(blocker => !TAKEN_ACCOUNT_CODES.has(blocker.code)));
  return githubBlocker('no_installation', { fallback: fixable ? 'owned_blocked' : chosen ? 'chosen' : owned.length ? 'owned_taken' : 'none_owned' });
}
const TAKEN_ACCOUNT_CODES = new Set<string>(['claimed_by_other_organization']);

export interface GithubDependents {
  /** Sites whose repositories are in the previous account, including sites a transfer or deletion is still working on. */
  sites: number;
  /** The GitHub build engine runs in the previous account's installation. */
  build_engine: boolean;
}

/**
 * What still uses this organization's previous GitHub account, so switching accounts asks first:
 * customer-publishing sites with a repository or a deployment, or that a transfer or a deletion is working on;
 * sites that left in a transfer whose generated repository is still to be deleted from that account; and a
 * GitHub build engine bound to its installation.
 */
export async function githubDependents(orgId: string, previous: NonNullable<Connection['github']>): Promise<GithubDependents> {
  const store = getStore();
  let sites = 0;
  for (const site of await store.listDocs<Site>(paths.sites(orgId))) {
    if (!usesCustomerPublishing(site)) continue;
    if (site.git_repository || site.transfer || site.lifecycle?.deletion || (await store.listDocs(paths.deploys(orgId, site.id), { limit: 1 })).length) sites++;
  }
  const transfers = await store.listDocs<SiteTransfer>(siteTransferPaths.transfers(), { filters: [{ field: 'source_org_id', op: '==', value: orgId }] });
  for (const transfer of transfers) {
    const repository = transfer.cleanup?.plan?.git_repository;
    const item = transfer.cleanup?.items?.find(entry => entry.kind === 'git_repository');
    if (repository && item && (item.status === 'pending' || item.status === 'waiting') && repository.owner.toLowerCase() === previous.owner.toLowerCase()) sites++;
  }
  const engine = await store.getDoc<EngineConfiguration>(engineConfigurationPath(orgId, 'github'));
  const bound = (config: Pick<EngineConfiguration, 'status' | 'installation_id'> | null | undefined) =>
    Boolean(config && config.status !== 'disabled' && config.installation_id === previous.installation_id);
  return { sites, build_engine: bound(engine) || bound(engine?.previous) };
}

// ─── OAuth callback ──────────────────────────────────────────────────────

export async function finishGithubConnection(session: FullSession, input: { state: string; browser: string; code: string }, fetchImpl: typeof fetch = fetch) {
  const attempt = await newAttempt(session);
  try {
    const config = githubConfiguration();
    if (!/^[\w-]{43}$/.test(input.state) || !input.code || input.code.length > 1024) throw unrecorded(githubBlocker('state_expired'));
    // Consume before exchanging the code. Single-use even on provider failure.
    const grant = /^[\w-]{43}$/.test(input.browser) ? await getStore().compareAndUpdateDoc<Authorization>(grantPath(session.orgId),
      (value) => !value.consumed && value.expires_at > Date.now() && ownGrant(value, session) &&
        value.state_hash === hash(input.state) && value.browser_hash === hash(input.browser),
      { consumed: true, encrypted_verifier: null }) : null;
    if (!grant?.encrypted_verifier) throw await expiredOrWrongBrowser(session, input.state, input.browser);
    attempt.revision = grant.revision;
    attempt.stateHash = grant.state_hash;
    const { verifier } = openCredentials<{ verifier: string }>(session.orgId, 'github', grant.encrypted_verifier);
    const tokenResponse = await exchangeCode(config, input.code, verifier, fetchImpl);
    // Organization tokens prove owner authority only. Personal tokens also authorize repository creation and are encrypted after verification.
    const userClient = createProviderClient('GitHub', tokenResponse.access_token, fetchImpl);
    const user = await userClient('/user');
    if (!Number.isSafeInteger(user.id) || !/^[a-z0-9-]+$/i.test(user.login)) throw new GithubFlowError(githubBlocker('github_unavailable'), 502);
    attempt.githubUser = { id: String(user.id), login: user.login };
    attempt.identity = { user: attempt.githubUser, verifiedAt: Date.now() };
    const listed: any[] = [];
    for (let page = 1; page <= 20; page++) {
      const result = await userClient(`/user/installations?per_page=100&page=${page}`);
      if (!Array.isArray(result.installations)) throw new GithubFlowError(githubBlocker('github_unavailable'), 502);
      listed.push(...result.installations.filter((item: any) => String(item?.app_id) === config.appId
        && (!grant.owner || item.account?.login?.toLowerCase() === grant.owner.toLowerCase())
        // Bound to the account the person chose on GitHub: no other installation is shown or connected.
        && (!grant.installation_id || String(item.id) === grant.installation_id)));
      if (result.installations.length < 100) break;
    }
    const chosen = Boolean(grant.installation_id);
    if (!listed.length) throw new GithubFlowError(unusableBlocker({ installations: [], owned: [] }, chosen));
    let personal: GithubUserGrant | undefined;
    let personalGrant: 'available' | 'expiring_tokens_disabled' = 'available';
    if (listed.some(item => item.account?.type === 'User')) {
      try { personal = githubUserGrant(tokenResponse, String(user.id)); }
      catch (error) { if (error instanceof ConnectionError && error.code === 'github_expiring_authorization_required') personalGrant = 'expiring_tokens_disabled'; else throw error; }
    }
    const current = await getConnection(session.orgId, 'github');
    const evaluation = await evaluateInstallations({
      orgId: session.orgId, userId: session.userId, appId: config.appId, user, current, installations: listed, personalGrant, retry: 'sign_in',
      switchAllowed: Boolean(githubConnectIntent(grant.intent)),
      membership: installation => userClient(`/orgs/${encodeURIComponent(installation.account.login)}/memberships/${encodeURIComponent(user.login)}`, { missing: true }),
      appPermissions: async () => (await githubAppClient(config, fetchImpl)('/app'))?.permissions ?? null,
      installationClient: async installation => createProviderClient('GitHub', (await githubAppClient(config, fetchImpl)(
        `/app/installations/${encodeURIComponent(String(installation.id))}/access_tokens`, { method: 'POST', body: {} })).token, fetchImpl),
    });
    attempt.installations = evaluation.installations;
    // "Check again" may re-read exactly the accounts GitHub showed this person.
    attempt.identity.accounts = evaluation.installations.map(item => ({ login: item.account.login, type: item.account.type, origin: 'oauth' as const }));
    return await concludeEvaluation(session, attempt, evaluation, grant.revision, fetchImpl, personal, chosen, grant.confirm_choice === true);
  } catch (error) { return failed(session, attempt, error); }
}

async function exchangeCode(config: ReturnType<typeof githubConfiguration>, code: string, verifier: string, fetchImpl: typeof fetch) {
  let response: Response, body: any;
  try {
    response = await withoutRedirects(fetchImpl)('https://github.com/login/oauth/access_token', {
      method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(30_000),
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'User-Agent': PROVIDER_USER_AGENT },
      body: JSON.stringify({ client_id: config.clientId, client_secret: config.clientSecret,
        code, redirect_uri: config.callback, code_verifier: verifier }),
    });
    body = await response.json();
  } catch { throw new GithubFlowError(githubBlocker('github_unavailable'), 502); }
  if (response.ok && !body?.error && typeof body?.access_token === 'string' && body.access_token) return body;
  // Only GitHub's fixed error identifiers are interpreted; descriptions are never shown.
  if (['bad_verification_code', 'invalid_grant'].includes(body?.error)) throw new GithubFlowError(githubBlocker('state_expired'));
  if (['incorrect_client_credentials', 'redirect_uri_mismatch', 'unverified_user_email', 'application_suspended'].includes(body?.error)) {
    throw new GithubFlowError(githubBlocker('publisher_app_misconfigured', { detail: 'GitHub rejected its sign-in settings' }), 503);
  }
  throw new GithubFlowError(githubBlocker(response.status === 429 ? 'github_rate_limited' : 'github_unavailable'), 502);
}

/**
 * Connect a single usable installation, or keep proven choices for an explicit selection. `confirm`: nothing tied
 * the installation to this organization (a return without Typeroll's state), so even a single usable account waits
 * for the person to confirm it here.
 */
async function concludeEvaluation(session: FullSession, attempt: Attempt, evaluation: InstallationEvaluation, revision: string,
  fetchImpl: typeof fetch, personal?: GithubUserGrant, chosen = false, confirm = false): Promise<'connected' | 'select'> {
  const { choices } = evaluation;
  if (!choices.length) {
    const blockers = [unusableBlocker(evaluation, chosen)];
    // The error names the most specific reason, such as the claim on the chosen account; the recorded diagnosis
    // keeps the person's own next step as its primary action.
    const reasons = evaluation.installations.flatMap(item => item.blockers);
    const error = new GithubFlowError(reasons.find(blocker => blocker.action === primaryAction(reasons)) ?? reasons[0] ?? blockers[0]);
    error.diagnosis = await recordAttempt(session, attempt, { blockers });
    throw error;
  }
  if (!confirm && choices.length === 1 && !choices[0].account_change) {
    const choice = choices[0];
    await saveGithubChoice(session, choice, revision, fetchImpl, { tokens: choice.account_type === 'User' ? personal : undefined, switchAllowed: evaluation.switchAllowed });
    await recordConnected(session, attempt);
    return 'connected';
  }
  // Store proven choices and an encrypted grant only when a personal account is offered.
  const expiresAt = await storeGithubSelection(session, attempt.identity!, revision, choices,
    personal && choices.some(choice => choice.account_type === 'User') ? sealCredentials(session.orgId, 'github', personal) : null, evaluation.switchAllowed);
  await recordAttempt(session, attempt, { choose: choices.length > 1 || (confirm && choices.some(choice => !choice.account_change)), selectionExpiresAt: expiresAt });
  return 'select';
}

async function recordConnected(session: FullSession, attempt: Attempt) {
  const connection = await getConnection(session.orgId, 'github');
  // The person who connected still sees the attempt's other installations. Everyone else sees only the saved one.
  await recordAttempt(session, { ...attempt, stateHash: undefined, installations: attempt.installations.map(item =>
    item.installation_id === connection.github?.installation_id ? { ...item, usable: true, blockers: [] } : item) },
  { connected: true, revision: connection.revision, organization: synthesizedDiagnosis(connection) });
}

// ─── Account selection and saving ───────────────────────────────────────

interface GithubSelection {
  user_id: string; github_user: { id: number; login: string }; revision: string;
  /** The organization the choices were made for. A selection without it offers nothing. */
  org_id: string;
  /** When OAuth proved github_user. Organization ownership is re-verified for that identity at most an hour later. */
  identity_verified_at: number;
  /** The choices followed Connect GitHub or Change: one may replace the previous account without a question. */
  switch_allowed?: boolean;
  expires_at: number; consumed: boolean; choices: GithubChoice[]; encrypted_tokens?: string | null;
}
const choicePath = (orgId: string) => `organizations/${orgId}/publishing_authorizations/github_selection`;
export async function githubChoices(session: FullSession): Promise<GithubChoice[]> {
  const selection = await getStore().getDoc<GithubSelection>(choicePath(session.orgId));
  if (!selection || selection.consumed || !ownGrant(selection, session) || selection.expires_at <= Date.now()) return [];
  if ((await getConnection(session.orgId, 'github')).revision !== selection.revision) return [];
  return selection.choices;
}

/**
 * Store proven choices, bound to this Typeroll user, organization and revision. A choice expires after
 * 10 minutes, and never later than an hour after OAuth proved the identity it was made for. Returns the expiry.
 */
export async function storeGithubSelection(session: Pick<FullSession, 'orgId' | 'userId'>, identity: GithubIdentity, revision: string,
  choices: GithubChoice[], encryptedTokens: string | null = null, switchAllowed = false): Promise<number> {
  const expiresAt = Math.min(Date.now() + TTL_MS, identity.verifiedAt + GITHUB_IDENTITY_TRUST_MS);
  await getStore().setDoc(choicePath(session.orgId), { user_id: session.userId, org_id: session.orgId, github_user: { id: Number(identity.user.id), login: identity.user.login },
    revision, identity_verified_at: identity.verifiedAt, expires_at: expiresAt, consumed: false, choices, encrypted_tokens: encryptedTokens, switch_allowed: switchAllowed } satisfies GithubSelection);
  return expiresAt;
}

/**
 * "Keep <previous account>": close this person's open account choice without connecting anything. The connection
 * and other people's attempts are untouched; the person's card shows the saved connection again.
 */
export async function dismissGithubChoice(session: FullSession): Promise<GithubConnectionDiagnosis> {
  await getStore().compareAndUpdateDoc<GithubSelection>(choicePath(session.orgId), value => ownGrant(value, session),
    { consumed: true, encrypted_tokens: null });
  const connection = await getConnection(session.orgId, 'github');
  const diagnosis = synthesizedDiagnosis(connection, session.userId);
  await recordGithubDiagnosis(session.orgId, diagnosis, { userId: session.userId });
  return diagnosis;
}

export async function selectGithubOrganization(session: FullSession, installationId: string, fetchImpl: typeof fetch = fetch,
  options: { confirmAccountChange?: string } = {}) {
  const peek = await getStore().getDoc<GithubSelection>(choicePath(session.orgId));
  const wanted = peek && ownGrant(peek, session) ? peek.choices?.find(value => value.installation_id === installationId) : undefined;
  // A replacement of a previous account must name that account. A missing confirmation consumes and records nothing.
  if (wanted?.account_change && options.confirmAccountChange !== wanted.account_change.from_account_id) {
    throw new ConnectionError(`Confirm that ${wanted.owner} replaces the previously connected GitHub account ${wanted.account_change.from_owner}.`, 409, 'account_change_confirmation_required');
  }
  const attempt = await newAttempt(session);
  try {
    const selection = await getStore().compareAndUpdateDoc<GithubSelection>(choicePath(session.orgId),
      value => !value.consumed && ownGrant(value, session) && value.expires_at > Date.now()
        && Date.now() - value.identity_verified_at < GITHUB_IDENTITY_TRUST_MS
        && value.choices.some(choice => choice.installation_id === installationId), { consumed: true, encrypted_tokens: null });
    if (!selection) throw new GithubFlowError({ ...githubBlocker('state_expired'), message: 'Your GitHub selection expired. Connect GitHub again or select Check again.' });
    attempt.githubUser = { id: String(selection.github_user.id), login: selection.github_user.login };
    attempt.revision = selection.revision;
    const choice = selection.choices.find(value => value.installation_id === installationId)!;
    const config = githubConfiguration();
    let tokens: GithubUserGrant | undefined;
    if (choice.account_type === 'User') {
      if (choice.account_id !== String(selection.github_user.id) || !selection.encrypted_tokens) throw new GithubFlowError(githubBlocker('other_users_personal_account', { account: { login: choice.owner, type: 'User', id: choice.account_id } }), 403);
      tokens = openCredentials<GithubUserGrant>(session.orgId, 'github', selection.encrypted_tokens);
      if (tokens.expires_at <= Date.now() || tokens.user_id !== choice.account_id) throw new GithubFlowError(githubBlocker('state_expired'));
      const user = await createProviderClient('GitHub', tokens.access_token, fetchImpl)('/user');
      if (String(user.id) !== choice.account_id || user.login?.toLowerCase() !== choice.owner.toLowerCase()) throw new GithubFlowError(githubBlocker('other_users_personal_account', { account: { login: choice.owner, type: 'User', id: choice.account_id } }), 403);
    } else {
      // Ownership is re-verified with App authority: the person's GitHub identity was proven by OAuth, the role is checked now.
      const { github } = await installationClient(config, choice, fetchImpl);
      const organization = { login: choice.owner, type: 'Organization' as const, id: choice.account_id };
      let membership: any;
      try { membership = await github(`/orgs/${encodeURIComponent(choice.owner)}/memberships/${encodeURIComponent(selection.github_user.login)}`, { missing: true }); }
      catch (error) {
        if (error instanceof ProviderError && error.status === 403 && !error.rateLimited) throw new GithubFlowError(githubBlocker('membership_unverifiable', { account: organization, installationId }), 403);
        throw error;
      }
      if (membership?.state !== 'active' || membership.role !== 'admin' || membership.user?.id !== selection.github_user.id || String(membership.organization?.id) !== choice.account_id) {
        throw new GithubFlowError(githubBlocker('not_org_owner', { account: organization, installationId, user: selection.github_user }), 403);
      }
    }
    await saveGithubChoice(session, choice, selection.revision, fetchImpl,
      { tokens, confirmedReplacement: choice.account_change ? options.confirmAccountChange : undefined, switchAllowed: selection.switch_allowed === true });
    await recordConnected(session, attempt);
  } catch (error) { return failed(session, attempt, error); }
}

/** App-authority client for an installation, explaining configuration problems as blockers. */
async function installationClient(config: ReturnType<typeof githubConfiguration>, choice: GithubChoice, fetchImpl: typeof fetch): Promise<{ github: ProviderClient; installation: any }> {
  const app = githubAppClient(config, fetchImpl);
  let installation: any;
  try { installation = await app(`/app/installations/${encodeURIComponent(choice.installation_id)}`); }
  catch (error) {
    if ((error as { status?: number }).status === 401) throw new GithubFlowError(githubBlocker('publisher_app_misconfigured', { detail: 'GitHub rejected the App credentials' }), 503);
    throw error;
  }
  const account = { login: choice.owner, type: choice.account_type ?? 'Organization', id: choice.account_id } as const;
  const context = { account, installationId: choice.installation_id, owner: true };
  if (String(installation?.id) !== choice.installation_id || String(installation.app_id) !== config.appId || installation.account?.type !== account.type ||
      String(installation.account?.id) !== account.id || installation.account?.login?.toLowerCase() !== account.login.toLowerCase()) {
    throw new ConnectionError('GitHub account identity changed', 409, 'revision_conflict');
  }
  if (installation.suspended_at) throw new GithubFlowError(githubBlocker('installation_suspended', context));
  const missing = REQUIRED.filter(([name, accepted]) => !grants(installation.permissions?.[name], accepted)).map(([name]) => `${name[0].toUpperCase()}${name.slice(1)} (write)`);
  if (missing.length) throw new GithubFlowError(githubBlocker('permissions_missing', { ...context, permissions: missing }));
  // Defense in depth: the shared assertion used by every publishing path.
  assertInstallation(installation, { appId: config.appId, installationId: choice.installation_id, owner: choice.owner, accountId: choice.account_id, accountType: account.type });
  const access = await app(`/app/installations/${encodeURIComponent(choice.installation_id)}/access_tokens`, { method: 'POST', body: {} });
  return { github: createProviderClient('GitHub', access.token, fetchImpl), installation };
}

async function saveGithubChoice(session: FullSession, choice: GithubChoice, revision: string, fetchImpl: typeof fetch,
  options: { tokens?: GithubUserGrant; confirmedReplacement?: string; switchAllowed?: boolean } = {}) {
  const { tokens, confirmedReplacement } = options;
  const config = githubConfiguration();
  const { owner, installation_id: installationId, account_id: accountId } = choice;
  // Revalidate with app authority before accepting the installation for publishing.
  const { github, installation } = await installationClient(config, choice, fetchImpl);
  const account = await github(`/${choice.account_type === 'User' ? 'users' : 'orgs'}/${encodeURIComponent(owner)}`);
  if (String(account.id) !== accountId || (choice.account_type === 'User' && (account.type !== 'User' || tokens?.user_id !== accountId))) throw new ConnectionError('GitHub account identity changed', 409, 'revision_conflict');
  const current = await getConnection(session.orgId, 'github');
  // With "Only select repositories", every existing repository this organization relies on must be selected.
  // Checked again here: a site may have published, or the selection changed, since the choice was offered.
  const check = dependentRepositoryCheck(session.orgId, current, { login: owner, id: accountId }, installation, async () => github);
  const missing = check ? await check() : [];
  if (missing.length) {
    throw new GithubFlowError(githubBlocker('repository_not_selected', { account: { login: owner, type: choice.account_type ?? 'Organization', id: accountId },
      installationId, owner: true, repositories: missing }));
  }
  const same = current.github?.account_id === accountId && current.github.installation_id === installationId && current.github.app_id === config.appId;
  // Saving the connection that already exists is not a conflict. A personal account's renewed
  // authorization is still saved: it belongs to the same, already connected account.
  if (current.status === 'connected' && same && current.revision !== revision) {
    if (!tokens) return;
    revision = current.revision;
  }
  if (current.github && current.github.account_id !== accountId && confirmedReplacement !== current.github.account_id) {
    // Another account replaces the previous one without a question only after Connect GitHub or Change, and only
    // while nothing depends on the previous account; otherwise the person confirms which account it replaces.
    // Counted again here: a site may have published meanwhile.
    const dependents = await githubDependents(session.orgId, current.github);
    if (dependents.sites > 0 || dependents.build_engine || !options.switchAllowed) {
      throw new GithubFlowError(githubBlocker('locked_to_account', { account: { login: owner, type: choice.account_type ?? 'Organization', id: accountId }, installationId,
        sites: dependents.sites, buildEngine: dependents.build_engine,
        previous: { login: current.github.owner, id: current.github.account_id, type: current.github.account_type ?? 'Organization', connected: current.status === 'connected' } }));
    }
  }
  if (current.revision !== revision) throw new ConnectionError('The connection changed. Reload the page and try again.', 409, 'revision_conflict');
  await claimAccount(session.orgId, 'github', accountId);
  const now = new Date().toISOString();
  await saveConnection(session.orgId, 'github', revision, {
    status: 'connected', connected_at: now, connected_by: session.userId,
    // The earliest known connection of this account: kept while the same account reconnects. Older connections only
    // recorded their latest connected_at, so that stands in for it.
    first_connected_at: current.github?.account_id === accountId ? current.first_connected_at ?? current.connected_at ?? now : now,
    github: { app_id: config.appId, installation_id: installationId, account_id: accountId, owner, ...(choice.account_type === 'User' ? { account_type: 'User' as const } : {}) },
    encrypted_credentials: tokens ? sealCredentials(session.orgId, 'github', tokens) : null, refresh_lease: null, github_authorization_required: false,
  });
}
