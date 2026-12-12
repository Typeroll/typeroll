import type { APIRoute } from 'astro';
import { githubChoices, githubReturnState } from '../../../../lib/publishing/github-connection';
import { currentGithubDiagnosis } from '../../../../lib/publishing/github-diagnosis';
import { connectionFailure, privateJson, publishingAdmin } from '../../../../lib/publishing/http';
import { cloudflareChoices } from '../../../../lib/publishing/cloudflare-oauth';
import { currentCloudflareDiagnosis } from '../../../../lib/publishing/cloudflare-diagnosis';
import { organizationConnectionsStatus } from '../../../../lib/publishing/organization-connections';
import { cloudflarePermissionReport } from '../../../../lib/publishing/cloudflare-capabilities';
import { organizationMembership } from '../../../../lib/organization-session';

// The shared status is also served by GET /api/v1/publishing/connections.
// Choices, the unfinished attempt and its return state belong to the signed-in person's own OAuth flow.
export const GET: APIRoute = async (context) => {
  const guard = await publishingAdmin(context);
  if (!guard.ok) return guard.response;
  try {
    return privateJson({ ...await organizationConnectionsStatus(guard.value.orgId),
      cloudflare_choices: await cloudflareChoices(guard.value),
      cloudflare_diagnosis: await currentCloudflareDiagnosis(guard.value.orgId, 'default', guard.value),
      cloudflare_permissions: await cloudflarePermissionReport(guard.value.orgId, 'default'),
      github_choices: await githubChoices(guard.value),
      github_diagnosis: await currentGithubDiagnosis(guard.value.orgId, guard.value),
      github_attempt: await githubReturnState(guard.value),
      // The card names the organization an account would connect to.
      github_organization: await githubOrganization(guard.value) });
  } catch (error) { return connectionFailure(error); }
};

async function githubOrganization(session: { userId: string; orgId: string }) {
  const membership = await organizationMembership(session.userId, session.orgId);
  return { id: session.orgId, name: membership?.name ?? null };
}
