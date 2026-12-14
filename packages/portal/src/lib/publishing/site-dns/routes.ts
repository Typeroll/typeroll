// Shared plumbing for the site DNS routes: the session routes under
// /api/sites/{siteId}/dns and the public API under /api/v1/sites/{siteId}/dns
// call the same service with the actor their guard resolved.

import type { AstroCookies } from 'astro';
import { paths, roleCanManageOrganization, type Member } from '@typeroll/shared';
import { json, requireSiteAccess, type GuardResult } from '../../access';
import { apiError, apiResponse, requireApiKey, type ApiContext } from '../../api-auth';
import { getStore } from '../../datastore';
import { accessDecisions } from '../../access-provider';
import { requireApiMemberActor } from '../../member-api';
import { requireMemberManager } from '../../member-routes';
import { apiDnsActor, sessionDnsActor, type SiteDnsActor } from './access';
import { siteDnsFailure } from './errors';
import type { SiteRef } from './service';

function noStore(response: Response): Response {
  response.headers.set('Cache-Control', 'no-store');
  return response;
}

/** A refused request as JSON; anything unexpected is rethrown. */
export function siteDnsErrorResponse(error: unknown, ctx?: ApiContext): Response {
  const failure = siteDnsFailure(error);
  if (!failure) throw error;
  const response = ctx
    ? apiError(failure.body.error, failure.status, ctx, { code: failure.body.code, ...(failure.body.details ? { details: failure.body.details } : {}) })
    : json(failure.body, failure.status);
  const retry = failure.body.details?.retry_after;
  if (failure.status === 429 && typeof retry === 'number') response.headers.set('Retry-After', String(retry));
  return noStore(response);
}

export interface SessionDnsCall { ref: SiteRef; actor: SiteDnsActor }

/** Session routes: the site guard, then the DNS actor. */
export async function sessionDnsGuard(cookies: AstroCookies, siteId: string | undefined, locals: App.Locals): Promise<GuardResult<SessionDnsCall>> {
  const guard = await requireSiteAccess(cookies, siteId, locals);
  if (!guard.ok) return guard;
  const actor = await sessionDnsActor(guard.value);
  if (!actor.ok) return { ok: false, response: noStore(actor.response) };
  return { ok: true, value: { ref: { orgId: guard.value.owner_org_id, siteId: guard.value.site.id }, actor: actor.value } };
}

export async function sessionDnsRun(cookies: AstroCookies, siteId: string | undefined, locals: App.Locals, run: (call: SessionDnsCall) => Promise<unknown>, status = 200): Promise<Response> {
  const guard = await sessionDnsGuard(cookies, siteId, locals);
  if (!guard.ok) return guard.response;
  try { return noStore(json(await run(guard.value), status)); } catch (error) { return siteDnsErrorResponse(error); }
}

export interface ApiDnsCall { ref: SiteRef; actor: SiteDnsActor; ctx: ApiContext }

/**
 * Public API routes. Changes name the `dns` capability, so a site member who
 * holds it passes the read-only role check; a read-only token still cannot.
 */
export async function apiDnsRun(request: Request, siteId: string | undefined, run: (call: ApiDnsCall) => Promise<unknown>, status = 200): Promise<Response> {
  const guard = await requireApiKey(request, siteId, { capability: 'dns' });
  if (!guard.ok) return guard.response;
  const actor = await apiDnsActor(guard.value);
  if (!actor.ok) return noStore(actor.response);
  try {
    return noStore(apiResponse(guard.value, await run({ ref: { orgId: guard.value.orgId, siteId: guard.value.siteId }, actor: actor.value, ctx: guard.value }), status));
  } catch (error) { return siteDnsErrorResponse(error, guard.value); }
}

export async function readJson(request: Request): Promise<unknown> {
  try { return await request.json(); } catch { return undefined; }
}

/** The person's email for the DNS audit: their member record, or, with an external provider, their account. */
async function actorEmail(orgId: string, userId: string): Promise<string | null> {
  const member = await getStore().getDoc<Member>(`${paths.members(orgId)}/${userId}`);
  if (member?.email) return member.email;
  const decisions = accessDecisions();
  if (decisions.managesMembership) return null;
  return (await decisions.organizationPeople(orgId, { actingUserId: userId })).find(person => person.user_id === userId)?.email ?? null;
}

/** Organization DNS (overview, default rules) for a signed-in owner or administrator. */
export async function sessionOrganizationDnsActor(cookies: AstroCookies, orgId: string | undefined): Promise<GuardResult<{ orgId: string; actor: SiteDnsActor }>> {
  const guard = await requireMemberManager(cookies, orgId);
  if (!guard.ok) return guard;
  const email = await actorEmail(guard.value.orgId, guard.value.userId);
  return { ok: true, value: { orgId: guard.value.orgId, actor: { kind: 'org_member', id: guard.value.userId, email, level: 'manage', person: true, canConfigure: true, via: 'portal' } } };
}

/** Organization DNS through the public API: an organization key reads; owners and administrators also change the rules. */
export async function apiOrganizationDnsActor(request: Request): Promise<GuardResult<{ ctx: ApiContext; actor: SiteDnsActor }>> {
  const guard = await requireApiMemberActor(request);
  if (!guard.ok) return guard;
  const { ctx, actor } = guard.value;
  if (!actor.userId) {
    return { ok: true, value: { ctx, actor: { kind: 'key', id: `api_key:${ctx.keyPrefix}`, email: null, level: 'view', person: false, canConfigure: false, via: 'api' } } };
  }
  if (!roleCanManageOrganization(actor.role)) {
    return { ok: false, response: noStore(apiError('Only organization owners and administrators manage DNS for the organization’s sites.', 403, ctx, { code: 'dns_manage_required' })) };
  }
  const email = await actorEmail(ctx.tokenOrgId, actor.userId);
  return { ok: true, value: { ctx, actor: { kind: 'org_member', id: actor.userId, email, level: 'manage', person: true, canConfigure: true, via: 'api' } } };
}

export { noStore };
