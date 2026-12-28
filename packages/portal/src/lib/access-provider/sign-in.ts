// Handing an OpenID Connect sign-in to the external access provider.
//
// Core keeps no provider tokens (lib/identity/portal-auth.ts clears them
// before an account is stored). An external access provider may need to act
// for the person later, for example when their MCP connection is used without
// a browser, so the tokens of each sign-in through the configured OpenID
// Connect provider are handed to it first, once. A provider that cannot take
// them fails the sign-in: otherwise the person would be signed in with access
// that cannot be checked. The provider's answer may name Organizations the
// person works in that this deployment does not have yet; Core creates them
// (./organizations.ts) before the sign-in completes, but only when the
// provider decides access (mode `enforce`): in the mode `link` Core's own
// Organizations and members still decide, so they are left alone. The answer
// may also carry the person's access (AccessSignedIn.access), which Core
// keeps as if it had asked `access` (./external.ts), so the first page after
// the sign-in does not ask the provider again.
//
// A provider whose account owns the person's interface language
// (`describe().language`) names it in the ID token's standard `locale` claim:
// the sign-in adopts it, in Core's stored choice and the browser's language
// cookie (lib/account-language.ts).

import { APIError } from 'better-auth/api';
import { decryptOAuthToken } from 'better-auth/oauth2';
import { decodeJwt } from 'jose';
import { interfaceLanguage } from '@typeroll/shared';
import { LANGUAGE_HOLD_COOKIE } from '../account-language-step';
import { LANGUAGE_COOKIE, LANGUAGE_COOKIE_MAX_AGE_SECONDS, saveInterfaceLanguage } from '../interface-language';
import { accessProviderMode, boundAccessProvider, linkedAccessProvider } from './index';
import { externalAccess, externalAccessDescription, forgetCachedAccess, keepSignedInAccess, keptAccessBefore, logSlowAccessProviderCall } from './external';
import { ensureProviderOrganizations } from './organizations';

export const ACCESS_PROVIDER_SIGN_IN_FAILED = 'access_provider_unavailable';

/** What the account hooks see: a new account, or the fields of a provider sign-in's update. */
export interface ProviderAccountWrite {
  providerId?: unknown;
  userId?: unknown;
  accountId?: unknown;
  accessToken?: unknown;
  refreshToken?: unknown;
  idToken?: unknown;
  accessTokenExpiresAt?: unknown;
  scope?: unknown;
}

type HookContext = {
  context: {
    options: { account?: { encryptOAuthTokens?: boolean } };
    secretConfig?: unknown;
    internalAdapter: { findAccountByKey(key: { providerId: string; accountId: string }): Promise<{ userId: string } | null> };
    baseURL?: string;
  };
  /** Sets a cookie on the sign-in's response. */
  setCookie?: (name: string, value: string, options: Record<string, unknown>) => unknown;
} | null | undefined;

const failed = (message: string) => new APIError('SERVICE_UNAVAILABLE', { code: ACCESS_PROVIDER_SIGN_IN_FAILED, message });

/**
 * Hand the tokens of an OpenID Connect sign-in (`providerId` = the
 * configured provider) to the bound access provider. Nothing happens for
 * other providers, for password changes, or without a bound provider.
 */
export async function handOverProviderSignIn(oidcProviderId: string | undefined, account: ProviderAccountWrite, ctx: HookContext): Promise<void> {
  if (!oidcProviderId || account.providerId !== oidcProviderId) return;
  // In either mode: linking people to the provider's accounts is what the mode `link` is for.
  const service = linkedAccessProvider();
  if (!service) return;
  if (!ctx) throw failed('Sign-in could not be completed. Try again.');
  const claims = typeof account.idToken === 'string' ? safeClaims(account.idToken) : null;
  // A new account names its owner and key; a sign-in that updates one names neither.
  const subject = typeof account.accountId === 'string' ? account.accountId : typeof claims?.sub === 'string' ? claims.sub : null;
  if (!subject) throw failed('Sign-in could not be completed. Try again.');
  const userId = typeof account.userId === 'string' ? account.userId
    : (await ctx.context.internalAdapter.findAccountByKey({ providerId: oidcProviderId, accountId: subject }))?.userId;
  if (!userId) throw failed('Sign-in could not be completed. Try again.');
  const token = async (value: unknown) => typeof value === 'string' && value ? await decryptOAuthToken(value, ctx.context as never) : null;
  const expires = account.accessTokenExpiresAt instanceof Date ? account.accessTokenExpiresAt.toISOString()
    : typeof account.accessTokenExpiresAt === 'string' ? account.accessTokenExpiresAt : null;
  let result: Awaited<ReturnType<typeof service.signedIn>>;
  const started = Date.now();
  // What is kept of the person's access now, read while the provider answers: its answer may replace only that.
  const keptBefore = accessProviderMode() === 'enforce' ? keptAccessBefore(userId) : null;
  try {
    result = await service.signedIn({
      user_id: userId,
      provider_id: oidcProviderId,
      subject,
      email: typeof claims?.email === 'string' ? claims.email : null,
      tokens: {
        access_token: await token(account.accessToken),
        refresh_token: await token(account.refreshToken),
        access_token_expires_at: expires,
        // OAuth form (space-separated); Better Auth stores the granted scopes comma-separated.
        scope: typeof account.scope === 'string' ? account.scope.split(/[\s,]+/).filter(Boolean).join(' ') || null : null,
      },
    });
    logSlowAccessProviderCall('signed_in', started);
  } catch (error) {
    console.error(JSON.stringify({ event: 'access_provider_sign_in_unreachable', ms: Date.now() - started, error: error instanceof Error ? error.message.slice(0, 300) : 'unknown' }));
    throw failed('Your access cannot be set up right now. Try signing in again in a moment.');
  }
  if (result?.ok !== true) {
    console.error(JSON.stringify({ event: 'access_provider_sign_in_refused', code: result?.ok === false ? String(result.error?.code).slice(0, 80) : 'invalid_response' }));
    throw failed('Your access cannot be set up right now. Try signing in again in a moment.');
  }
  const { organizations, access } = (result.value ?? {}) as { organizations?: unknown; access?: unknown };
  if (keptBefore) await adoptSignInLanguage(userId, claims?.locale, ctx);
  if (!keptBefore) {
    // Linking only: Core's own records decide, and an Organization created here now would have no members.
    if (organizations !== undefined) console.warn(JSON.stringify({ event: 'access_provider_organizations_ignored', reason: 'link_mode', user_id: userId }));
    return;
  }
  let created = false;
  if (organizations !== undefined) {
    try {
      created = (await ensureProviderOrganizations(oidcProviderId, userId, organizations)).created.length > 0;
    } catch (error) {
      console.error(JSON.stringify({ event: 'access_provider_organization_failed', error: error instanceof Error ? error.message.slice(0, 300) : 'unknown' }));
      throw failed('Your access cannot be set up right now. Try signing in again in a moment.');
    }
  }
  // The provider's answer to `access` as of this sign-in, taken after the Organizations it names exist here, so
  // the first page does not ask again. Without one (an older provider), or when it cannot be kept, an
  // Organization created now drops what was kept, so the next question asks the provider. Keeping is a shortcut:
  // a store that fails it does not fail the sign-in.
  let kept = false;
  try {
    kept = access !== undefined && await keepSignedInAccess(userId, access, started, await keptBefore);
  } catch (error) {
    console.warn(JSON.stringify({ event: 'access_answer_not_kept', error: error instanceof Error ? error.message.slice(0, 300) : 'unknown' }));
  }
  if (kept || !created) return;
  await forgetCachedAccess(userId, 'organization_created').catch(error => {
    console.error(JSON.stringify({ event: 'access_answer_not_dropped', error: error instanceof Error ? error.message.slice(0, 300) : 'unknown' }));
  });
}

/**
 * The sign-in's `locale` claim becomes the person's interface language when the deciding provider's account owns
 * it: stored, and set as the browser's language cookie on the sign-in's response, so the first page is already
 * shown in it. A hold from an earlier choice in this browser ends: the account as of this sign-in decides.
 * Without the claim (a provider that names none), or with a language Core does not offer, nothing changes.
 * Never fails the sign-in.
 */
async function adoptSignInLanguage(userId: string, locale: unknown, ctx: NonNullable<HookContext>): Promise<void> {
  try {
    const language = typeof locale === 'string' ? interfaceLanguage(locale) : null;
    if (!language) return;
    const service = boundAccessProvider();
    if (!service) return;
    const support = (await externalAccessDescription(service))?.language;
    if (!support || typeof support !== 'object') return;
    await saveInterfaceLanguage(userId, language);
    const secure = /^https:/i.test(ctx.context.baseURL ?? '');
    ctx.setCookie?.(LANGUAGE_COOKIE, language, { path: '/', maxAge: LANGUAGE_COOKIE_MAX_AGE_SECONDS, sameSite: 'lax', secure, httpOnly: false });
    ctx.setCookie?.(LANGUAGE_HOLD_COOKIE, '', { path: '/', maxAge: 0, sameSite: 'lax', secure, httpOnly: false });
  } catch (error) {
    console.warn(JSON.stringify({ event: 'sign_in_language_not_adopted', error: error instanceof Error ? error.message.slice(0, 200) : 'unknown' }));
  }
}

/**
 * Before Core removes a person's link to the OpenID Connect provider (that account, or the whole user), the bound
 * access provider forgets the person, so their access cannot pass to whoever holds the Core account afterwards
 * (claimUnconfirmedAccount). The removal fails when the provider cannot confirm it.
 */
export async function forgetProviderPerson(oidcProviderId: string | undefined, removed: { providerId?: unknown; userId?: unknown } | { id?: unknown }): Promise<void> {
  const service = linkedAccessProvider();
  if (!service) return;
  const userId = 'providerId' in removed
    ? (oidcProviderId && removed.providerId === oidcProviderId && typeof removed.userId === 'string' ? removed.userId : null)
    : typeof (removed as { id?: unknown }).id === 'string' ? (removed as { id: string }).id : null;
  if (!userId) return;
  try {
    // The provider's own forget, also in the mode `link` (where built-in access decides and forgets nothing).
    await externalAccess(service).forget(userId);
  } catch {
    if (!deletedAtProvider.has(userId)) throw failed('This account cannot be changed right now. Try again in a moment.');
    // The provider itself said the account is gone: its link cannot pass to anyone, so an answer that the link
    // is not there (or no answer) does not keep the account here. What Core kept of their access goes all the same.
    console.warn(JSON.stringify({ event: 'access_provider_forget_skipped', reason: 'account_deleted_at_provider' }));
    await forgetCachedAccess(userId, 'forget').catch(error => {
      console.error(JSON.stringify({ event: 'access_answer_not_dropped', error: error instanceof Error ? error.message.slice(0, 300) : 'unknown' }));
    });
  }
}

/** People whose account the provider reported as deleted, while Core removes what it holds of them. */
const deletedAtProvider = new Set<string>();

/**
 * Run `work`, which removes a person the provider reported as deleted (./access-events.ts). While it runs, a
 * `forget` the provider cannot confirm for that person does not stop the removal (forgetProviderPerson).
 */
export async function removingProviderDeletedPerson<T>(userId: string, work: () => Promise<T>): Promise<T> {
  deletedAtProvider.add(userId);
  try { return await work(); } finally { deletedAtProvider.delete(userId); }
}

/**
 * The person's session ended (sign-out, revocation, expiry): drop their kept access answer and shared navigation, so
 * their next sign-in and its first pages ask the deciding provider. The drop is marked `session_ended`: it does not
 * change the person's access, so a sign-in that asks the provider after it keeps its answer, however soon
 * (keepSignedInAccess). Nothing happens without a provider. A store that cannot record it does not stop the sign-out;
 * the answer then expires on its own (ACCESS_CACHE_MS).
 */
export async function forgetProviderAccess(userId: unknown): Promise<void> {
  if (typeof userId !== 'string' || !boundAccessProvider()) return;
  await forgetCachedAccess(userId, 'session_ended').catch(error => {
    console.error(JSON.stringify({ event: 'access_answer_not_dropped', error: error instanceof Error ? error.message.slice(0, 300) : 'unknown' }));
  });
}

function safeClaims(idToken: string): Record<string, unknown> | null {
  try { return decodeJwt(idToken); } catch { return null; }
}
