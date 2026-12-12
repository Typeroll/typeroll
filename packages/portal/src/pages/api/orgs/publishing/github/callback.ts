import type { APIRoute } from 'astro';
import {
  CALLBACK_PATH, closeGithubSignIn, finishGithubConnection, GITHUB_COOKIE, githubFlowOrganization, GithubFlowError, installationIdHint,
  recordGithubCallbackError, recordGithubFlowFailure, resumeGithubInstallation, startGithubConnection,
} from '../../../../../lib/publishing/github-connection';
import { publishingAdmin, publishingAdminIn } from '../../../../../lib/publishing/http';
import { portalCookiesSecure } from '../../../../../lib/local-e2e';
import { getSession } from '../../../../../lib/auth';
import { organizationMembership, rememberOrganization, selectOrganization } from '../../../../../lib/organization-session';

const SETTINGS = '/app/settings/publishing';
const redirect = (location: string) => new Response(null, { status: 303, headers: { Location: location,
  'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' } });

// The result is persisted as the organization's GitHub diagnosis. The query
// parameter only tells the page that the person has just returned.
// `state_expired` means the request matched no sign-in this person started in
// this browser; it can come from a link on any site, so nothing is recorded.
//
// The publisher App's Setup URL is this callback. GitHub passes `state` back only
// when the installation started from Typeroll's installations/new link. With a
// matching state, `installation_id` names the account the person chose on GitHub:
// the PKCE sign-in that follows is bound to that one installation and connects
// it when the person owns it. A setup return without a matching state (installed
// or updated from GitHub directly, or an installation link that expired) proves
// nothing and nothing is recorded or consumed. `installation_returned` makes the
// card ask whether to connect the account the person chose to the active
// organization, naming both; nothing tied the installation to it, so only that
// explicit answer connects. `install_requested` explains that an owner must
// approve the request.
//
// A flow belongs to the organization where the person started it. A return while
// another organization is active (another tab, or a new Typeroll sign-in that
// opened the default organization) continues in the starting organization and
// makes it active again, as the organization switcher would, when the person is
// still an owner or admin there. Otherwise it ends with `state_expired` and
// nothing is saved anywhere.
const setupReturn = (action: string | null, installationId?: string) => action === 'request' ? 'install_requested'
  : `installation_returned${installationId ? `&installation_id=${installationId}` : ''}`;

/**
 * Where to come back to after signing in to Typeroll again: this callback with the values that continue the flow.
 * The browser-binding cookie is kept, so state, browser and PKCE checks still hold. GitHub's OAuth code is left out:
 * it must not enter the sign-in page's address, history or logs, so a sign-in returned without a Typeroll session
 * cannot finish and ends in the organization where it started with "signed out, nothing changed". An installation
 * return carries no code and continues completely.
 */
function resumeAfterSignIn(parameters: URLSearchParams) {
  const kept = new URLSearchParams();
  for (const name of ['state', 'setup_action', 'installation_id', 'error']) {
    const value = parameters.get(name);
    if (value && value.length <= 256 && /^[\w.-]+$/.test(value)) kept.set(name, value);
  }
  // Only a sign-in's code matters; GitHub may also add one to an installation return, which continues without it.
  if (parameters.has('code') && kept.has('state') && !kept.get('state')!.startsWith('install_')) kept.set('signed_out', '1');
  const query = kept.toString();
  return `${CALLBACK_PATH}${query ? `?${query}` : ''}`;
}

export const GET: APIRoute = async (context) => {
  const parameters = context.url.searchParams;
  const session = await getSession(context.cookies);
  // The Typeroll session ended while the person was on GitHub. Sign in, then come back here to continue.
  if (!session) return redirect(`/login?next=${encodeURIComponent(resumeAfterSignIn(parameters))}`);
  const state = parameters.get('state') ?? '';
  const setupAction = parameters.get('setup_action');
  const oauthError = parameters.get('error');
  const installationId = installationIdHint(parameters.get('installation_id'));
  const browser = context.cookies.get(GITHUB_COOKIE)?.value ?? '';
  const endCookie = () => context.cookies.delete(GITHUB_COOKIE, { path: '/api/orgs/publishing/github' });
  // A flow continues only in the organization where it started.
  const started = state ? await githubFlowOrganization(session, { state, browser }) : null;
  let guard: Awaited<ReturnType<typeof publishingAdmin>>;
  if (started && started !== session.orgId) {
    guard = await publishingAdminIn(session, started);
    // No longer an owner or admin where it started: nothing is saved, here or there.
    if (!guard.ok || !await organizationMembership(session.userId, started)) { endCookie(); return redirect(`${SETTINGS}?github=state_expired#github`); }
    if (session.orgId) await rememberOrganization(session.userId, session.orgId);
    await rememberOrganization(session.userId, started);
    selectOrganization(context.cookies, session.userId, started);
  } else {
    guard = await publishingAdmin(context);
    if (!guard.ok) return guard.response;
  }
  // Leaves any pending sign-in or installation of this browser untouched.
  if (!state && !oauthError && (setupAction !== null || parameters.has('installation_id'))) return redirect(`${SETTINGS}?github=${setupReturn(setupAction, installationId)}#github`);
  let result = 'retryable_error';
  let continuing = false;
  try {
    if (parameters.get('signed_out') === '1' && state && !state.startsWith('install_') && !oauthError) {
      // The sign-in came back while the person was signed out of Typeroll; its code was not carried through sign-in.
      result = await closeGithubSignIn(guard.value, { state, browser }) ? 'session_expired' : 'state_expired';
    } else if (oauthError) {
      result = (await recordGithubCallbackError(guard.value, { error: oauthError, state, browser }))?.outcome ?? 'state_expired';
    } else if (state.startsWith('install_')) {
      const resumed = await resumeGithubInstallation(guard.value, { state, browser, setupAction, installationId });
      if (resumed.waiting) {
        result = resumed.diagnosis.outcome;
      } else {
        // Do not exchange GitHub's installation-time code: that implicit authorization did not carry our PKCE
        // challenge. The sign-in proves who the person is and is bound to the installation they chose; GitHub
        // skips its account picker, because the person is signed in as the account that just installed.
        const next = await startGithubConnection(guard.value, resumed.owner,
          { ...(resumed.installationId ? { installationId: resumed.installationId, selectAccount: false } : {}), intent: resumed.intent });
        context.cookies.set(GITHUB_COOKIE, next.browser, { path: '/api/orgs/publishing/github', httpOnly: true,
          secure: portalCookiesSecure() || context.url.protocol === 'https:', sameSite: 'lax', maxAge: next.maxAge });
        continuing = true;
        return redirect(next.url);
      }
    } else {
      const finished = await finishGithubConnection(guard.value, { state, code: parameters.get('code') ?? '', browser });
      result = finished === 'select' ? 'choose' : 'connected';
    }
  } catch (error) {
    // Neither provider responses nor the OAuth code enter HTML, logs, or redirects.
    const diagnosis = error instanceof GithubFlowError ? error.diagnosis : await recordGithubFlowFailure(guard.value, error);
    result = diagnosis?.outcome ?? (error instanceof GithubFlowError && error.unrecorded ? 'state_expired' : 'retryable_error');
    // An installation return that matches no installation this browser started still means the person was installing.
    if (result === 'state_expired' && state.startsWith('install_') && setupAction !== null) result = setupReturn(setupAction, installationId);
  } finally { if (!continuing) endCookie(); }
  return redirect(`${SETTINGS}?github=${result}#github`);
};
