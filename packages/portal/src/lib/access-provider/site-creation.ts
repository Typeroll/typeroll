// Whether a person may create a Site in an Organization, and the access group
// the new Site belongs to. Built in, every member may and the Site names no
// group; with an external provider the group must grant typeroll.site.create.
// A creator may choose the group (`access_group`, ./site-groups.ts).

import { accessDecisions } from './index';
import { accessGroupFailure, parseAccessGroupInput, siteCreationGroup } from './site-groups';

export type SiteCreationGuard = { ok: true; value: string | null } | { ok: false; response: Response };

const refusal = (status: number, body: Record<string, unknown>): { ok: false; response: Response } => ({
  ok: false,
  response: new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }),
});

/**
 * Ask before creating a Site; `userId` null is an Organization API key. Pass
 * the value to createSite / createSiteWithWorkflow as `accessGroup`, after
 * chooseSiteCreationGroup when the request names a group.
 */
export async function authorizeSiteCreation(userId: string | null, orgId: string): Promise<SiteCreationGuard> {
  const decision = await accessDecisions().siteCreation(userId, orgId);
  if (decision.allowed) return { ok: true, value: decision.group };
  return refusal(decision.status, { error: decision.message, code: decision.code });
}

/**
 * The group a new Site goes to when the request names one in `access_group` (`requested`, as sent; a form's
 * empty choice with `form: true` is no choice). `decided` is authorizeSiteCreation's value, used without a
 * choice. Refused with 400 invalid_access_group, 404 access_group_unknown, 403 site_create_not_allowed or 403
 * access_group_requires_person.
 */
export async function chooseSiteCreationGroup(userId: string | null, orgId: string, requested: unknown, decided: string | null, options: { form?: boolean } = {}): Promise<SiteCreationGuard> {
  try {
    return { ok: true, value: await siteCreationGroup(userId, orgId, parseAccessGroupInput(requested, options), decided) };
  } catch (error) {
    const failure = accessGroupFailure(error);
    if (!failure) throw error;
    return refusal(failure.status, failure.body);
  }
}
