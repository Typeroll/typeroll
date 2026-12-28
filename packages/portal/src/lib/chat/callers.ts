// Who is asking, for the two sets of conversation routes: the portal's
// (session cookie) and the public API's (a personal API token). Both produce
// the same caller, so both go through the same operations.

import type { AstroCookies } from 'astro';
import { interfaceLanguage, interfaceLanguageFromHeader, type InterfaceLanguage } from '@typeroll/shared';
import { json, requireSiteAccess } from '../access';
import { apiError, requireApiKey, type ApiContext } from '../api-auth';
import { LANGUAGE_COOKIE } from '../interface-language';
import type { ChatAnswer, ChatCaller } from './conversations';

function portalOrigin(request: Request): string {
  return process.env.PORTAL_PUBLIC_URL?.replace(/\/+$/, '') ?? new URL(request.url).origin;
}

/**
 * The language a request asks for, or nothing: the portal's own choice (its cookie mirrors the person's stored
 * language), else the first offered language of Accept-Language, which is what the app sends. A request that
 * names neither is answered in English, as the API always was.
 */
export function requestLanguage(request: Request, cookies?: AstroCookies): InterfaceLanguage | undefined {
  return interfaceLanguage(cookies?.get(LANGUAGE_COOKIE)?.value) ?? interfaceLanguageFromHeader(request.headers.get('accept-language')) ?? undefined;
}

const withLanguage = (language: InterfaceLanguage | undefined): { language?: InterfaceLanguage } => (language ? { language } : {});

export type CallerResult<Context = undefined> = { ok: true; caller: ChatCaller; context: Context } | { ok: false; response: Response };

export async function sessionCaller(input: { cookies: AstroCookies; params: Record<string, string | undefined>; locals: App.Locals; request: Request }): Promise<CallerResult> {
  const guard = await requireSiteAccess(input.cookies, input.params.siteId, input.locals);
  if (!guard.ok) return guard;
  const { session, site, versionId, owner_org_id, permission, design, access } = guard.value;
  return { ok: true, context: undefined, caller: {
    userId: session.userId, orgId: owner_org_id, site, versionId, permission, design: permission === 'admin' || design,
    siteMember: access === 'site_member', portalOrigin: portalOrigin(input.request), ...withLanguage(requestLanguage(input.request, input.cookies)),
  } };
}

/**
 * A conversation belongs to a person, so the API takes a personal API token:
 * an Organization's or a site's API key stands for no one. The token the
 * assistant's own tool calls carry (turn-token.ts) is refused too: the
 * assistant does not talk to itself.
 */
export async function apiCaller(request: Request, siteId: string | undefined): Promise<CallerResult<ApiContext>> {
  const guard = await requireApiKey(request, siteId);
  if (!guard.ok) return guard;
  const ctx = guard.value;
  if (!ctx.personalUserId || ctx.extensionIdentity || ctx.keyPrefix.startsWith('chat-')) {
    return { ok: false, response: apiError('Conversations with the assistant belong to a person. Use a personal API token.', 403, ctx, { code: 'personal_token_required' }) };
  }
  return { ok: true, context: ctx, caller: {
    userId: ctx.personalUserId, orgId: ctx.orgId, site: ctx.site, versionId: ctx.versionId, permission: ctx.permission,
    design: ctx.permission === 'admin' || ctx.design === true, siteMember: ctx.access === 'site_member', portalOrigin: portalOrigin(request), ...withLanguage(requestLanguage(request)),
  } };
}

export function sessionResponse(result: ChatAnswer | Response): Response {
  return result instanceof Response ? result : json(result.body, result.status);
}
