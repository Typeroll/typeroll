// Whether a person may create a Site in an Organization, and the access group
// the new Site belongs to. Built in, every member may and the Site names no
// group; with an external provider the group must grant typeroll.site.create.

import { accessDecisions } from './index';

export type SiteCreationGuard = { ok: true; value: string | null } | { ok: false; response: Response };

/**
 * Ask before creating a Site; `userId` null is an Organization API key. Pass
 * the value to createSite / createSiteWithWorkflow as `accessGroup`.
 */
export async function authorizeSiteCreation(userId: string | null, orgId: string): Promise<SiteCreationGuard> {
  const decision = await accessDecisions().siteCreation(userId, orgId);
  if (decision.allowed) return { ok: true, value: decision.group };
  return {
    ok: false,
    response: new Response(JSON.stringify({ error: decision.message, code: decision.code }), {
      status: decision.status, headers: { 'Content-Type': 'application/json' },
    }),
  };
}
