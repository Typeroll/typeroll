import { getHostingGroup, hostingGroupId } from '../../../../lib/publishing/hosting-groups';
import type { APIRoute } from 'astro';
import { ConnectionError } from '../../../../lib/publishing/connections';
import { disconnectOrganizationProvider, isPublishingProvider } from '../../../../lib/publishing/organization-connections';
import { connectCloudflare, prepareCloudflareMedia, connectCloudflareMedia } from '../../../../lib/publishing/cloudflare-connection';
import { dismissGithubChoice, GITHUB_COOKIE, githubConnectIntent, installationIdHint, startGithubConnection, startGithubInstallation, selectGithubOrganization } from '../../../../lib/publishing/github-connection';
import { connectionBody, connectionFailure, privateJson, publishingAdmin } from '../../../../lib/publishing/http';
import { CLOUDFLARE_COOKIE, startCloudflareConnection, startCloudflarePermissionUpdate, selectCloudflareAccount } from '../../../../lib/publishing/cloudflare-oauth';
import { portalCookiesSecure } from '../../../../lib/local-e2e';

export const POST: APIRoute = async (context) => {
  const guard = await publishingAdmin(context);
  if (!guard.ok) return guard.response;
  try {
    const body = await connectionBody(context.request) as Record<string, unknown>;
    if (context.params.provider === 'cloudflare') {
      const groupId = hostingGroupId(body.hosting_group_id ?? 'default');
      await getHostingGroup(guard.value.orgId, groupId);
      if (groupId !== 'default' && !['start', 'select', 'approve_update'].includes(String(body.action))) throw new ConnectionError('Media storage belongs to the organization, not a Hosting Group.', 400);
      if (body.action === 'prepare_media' && typeof body.revision === 'string') return privateJson(await prepareCloudflareMedia(guard.value, body.revision));
      if (body.action === 'save_media') {
        await connectCloudflareMedia(guard.value, body);
        return privateJson({ media_ready: true });
      }
      if (body.action === 'start' || body.action === 'approve_update') {
        const result = body.action === 'approve_update' ? await startCloudflarePermissionUpdate(guard.value, groupId)
          : await startCloudflareConnection(guard.value, groupId, body.build_access === true, body.analytics_access === true);
        context.cookies.set(CLOUDFLARE_COOKIE, result.browser, { path: '/api/orgs/publishing/cloudflare', httpOnly: true,
          secure: portalCookiesSecure() || context.url.protocol === 'https:', sameSite: 'lax', maxAge: result.maxAge });
        return privateJson({ authorization_url: result.url, ...('hosting_group_ids' in result ? { hosting_group_ids: result.hosting_group_ids } : {}) });
      }
      if (body.action === 'select' && typeof body.account_id === 'string') {
        await selectCloudflareAccount(guard.value, body.account_id, fetch, groupId, { confirmShared: body.confirm_shared_account === true });
        return privateJson({ connected: true });
      }
      await connectCloudflare(guard.value, body);
      return privateJson({ connected: true });
    }
    if (context.params.provider !== 'github') throw new ConnectionError('Unknown publishing provider', 404);
    // Keep the previous account: close an offered account change without connecting anything.
    if (body.action === 'dismiss_choice') return privateJson({ diagnosis: await dismissGithubChoice(guard.value) });
    if (typeof body.installation_id === 'string') {
      await selectGithubOrganization(guard.value, body.installation_id, fetch,
        { confirmAccountChange: typeof body.confirm_account_change === 'string' ? body.confirm_account_change : undefined });
      return privateJson({ connected: true });
    }
    // chosen_installation_id: the account the person picked on GitHub's installation page, from a setup return
    // without Typeroll's state. The sign-in then considers only that installation; it proves nothing by itself.
    // Nothing tied that installation to this organization, so the sign-in never connects it: the person confirms
    // the account for this organization afterwards.
    const chosen = installationIdHint(body.chosen_installation_id);
    // intent: the person selected Connect GitHub or Change, so another account may replace the previous one without a question.
    const result = body.action === 'install' ? await startGithubInstallation(guard.value, { intent: githubConnectIntent(body.intent) })
      : await startGithubConnection(guard.value, typeof body?.owner === 'string' ? body.owner.trim() : '', chosen ? { installationId: chosen, confirmChoice: true } : {});
    context.cookies.set(GITHUB_COOKIE, result.browser, { path: '/api/orgs/publishing/github', httpOnly: true,
      secure: portalCookiesSecure() || context.url.protocol === 'https:', sameSite: 'lax', maxAge: result.maxAge });
    return privateJson({ authorization_url: result.url });
  } catch (error) { return connectionFailure(error); }
};

export const DELETE: APIRoute = async (context) => {
  const guard = await publishingAdmin(context);
  if (!guard.ok) return guard.response;
  try {
    if (!isPublishingProvider(context.params.provider)) throw new ConnectionError('Unknown publishing provider', 404);
    const body = await connectionBody(context.request) as Record<string, unknown>;
    return privateJson(await disconnectOrganizationProvider(guard.value.orgId, context.params.provider, body));
  } catch (error) { return connectionFailure(error); }
};
