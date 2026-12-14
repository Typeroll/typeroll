import type { APIRoute } from 'astro';
import { getSession } from '../../../../lib/auth';
import { createPersonalConnection, revokePersonalConnection } from '../../../../lib/api-keys';
import { issueAuthorizationCode } from '../../../../lib/mcp-tokens';
import { consentError, consentAudience, requestedScope } from '../../../../lib/mcp-consent';
import { requireAuthOrigin, limitAuthRequest, readAuthBody } from '../../../../lib/auth-request';
import { listOrganizations } from '../../../../lib/organization-session';
import { mayCreatePersonalConnection } from '../../../../lib/personal-site-access';
import { confirmPassword } from '../../../../lib/password-confirmation';
import { asksForPassword, SIGN_IN_AGAIN, signInAgainPath } from '../../../../lib/recent-sign-in';
import { mayApproveBuildAgent } from '../../../../lib/builds/agents';

export const prerender = false;
const SEGMENT = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/;

/** `org:<org>` or `site:<org>:<site>` from the consent form's target choice. */
function buildAgentTarget(value: string | null): { org_id: string; site_id: string | null } | null {
  const [type, org, site, ...rest] = (value ?? '').split(':');
  if (rest.length || !SEGMENT.test(org ?? '')) return null;
  if (type === 'org' && site === undefined) return { org_id: org, site_id: null };
  if (type === 'site' && SEGMENT.test(site ?? '')) return { org_id: org, site_id: site };
  return null;
}

export const POST: APIRoute = async ({ request, cookies }) => {
  const origin = requireAuthOrigin(request);
  if (origin) return origin;
  const session = await getSession(cookies);
  if (!session) return new Response('Sign in again to approve this connection.', { status: 401 });
  const limited = await limitAuthRequest(`mcp-consent:${session.userId}`, 10, 600_000);
  if (limited) return limited;
  let form: URLSearchParams;
  try { form = new URLSearchParams(await readAuthBody(request)); } catch { return new Response('Invalid consent form.', { status: 400 }); }
  if (!['allow', 'deny'].includes(String(form.get('decision')))) return new Response('Choose Allow access or Cancel.', { status: 400 });
  const params = new URLSearchParams();
  for (const key of ['client_id', 'redirect_uri', 'code_challenge', 'code_challenge_method', 'state', 'resource', 'scope']) {
    const value = form.get(key);
    if (typeof value === 'string' && value) params.set(key, value);
  }
  const error = consentError(params, request);
  if (error) return new Response(error, { status: 400 });
  const scope = requestedScope(params)!;
  const redirect = new URL(params.get('redirect_uri')!);
  const state = params.get('state');
  if (state) redirect.searchParams.set('state', state);
  const refused = form.get('decision') === 'allow' ? await confirmPassword(session, form.get('password')) : null;
  if (refused) {
    const { code } = await refused.clone().json().catch(() => ({})) as { code?: string };
    if (!asksForPassword(code) && code !== SIGN_IN_AGAIN) return refused;
    // Back to the consent page, which shows its password field and keeps the
    // chosen target (an approval must not widen to the page's default).
    // Provider-only sign-in: there through a new sign-in at the provider.
    const target = scope === 'build_agent' ? form.get('build_agent_target') : null;
    if (buildAgentTarget(target)) params.set('build_agent_target', target!);
    return new Response(null, { status: 303, headers: {
      Location: code === SIGN_IN_AGAIN ? signInAgainPath(`/mcp/consent?${params}`) : `/mcp/consent?${params}&confirm=${code}`,
      'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
    } });
  }
  if (form.get('decision') === 'deny') {
    redirect.searchParams.set('error', 'access_denied');
  } else if (scope === 'build_agent') {
    // A build agent is approved for one Organization, or one of its Sites, by
    // someone who administers it. Its grant is limited to that Organization,
    // read-only, and accepted only by the build-agent registration endpoint.
    const target = buildAgentTarget(form.get('build_agent_target'));
    if (!target) return new Response('Choose the Organization or Site this build agent builds.', { status: 400 });
    if (!await mayApproveBuildAgent(session.userId, target.org_id, target.site_id))
      return new Response(target.site_id ? 'Only an administrator of this Site can approve its build agent.' : 'Only an Organization owner or admin can approve an Organization build agent.', { status: 403 });
    const created = await createPersonalConnection(session.userId, `Build agent: ${redirect.host}`, 'oauth', { allowed_org_ids: [target.org_id], read_only: true });
    try {
      const { token } = await issueAuthorizationCode({ apiKey: created.token, audience: consentAudience(params, request),
        pkce: params.get('code_challenge')!, redirectUri: params.get('redirect_uri')!, clientId: params.get('client_id')!,
        scope: 'build_agent', target });
      redirect.searchParams.set('code', token);
    } catch (error) {
      await revokePersonalConnection(session.userId, created.prefix);
      throw error;
    }
  } else {
    // Remember legacy membership before issuing an identity-bound connection.
    // The connection itself has no selected organization or inherited admin key.
    await listOrganizations(session);
    if (!await mayCreatePersonalConnection(session.userId)) return new Response('You have no access to any Organization or Site, so this connection would reach nothing.', { status: 403 });
    const created = await createPersonalConnection(session.userId, `MCP: ${redirect.host || redirect.protocol}`);
    try {
      const { token } = await issueAuthorizationCode({ apiKey: created.token, audience: consentAudience(params, request),
        pkce: params.get('code_challenge')!, redirectUri: params.get('redirect_uri')!,
        clientId: params.get('client_id')!,
      });
      redirect.searchParams.set('code', token);
    } catch (error) {
      await revokePersonalConnection(session.userId, created.prefix);
      throw error;
    }
  }
  return new Response(null, { status: 302, headers: {
    Location: redirect.toString(), 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
  } });
};
