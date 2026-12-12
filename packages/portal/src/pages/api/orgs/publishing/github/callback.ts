import type { APIRoute } from 'astro';
import {
  finishGithubConnection, GITHUB_COOKIE, GithubFlowError, installationIdHint, recordGithubCallbackError, recordGithubFlowFailure,
  resumeGithubInstallation, startGithubConnection,
} from '../../../../../lib/publishing/github-connection';
import { publishingAdmin } from '../../../../../lib/publishing/http';
import { portalCookiesSecure } from '../../../../../lib/local-e2e';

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
// card run Check again with the person's own proven identity, passing the
// installation id on as a hint that is explained only to a proven owner;
// `install_requested` explains that an owner must approve the request.
const setupReturn = (action: string | null, installationId?: string) => action === 'request' ? 'install_requested'
  : `installation_returned${installationId ? `&installation_id=${installationId}` : ''}`;

export const GET: APIRoute = async (context) => {
  const guard = await publishingAdmin(context);
  if (!guard.ok) {
    // The Typeroll session ended while the person was on GitHub. Nothing can be
    // completed without it; send them to sign in and back to the GitHub card.
    if (guard.response.status === 401) {
      context.cookies.delete(GITHUB_COOKIE, { path: '/api/orgs/publishing/github' });
      return redirect(`/login?next=${encodeURIComponent(`${SETTINGS}?github=session_expired#github`)}`);
    }
    return guard.response;
  }
  const parameters = context.url.searchParams;
  const state = parameters.get('state') ?? '';
  const setupAction = parameters.get('setup_action');
  const oauthError = parameters.get('error');
  const installationId = installationIdHint(parameters.get('installation_id'));
  // Leaves any pending sign-in or installation of this browser untouched.
  if (!state && !oauthError && (setupAction !== null || parameters.has('installation_id'))) return redirect(`${SETTINGS}?github=${setupReturn(setupAction, installationId)}#github`);
  let result = 'retryable_error';
  let continuing = false;
  try {
    const browser = context.cookies.get(GITHUB_COOKIE)?.value ?? '';
    if (oauthError) {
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
  } finally { if (!continuing) context.cookies.delete(GITHUB_COOKIE, { path: '/api/orgs/publishing/github' }); }
  return redirect(`${SETTINGS}?github=${result}#github`);
};
