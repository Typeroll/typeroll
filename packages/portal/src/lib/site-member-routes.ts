// Who acts on a site's people, for the portal's session routes and the
// public API. Both map the caller to a SiteMemberActor; lib/site-members.ts
// decides what that actor may do, so the rules are the same everywhere.

import { isOrganizationRole, paths, type Member } from '@typeroll/shared';
import { json, type GuardResult, type SiteContext } from './access';
import { apiError, isApiSiteOwner, type ApiContext } from './api-auth';
import { externalAccessActive } from './access-provider';
import { getStore } from './datastore';
import { siteMemberFailure, type SiteMemberActor } from './site-members';

const MANAGER_REQUIRED = 'Only owners and administrators of the organization that owns this site can manage its people.';
const SITE_KEY_REFUSED = 'A site API key cannot manage people. Use an organization API key or a personal connection of an organization owner or administrator.';

async function memberRoleOf(orgId: string, userId: string) {
  const member = await getStore().getDoc<Member>(`${paths.members(orgId)}/${userId}`);
  return member && isOrganizationRole(member.role) ? member.role : null;
}

/**
 * The session caller as an actor. An organization member acts with their
 * member role (read from the member document, whether or not the
 * organization enforces roles); a site member acts as themselves (they may
 * only leave). A share never manages people.
 */
export async function sessionSiteMemberActor(ctx: SiteContext): Promise<GuardResult<SiteMemberActor>> {
  if (ctx.access === 'site_member') return { ok: true, value: { kind: 'site_member', userId: ctx.session.userId, email: ctx.session.email } };
  if (ctx.access === 'organization') {
    const role = await memberRoleOf(ctx.owner_org_id, ctx.session.userId);
    if (role) return { ok: true, value: { kind: 'org_member', userId: ctx.session.userId, email: ctx.session.email, role } };
  }
  return { ok: false, response: json({ error: MANAGER_REQUIRED, code: 'site_member_permission' }, 403) };
}

/**
 * The API caller as an actor: an organization API key of the owning
 * organization, a personal connection of one of its members (with their
 * role), or a site member's personal connection. Site keys, shares and
 * Extension credentials are refused.
 */
export async function apiSiteMemberActor(ctx: ApiContext): Promise<GuardResult<SiteMemberActor>> {
  const refuse = (message: string) => ({ ok: false as const, response: apiError(message, 403, ctx, { code: 'site_member_permission' }) });
  if (ctx.extensionIdentity) return refuse(MANAGER_REQUIRED);
  if (ctx.access === 'site_member' && ctx.personalUserId) return { ok: true, value: { kind: 'site_member', userId: ctx.personalUserId } };
  if (!await isApiSiteOwner(ctx)) return refuse(MANAGER_REQUIRED);
  if (ctx.personalUserId) {
    const role = await memberRoleOf(ctx.orgId, ctx.personalUserId);
    return role ? { ok: true, value: { kind: 'org_member', userId: ctx.personalUserId, role } } : refuse(MANAGER_REQUIRED);
  }
  if (ctx.tokenSiteId !== null) return refuse(SITE_KEY_REFUSED);
  return { ok: true, value: { kind: 'org_key', id: `api_key:${ctx.keyPrefix}` } };
}

/** Listing a site's people: the same managers who change them. */
export function isSiteMemberManager(actor: SiteMemberActor): boolean {
  return actor.kind === 'org_key' || (actor.kind === 'org_member' && (actor.role === 'owner' || actor.role === 'admin'));
}

export function managerRequired(ctx?: ApiContext): Response {
  return ctx ? apiError(MANAGER_REQUIRED, 403, ctx, { code: 'site_member_permission' }) : json({ error: MANAGER_REQUIRED, code: 'site_member_permission' }, 403);
}

/** A refused site-member request as a JSON response; rethrows anything unexpected. */
export function siteMemberErrorResponse(error: unknown, ctx?: ApiContext): Response {
  const failure = siteMemberFailure(error);
  if (!failure) throw error;
  const response = ctx ? apiError(failure.body.error, failure.status, ctx, { code: failure.body.code }) : json(failure.body, failure.status);
  response.headers.set('Cache-Control', 'no-store');
  return response;
}

export function noStore(response: Response): Response {
  response.headers.set('Cache-Control', 'no-store');
  return response;
}

// Choosing the content types of a limited person (lib/content-access-people.ts).
// With built-in access the same managers as above. While an external access
// provider decides access there are no member records to read a role from: the
// person is passed on and the provider's answer decides.

export async function sessionContentAccessActor(ctx: SiteContext): Promise<GuardResult<SiteMemberActor>> {
  if (externalAccessActive()) {
    return ctx.access === 'organization'
      ? { ok: true, value: { kind: 'org_member', userId: ctx.session.userId, email: ctx.session.email, role: ctx.role ?? 'editor' } }
      : { ok: false, response: managerRequired() };
  }
  const actor = await sessionSiteMemberActor(ctx);
  return !actor.ok || isSiteMemberManager(actor.value) ? actor : { ok: false, response: managerRequired() };
}

export async function apiContentAccessActor(ctx: ApiContext): Promise<GuardResult<SiteMemberActor>> {
  if (externalAccessActive()) {
    return ctx.personalUserId && ctx.access === 'organization' && !ctx.extensionIdentity
      ? { ok: true, value: { kind: 'org_member', userId: ctx.personalUserId, role: 'editor' } }
      : { ok: false, response: managerRequired(ctx) };
  }
  const actor = await apiSiteMemberActor(ctx);
  return !actor.ok || isSiteMemberManager(actor.value) ? actor : { ok: false, response: managerRequired(ctx) };
}
