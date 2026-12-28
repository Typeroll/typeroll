// The portal's Better Auth instance: email + password, optional GitHub,
// optional sign-in with an external OpenID Connect provider, email
// confirmation and password reset, database sessions without a cookie
// cache (sign-out takes effect at once), and a store-backed rate limit.
// Sign-up does not reveal whether an address already has an account.
//
// Identity rows live in the document store under `auth_*` collections (the
// global object). User ids imported from Firebase keep their Firebase UID, so
// memberships and API-key ownership need no rewrite.
//
// Configuration:
//   AUTH_SECRET                  ≥ 32 characters; without it the portal has no
//                                sign-in (development falls back to dev auth)
//   PORTAL_PUBLIC_URL            the portal origin (base URL, trusted origin)
//   GITHUB_SIGNIN_CLIENT_ID/_SECRET  enables "Continue with GitHub"
//   OIDC_SIGNIN_ISSUER, OIDC_SIGNIN_CLIENT_ID, OIDC_SIGNIN_CLIENT_SECRET
//                                enable "Continue with <OIDC_SIGNIN_NAME>"
//                                (OIDC_SIGNIN_PROVIDER_ID, OIDC_SIGNIN_DISCOVERY_URL,
//                                OIDC_SIGNIN_SCOPES, OIDC_SIGNIN_RESOURCE)
//   OIDC_SIGNIN_SIGNUP=on        also offer "Create an account with <name>"
//                                (prompt=create at the provider; off by default)
//   AUTH_PASSWORD_SIGNUP=off     no new password accounts
//   AUTH_PASSWORD_SIGNIN=off     no password sign-in, sign-up, reset or change
//   (an access provider in ACCESS_PROVIDER_MODE=enforce makes sign-in
//   provider-only whatever these say: provider-only.ts)
//   ACCOUNT_EMAIL                provider for confirmation and reset mail
//   LEGACY_FIREBASE_SCRYPT       only while imported Firebase hashes remain

import crypto from 'node:crypto';
import { currentRequestScope, fallBack, logFailure, logSkipped } from '../runtime/error-log';
import { betterAuth, type BetterAuthOptions } from 'better-auth';
import { APIError, createAuthMiddleware, getSessionFromCtx } from 'better-auth/api';
import { hashPassword, verifyPassword } from 'better-auth/crypto';
import { genericOAuth, type GenericOAuthConfig } from 'better-auth/plugins/generic-oauth';
import { createRemoteJWKSet, decodeJwt } from 'jose';
import { ADDRESS_BELONGS_TO_ANOTHER_ACCOUNT, isExpectedSignInError, signInErrorReference } from '../auth-errors';
import { getStore, type ReadWriteStore } from '../datastore';
import { sendAccountMail, verificationMail, passwordResetMail, existingAccountSignUpMail } from './account-mail';
// Account messages are written in the person's own language, else in that of the request that asks for them.
import { mailLanguage } from '../mail-language';
import { forgetProviderAccess, forgetProviderPerson, handOverProviderSignIn } from '../access-provider/sign-in';
import { boundAccessProvider } from '../access-provider';
import { closedAuthRoute, signInModeFor, type SignInMode } from './provider-only';
import { idTokenSessionId, rememberOidcLogoutEndpoints, sealIdToken } from './oidc-logout';
import { firebaseScryptParamsFromEnv, isFirebaseScryptHash, verifyFirebaseScrypt } from './firebase-scrypt';
import { consumeRateLimit, storeAdapter, storeRateLimitStorage, withRequestReads } from './store-adapter';
import { reservePasswordAttempt, returnPasswordAttempt } from './password-attempts';
import { isProductionRuntime } from '../local-e2e';
import { MOBILE_CLIENT_ID } from '../mobile-app';

import { PORTAL_AUTH_BASE_PATH, PORTAL_AUTH_PREFIX, PORTAL_COOKIE_PREFIX } from './constants';

export { PORTAL_AUTH_BASE_PATH, PORTAL_AUTH_PREFIX, PORTAL_COOKIE_PREFIX };
const SESSION_LIFETIME_S = 14 * 24 * 60 * 60;
const MIN_SECRET_LENGTH = 32;
const EXISTING_SIGNUP_NOTICE_WINDOW_MS = 60 * 60 * 1000;
/** The cookie that remembers which browser signed up (signUpBrowserProof), and how long it does. */
const SIGN_UP_BROWSER_COOKIE = 'signup_browser';
const SIGN_UP_BROWSER_LIFETIME_S = 7 * 24 * 60 * 60;
/** One proof is a base64url SHA-256 HMAC; a browser keeps its latest few sign-ups. */
const SIGN_UP_BROWSER_PROOF = /^[A-Za-z0-9_-]{43}$/;
const SIGN_UP_BROWSER_PROOFS = 5;
/** Every request waits for provider discovery when the instance starts; see externalOidc. */
const OIDC_DISCOVERY_TIMEOUT_MS = 5_000;
const OIDC_PROVIDER_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
/** Always requested from an OpenID Connect provider. */
const BASE_OIDC_SCOPES = ['openid', 'profile', 'email'];
/** RFC 6749 scope-token characters. */
const OIDC_SCOPE = /^[\x21\x23-\x5B\x5D-\x7E]{1,64}$/;

/** Provider ids that already mean something to Better Auth or the portal. */
const RESERVED_PROVIDER_IDS = new Set(['credential', 'email', 'github']);

/** An external OpenID Connect provider people sign in with ("Continue with …"). */
export interface OidcSignInConfig {
  /** Better Auth provider id; the callback is `/api/auth/callback/<providerId>`. */
  providerId: string;
  /** The provider's name on the sign-in button. */
  name: string;
  issuer: string;
  /** OpenID Connect discovery document; by default under the issuer. */
  discoveryUrl: string;
  clientId: string;
  clientSecret: string;
  /** Scopes requested besides `openid profile email` (OIDC_SIGNIN_SCOPES), e.g. `offline_access`. */
  extraScopes?: string[];
  /** RFC 8707 resource indicator sent with the authorization and token requests (OIDC_SIGNIN_RESOURCE). */
  resource?: string;
  /**
   * OIDC_SIGNIN_SIGNUP=on: offer account creation at the provider, an authorization request with
   * `prompt=create` (OpenID Connect Prompt Create). Off by default; set only for a provider that supports it.
   */
  signUp?: boolean;
  /**
   * OIDC_SIGNIN_APP_PARAM (`name=value`): one authorization parameter Core adds when the sign-in returns to
   * the Typeroll app's approval page, so the provider can tell such a session from a browser's. Unset: none.
   */
  appParam?: { name: string; value: string };
}

/** Which password routes the deployment offers. Both on by default. */
export interface PasswordSignInConfig {
  signIn: boolean;
  signUp: boolean;
}

export interface PortalAuthConfig {
  secret: string;
  baseURL: string;
  store?: () => ReadWriteStore;
  github?: { clientId: string; clientSecret: string };
  oidc?: OidcSignInConfig;
  password?: Partial<PasswordSignInConfig>;
  /** Test-only: how long startup waits for the OIDC discovery document. */
  oidcDiscoveryTimeoutMs?: number;
  /** Secure cookies (`__Secure-` prefix); on for every non-local origin. */
  secureCookies?: boolean;
}

export function isIdentityConfigured(env: Record<string, string | undefined> = process.env): boolean {
  return (env.AUTH_SECRET?.trim().length ?? 0) >= MIN_SECRET_LENGTH;
}

export function githubSignInConfigured(env: Record<string, string | undefined> = process.env): boolean {
  return !!env.GITHUB_SIGNIN_CLIENT_ID?.trim() && !!env.GITHUB_SIGNIN_CLIENT_SECRET?.trim();
}

/**
 * The external OpenID Connect provider, or null when the issuer, client ID or
 * client secret is missing. Throws on an invalid provider id or issuer.
 */
export function oidcSignInConfig(env: Record<string, string | undefined> = process.env): OidcSignInConfig | null {
  // Kept exactly as configured: the discovery document must name the same issuer.
  const issuer = env.OIDC_SIGNIN_ISSUER?.trim();
  const clientId = env.OIDC_SIGNIN_CLIENT_ID?.trim();
  const clientSecret = env.OIDC_SIGNIN_CLIENT_SECRET?.trim();
  if (!issuer || !clientId || !clientSecret) return null;
  const providerId = env.OIDC_SIGNIN_PROVIDER_ID?.trim() || 'oidc';
  if (!OIDC_PROVIDER_ID.test(providerId) || RESERVED_PROVIDER_IDS.has(providerId)) {
    throw new Error('OIDC_SIGNIN_PROVIDER_ID must be lower-case letters, digits and hyphens, and not credential, email or github');
  }
  const discoveryUrl = env.OIDC_SIGNIN_DISCOVERY_URL?.trim() || `${issuer.replace(/\/+$/, '')}/.well-known/openid-configuration`;
  for (const [name, value] of [['OIDC_SIGNIN_ISSUER', issuer], ['OIDC_SIGNIN_DISCOVERY_URL', discoveryUrl]] as const) {
    if (!isSecureUrl(value)) throw new Error(`${name} must be an https URL`);
  }
  const extraScopes = [...new Set((env.OIDC_SIGNIN_SCOPES ?? '').split(/[\s,]+/).filter(Boolean))].filter(scope => !BASE_OIDC_SCOPES.includes(scope));
  if (extraScopes.some(scope => !OIDC_SCOPE.test(scope))) throw new Error('OIDC_SIGNIN_SCOPES must be scope names separated by spaces or commas');
  const resource = env.OIDC_SIGNIN_RESOURCE?.trim() || undefined;
  if (resource !== undefined && (!isSecureUrl(resource) || new URL(resource).hash)) throw new Error('OIDC_SIGNIN_RESOURCE must be an https URL without a fragment');
  const signUp = switchedOn('OIDC_SIGNIN_SIGNUP', env.OIDC_SIGNIN_SIGNUP, false);
  const appParam = appAuthorizationParam(env.OIDC_SIGNIN_APP_PARAM);
  return {
    providerId, name: env.OIDC_SIGNIN_NAME?.trim() || 'SSO', issuer, discoveryUrl, clientId, clientSecret,
    ...(extraScopes.length ? { extraScopes } : {}), ...(resource ? { resource } : {}), ...(signUp ? { signUp } : {}),
    ...(appParam ? { appParam } : {}),
  };
}

/** Parameters of the authorization request that Core or the sign-in library sets itself. */
const RESERVED_AUTHORIZATION_PARAMS = new Set([
  'client_id', 'client_secret', 'redirect_uri', 'response_type', 'response_mode', 'scope', 'state', 'nonce', 'code_challenge',
  'code_challenge_method', 'resource', 'prompt', 'max_age', 'login_hint', 'id_token_hint', 'acr_values', 'claims', 'request',
  'request_uri', 'display', 'ui_locales', 'audience', 'access_type',
  // The same name and value mark an ended app session as a claim of a logout token (oidc-logout.ts), so the
  // name is never a claim every token has.
  'iss', 'aud', 'sub', 'sid', 'exp', 'iat', 'nbf', 'jti', 'events', 'typ', 'azp', 'auth_time', 'acr', 'amr', 'at_hash', 'c_hash',
]);
const APP_PARAM = /^([a-z][a-z0-9_]{0,39})=([A-Za-z0-9._-]{1,64})$/;

function appAuthorizationParam(setting: string | undefined): { name: string; value: string } | null {
  const text = setting?.trim();
  if (!text) return null;
  const match = APP_PARAM.exec(text);
  if (!match || RESERVED_AUTHORIZATION_PARAMS.has(match[1]!)) {
    throw new Error('OIDC_SIGNIN_APP_PARAM must be name=value: a lower-case name of letters, digits and underscores that is not a standard authorization parameter or token claim, and a value of letters, digits, dots, hyphens and underscores');
  }
  return { name: match[1]!, value: match[2]! };
}

/**
 * `AUTH_PASSWORD_SIGNIN=off` also turns off password sign-up: such an account
 * could not sign in. Throws on a value that is neither on nor off.
 */
export function passwordSignInConfig(env: Record<string, string | undefined> = process.env): PasswordSignInConfig {
  const signIn = switchedOn('AUTH_PASSWORD_SIGNIN', env.AUTH_PASSWORD_SIGNIN);
  const signUp = switchedOn('AUTH_PASSWORD_SIGNUP', env.AUTH_PASSWORD_SIGNUP);
  return { signIn, signUp: signIn && signUp };
}

const SWITCH_ON = new Set(['on', 'true', '1']);
const SWITCH_OFF = new Set(['off', 'false', '0']);

/** `fallback` when unset; a misspelt value fails loudly instead of leaving the switch as it was. */
function switchedOn(name: string, value: string | undefined, fallback = true): boolean {
  const normalized = (value ?? '').trim().toLowerCase();
  if (!normalized) return fallback;
  if (SWITCH_ON.has(normalized)) return true;
  if (SWITCH_OFF.has(normalized)) return false;
  throw new Error(`${name} must be on or off`);
}

/**
 * How people sign in here (provider-only.ts): provider-only while an external access provider decides
 * access (ACCESS_PROVIDER_MODE=enforce), and then a misconfiguration without OpenID Connect sign-in or
 * accounts; otherwise standard. A configuration that cannot be read counts as a misconfiguration, so it
 * never falls back to passwords.
 */
export function signInMode(env: Record<string, string | undefined> = process.env): SignInMode {
  try {
    if (!boundAccessProvider()) return { kind: 'standard' };
    return signInModeFor(true, isIdentityConfigured(env) ? oidcSignInConfig(env) : null);
  } catch (error) {
    return { kind: 'misconfigured', message: `Sign-in is unavailable: ${error instanceof Error ? error.message : 'the sign-in configuration cannot be read'}.` };
  }
}

/** The sign-in mode of an instance configured with `oidc`; a mode that cannot be read closes sign-in. */
function instanceSignInMode(oidc: OidcSignInConfig | undefined): SignInMode {
  try {
    return signInModeFor(!!boundAccessProvider(), oidc);
  } catch (error) {
    return { kind: 'misconfigured', message: `Sign-in is unavailable: ${error instanceof Error ? error.message : 'the sign-in configuration cannot be read'}.` };
  }
}

/** Default scrypt for new hashes; Firebase's modified scrypt only for imported ones. */
export async function verifyAccountPassword({ hash, password }: { hash: string; password: string }): Promise<boolean> {
  if (isFirebaseScryptHash(hash)) return verifyFirebaseScrypt(hash, password, firebaseScryptParamsFromEnv());
  return verifyPassword({ hash, password });
}

export function portalAuthOptions(config: PortalAuthConfig) {
  if (config.secret.length < MIN_SECRET_LENGTH) throw new Error(`AUTH_SECRET must be at least ${MIN_SECRET_LENGTH} characters`);
  const store = config.store ?? getStore;
  const origin = new URL(config.baseURL).origin;
  const passwordSignIn = config.password?.signIn ?? true;
  const passwordSignUp = passwordSignIn && (config.password?.signUp ?? true);
  return {
    appName: 'Typeroll',
    secret: config.secret,
    baseURL: origin,
    basePath: PORTAL_AUTH_BASE_PATH,
    trustedOrigins: [origin],
    database: storeAdapter({ store, prefix: PORTAL_AUTH_PREFIX }),
    user: {
      // A provider sign-in creates an account only for an address the
      // provider has verified. An unverified one could reserve someone
      // else's address, keep its provider login, and wait for the owner to
      // confirm or claim the account (claimUnconfirmedAccount).
      validateUserInfo: ({ user, source }) => {
        if (source.action === 'create-user' && source.method === 'oauth' && user.emailVerified !== true) {
          return { error: 'email_not_verified', errorDescription: 'The sign-in provider has not verified this email address.' };
        }
      },
      additionalFields: {
        // Set by platform operators; a disabled person cannot sign in and
        // existing sessions stop working.
        disabled: { type: 'boolean', required: false, defaultValue: false, input: false },
        // Delegated credentials (personal API tokens, MCP/OAuth connections)
        // granted before this moment stop working; set when an operator
        // revokes them, on a password reset and on every password change.
        credentialsValidAfter: { type: 'date', required: false, input: false, returned: false },
      },
    },
    emailAndPassword: {
      enabled: true,
      // AUTH_PASSWORD_SIGNUP=off; with password sign-in off, disabledPaths
      // below also refuses the routes.
      disableSignUp: !passwordSignUp,
      minPasswordLength: 12,
      maxPasswordLength: 128,
      // No session at sign-up: Better Auth then answers a sign-up for an
      // address that already has an account exactly like a new one (same
      // status and body shape), and mails the owner instead. A new account
      // signs in through the confirmation link (autoSignInAfterVerification).
      // Password sign-in of an unconfirmed account still works and reaches
      // only "Check your email" (lib/auth.ts), so earlier accounts keep access.
      // Confirming the address ends those sessions, and keeps the password
      // only in the browser that signed up (endAccessFromBeforeConfirmation).
      autoSignIn: false,
      requireEmailVerification: false,
      onExistingUserSignUp: async ({ user }) => {
        if (!await mayNotifyExistingSignUp(store, user.email)) return;
        await sendAccountMail(existingAccountSignUpMail(user.email, `${origin}/login`, await mailLanguage({ recipientUserId: user.id })));
      },
      revokeSessionsOnPasswordReset: true,
      resetPasswordTokenExpiresIn: 60 * 60,
      password: { hash: hashPassword, verify: verifyAccountPassword },
      sendResetPassword: async ({ user, url }) => { await sendAccountMail(passwordResetMail(user.email, url, await mailLanguage({ recipientUserId: user.id }))); },
      onPasswordReset: async ({ user }) => { await revokeDelegatedCredentials(store, user.id); },
    },
    emailVerification: {
      sendOnSignUp: true,
      sendOnSignIn: false,
      autoSignInAfterVerification: true,
      expiresIn: 60 * 60,
      sendVerificationEmail: async ({ user, url }) => { await sendAccountMail(verificationMail(user.email, url, await mailLanguage({ recipientUserId: user.id }))); },
    },
    verification: {
      // Better Auth would otherwise list every verification row and delete the expired ones one by one
      // on each lookup (a sign-in's state among them), a run of sequential store round trips. The store
      // removes expired rows itself (store-adapter.ts gives them a TTL), and every reader checks the expiry
      // (a sign-in's state carries its own). The cleanup ran after the lookup, so it never hid the row found.
      disableCleanup: true,
    },
    socialProviders: config.github ? {
      // Sign-in reads the person's email addresses and nothing else. GitHub
      // reports whether the address is verified; Better Auth links to an
      // existing account only when GitHub has verified it. An existing
      // account whose address was never confirmed is claimed: see
      // claimUnconfirmedAccount below.
      github: { clientId: config.github.clientId, clientSecret: config.github.clientSecret, scope: ['read:user', 'user:email'] },
    } : {},
    account: {
      // A GitHub or OIDC sign-in joins the existing account with the same
      // address only when the provider asserts that the address is verified.
      // No provider is trusted: Better Auth would link a trusted provider's
      // unverified address too.
      // requireLocalEmailVerified is off so that a password account someone
      // created with another person's address, and never confirmed, does not
      // lock the address's verified owner out of provider sign-in. The account
      // hook below removes that unconfirmed password before the link.
      accountLinking: { enabled: true, trustedProviders: [], allowDifferentEmails: false, requireLocalEmailVerified: false },
      encryptOAuthTokens: true,
      // Provider access tokens are not used after sign-in.
      storeAccountCookie: false,
    },
    session: {
      expiresIn: SESSION_LIFETIME_S,
      updateAge: 24 * 60 * 60,
      freshAge: 5 * 60,
      cookieCache: { enabled: false },
      // A session that began at the OpenID Connect provider records it, the provider's session id
      // (`sid`) when its ID token has one, and the ID token encrypted with the auth secret: sign-out
      // continues to the provider with it as id_token_hint, and the provider's back-channel logout ends
      // exactly these sessions (oidc-logout.ts). Neither the sid nor the ID token is returned.
      additionalFields: {
        signInProvider: { type: 'string', required: false, input: false },
        oidcSid: { type: 'string', required: false, input: false, returned: false },
        oidcIdToken: { type: 'string', required: false, input: false, returned: false },
      },
    },
    // Better Auth serves this route to browsers although the portal never uses it: it would check
    // passwords outside the shared budget (password-attempts.ts). Without password sign-in
    // (AUTH_PASSWORD_SIGNIN=off) the password routes answer 404 too (hooks.before, after provider-only
    // sign-in has answered them with its own refusal); existing sessions stay.
    disabledPaths: ['/verify-password'],
    plugins: config.oidc ? [externalOidc(config.oidc, config.oidcDiscoveryTimeoutMs ?? OIDC_DISCOVERY_TIMEOUT_MS)] : [],
    rateLimit: {
      enabled: true,
      window: 60,
      max: 60,
      customStorage: storeRateLimitStorage(store, PORTAL_AUTH_PREFIX),
      customRules: {
        '/sign-in/email': { window: 60, max: 10 },
        // Starts a redirect and checks no secret. Better Auth's own rule for /sign-in (3 in 10 seconds per
        // address) refuses colleagues behind one office address.
        '/sign-in/social': { window: 60, max: 60 },
        '/sign-up/email': { window: 60 * 10, max: 10 },
        '/request-password-reset': { window: 60 * 10, max: 5 },
        '/send-verification-email': { window: 60 * 10, max: 5 },
        '/reset-password': { window: 60 * 10, max: 10 },
      },
    },
    advanced: {
      cookiePrefix: PORTAL_COOKIE_PREFIX,
      useSecureCookies: config.secureCookies ?? !isLocalOrigin(origin),
      ipAddress: { ipAddressHeaders: ['cf-connecting-ip'] },
      // Explicit: Better Auth relaxes both checks under NODE_ENV=test.
      disableOriginCheck: false,
      disableCSRFCheck: false,
      defaultCookieAttributes: { sameSite: 'lax', httpOnly: true, path: '/' },
    },
    onAPIError: {
      // A provider's return that fails goes to the sign-in page, which explains it (auth-errors.ts) and offers
      // to sign in again, or continues when the browser is signed in after all (login-page.ts). Without this
      // Better Auth sends a failure it cannot tie to a sign-in to its own error page: a return whose state is
      // gone (`state_mismatch`, for example a sign-in that already finished in another tab, or a provider page
      // reloaded or opened again later) has no `errorCallbackURL` to use. A failure it can tie to one still
      // goes to that sign-in's `errorCallbackURL`, which keeps its `next`. Old links to /api/auth/error come here too.
      errorURL: `${origin}/login`,
    },
    databaseHooks: {
      user: {
        create: {
          // Better Auth answers a sign-up for an existing address with a
          // stand-in user whose absent optional fields are null. Store them
          // as null too, so a new account's answer has the same keys.
          before: async (user) => ({ data: { ...user, image: user.image ?? null } }),
        },
        update: {
          // The confirmation link is about to mark the address confirmed.
          before: async (data, ctx) => {
            if (ctx?.path === '/verify-email' && data.emailVerified === true && data.email === undefined) {
              await endAccessFromBeforeConfirmation(ctx, store, config.secret);
            }
          },
        },
        // An external access provider lets go of the person before their account is deleted.
        delete: { before: async (user) => { await forgetProviderPerson(config.oidc?.providerId, { id: user.id }); } },
      },
      account: {
        create: {
          before: async (account, ctx) => {
            if (account.providerId === 'credential') return;
            if (ctx) {
              await claimUnconfirmedAccount(ctx.context.internalAdapter, store, String(account.userId));
              if (await hasOtherProviderAccount(ctx.context.internalAdapter, account)) {
                throw ctx.redirect(`${origin}/login?${new URLSearchParams({ error: ADDRESS_BELONGS_TO_ANOTHER_ACCOUNT, provider: account.providerId })}`);
              }
            }
            rememberProviderSignIn(config.oidc?.providerId, account, ctx);
            // An external access provider receives the sign-in's tokens before they are dropped.
            await handOverProviderSignIn(config.oidc?.providerId, account, ctx as never);
            return { data: withoutProviderTokens(account) };
          },
        },
        // Removing the OpenID Connect link (claimUnconfirmedAccount) first removes it at the access provider.
        delete: { before: async (account) => { await forgetProviderPerson(config.oidc?.providerId, account); } },
        update: {
          // Every provider sign-in brings fresh tokens; the account keeps none (an
          // external access provider receives them first).
          before: async (account, ctx) => {
            rememberProviderSignIn(config.oidc?.providerId, account, ctx);
            await handOverProviderSignIn(config.oidc?.providerId, account, ctx as never);
            if (ctx) await followProviderAddress(ctx.context.internalAdapter, config.oidc?.providerId, account);
            return { data: withoutProviderTokens(account) };
          },
        },
      },
      session: {
        // A person who signs out (or whose session ends otherwise) is asked about again at their next sign-in.
        delete: { after: async (session) => { await forgetProviderAccess(session.userId); } },
        create: {
          before: async (session, ctx) => {
            const user = await ctx?.context.internalAdapter.findUserById(session.userId) as { disabled?: boolean } | null;
            if (!user || user.disabled) return false;
            const providerSignIn = ctx ? providerSignIns.get(ctx) : undefined;
            if (!providerSignIn) return;
            const oidcIdToken = await sealIdToken(ctx!.context.secretConfig, providerSignIn.idToken);
            return { data: { ...session, signInProvider: providerSignIn.providerId, oidcSid: providerSignIn.sid, oidcIdToken } };
          },
        },
      },
    },
    hooks: {
      // Changing the password checks the current one: the same budget as
      // confirming it (password-attempts.ts). Storage failure refuses.
      before: createAuthMiddleware(async ctx => {
        // Provider-only sign-in (provider-only.ts): only the OpenID Connect provider's redirect flow and
        // the routes of existing sessions stay open, decided on every request because the access
        // provider is a runtime binding.
        const mode = instanceSignInMode(config.oidc);
        const provider = ctx.path === '/callback/:id' ? (ctx.params as { id?: unknown } | undefined)?.id : (ctx.body as { provider?: unknown } | undefined)?.provider;
        const callbackURL = (ctx.query as { callbackURL?: unknown } | undefined)?.callbackURL;
        const closed = closedAuthRoute(mode, { path: ctx.path, provider, callbackURL });
        if (closed) {
          if (closed.redirect) throw ctx.redirect(`${origin}${closed.redirect}`);
          throw new APIError(closed.status === 503 ? 'SERVICE_UNAVAILABLE' : 'FORBIDDEN', { code: closed.code, message: closed.message });
        }
        if (!passwordSignIn && PASSWORD_PATHS.includes(ctx.path)) throw new APIError('NOT_FOUND');
        if (ctx.path === '/unlink-account' && mode.kind === 'provider_only') {
          await refuseUnlinkingLastProvider(ctx, mode.providerId);
          return;
        }
        // Only the redirect flow (state, PKCE and nonce) signs in or links a
        // provider account; an ID token posted on its own proves none of them.
        if ((ctx.path === '/sign-in/social' || ctx.path === '/link-social') && (ctx.body as { idToken?: unknown } | undefined)?.idToken !== undefined) {
          throw new APIError('BAD_REQUEST', { code: 'ID_TOKEN_SIGN_IN_NOT_SUPPORTED', message: 'Sign in through the provider.' });
        }
        if (ctx.path === '/sign-in/social' || ctx.path === '/link-social') {
          refuseAuthorizationParams(config.oidc, ctx.path, ctx.body);
          const body = ctx.path === '/sign-in/social' ? withAppAuthorizationParam(config.oidc, origin, ctx.body) : null;
          if (body) return { context: { body } };
          return;
        }
        if (ctx.path === '/unlink-account' && !passwordSignIn) {
          await refuseUnlinkingLastProvider(ctx);
          return;
        }
        if (ctx.path !== '/change-password') return;
        const current = await getSessionFromCtx(ctx);
        // No session, or one that cannot be read: refused, never checked uncounted.
        if (!current) throw new APIError('UNAUTHORIZED', { message: 'Sign in again.' });
        const attempt = await reservePasswordAttempt(store(), current.user.id).catch(fallBack('portal-auth/portalAuthOptions/reservePasswordAttempt', null));
        if (!attempt) throw new APIError('SERVICE_UNAVAILABLE', { message: 'Your password cannot be checked right now. Please try again shortly.' });
        if (!attempt.allowed) throw new APIError('TOO_MANY_REQUESTS', { message: 'Too many attempts. Please wait and try again.' });
      }),
      // An imported Firebase hash is replaced with the default algorithm on
      // the first successful sign-in; nobody has to reset a password.
      after: createAuthMiddleware(async ctx => {
        if (ctx.path === '/callback/:id') {
          // A sign-in that worked has a new session; its return path may hold anything.
          if (!ctx.context.newSession) logFailedProviderReturn(ctx.params, ctx.context.returned);
          return;
        }
        // A password change always ends delegated credentials (personal API
        // tokens, MCP connections), which may have been granted by whoever
        // knew the old password. Other browser sessions follow
        // revokeOtherSessions. The new session belongs to the person.
        if (ctx.path === '/change-password') {
          const userId = answeredUserId(ctx.context.returned);
          if (!userId) return;
          await returnPasswordAttempt(store(), userId);
          await revokeDelegatedCredentials(store, userId);
          return;
        }
        if (ctx.path === '/sign-up/email') {
          await rememberSignUpBrowser(ctx, ctx.context.returned, config.secret);
          return;
        }
        if (ctx.path !== '/sign-in/email') return;
        const userId = ctx.context.newSession?.user.id;
        const password = (ctx.body as { password?: unknown } | undefined)?.password;
        if (!userId || typeof password !== 'string') return;
        const accounts = await ctx.context.internalAdapter.findAccounts(userId);
        const credential = accounts.find(account => account.providerId === 'credential');
        if (!credential?.password || !isFirebaseScryptHash(credential.password)) return;
        await ctx.context.internalAdapter.updatePassword(userId, await ctx.context.password.hash(password));
      }),
    },
    telemetry: { enabled: false },
  } satisfies BetterAuthOptions;
}

/**
 * A provider's return that ends in an error answers with a redirect, so the request log (error-log.ts) does
 * not see it. Logs its error code and provider: never the redirect itself, the `error_description` (the
 * provider's free text), the state, the code or a cookie.
 */
function logFailedProviderReturn(params: unknown, returned: unknown): void {
  const location = redirectLocation(returned);
  if (!location) return;
  let error: string | null;
  try { error = new URL(location, 'https://portal.invalid').searchParams.get('error'); } catch { return; }
  if (!error) return;
  const code = signInErrorReference(error) ?? 'unrecognized';
  const provider = (params as { id?: unknown } | undefined)?.id;
  logFailure('sign_in_failed', `A provider sign-in returned with ${code}`, {
    code, ...(typeof provider === 'string' && OIDC_PROVIDER_ID.test(provider) ? { provider } : {}),
  }, isExpectedSignInError(code) ? 'warn' : 'error');
}

/** The location of a redirect Better Auth answered with (`ctx.redirect`, an APIError with status FOUND). */
function redirectLocation(returned: unknown): string | null {
  const answer = returned as { status?: unknown; statusCode?: unknown; headers?: unknown } | null | undefined;
  if (!answer || (answer.status !== 'FOUND' && answer.statusCode !== 302) || !answer.headers) return null;
  try { return new Headers(answer.headers as HeadersInit).get('location'); } catch { return null; }
}

/**
 * Better Auth adds a request's `additionalParams` to the provider's authorization request, after the configured
 * ones, so a caller could replace the OpenID Connect provider's `resource` or ask for another `prompt`. For that
 * provider only one passes, and only to sign in (not to link): `{ prompt: 'create' }` with OIDC_SIGNIN_SIGNUP on.
 * Other providers are unchanged.
 */
function refuseAuthorizationParams(oidc: OidcSignInConfig | undefined, path: string, body: unknown): void {
  const { provider, additionalParams } = (body ?? {}) as { provider?: unknown; additionalParams?: unknown };
  if (!oidc || provider !== oidc.providerId || additionalParams === undefined) return;
  if (path === '/sign-in/social' && oidc.signUp && isOnlyPrompt(additionalParams, PROVIDER_SIGN_UP_PARAMS.prompt)) return;
  throw new APIError('BAD_REQUEST', { code: 'AUTHORIZATION_PARAMS_NOT_ALLOWED', message: 'Sign in through the provider.' });
}

/**
 * The sign-in request with OIDC_SIGNIN_APP_PARAM added, or null when it does not apply. Core decides alone:
 * the name and value come from configuration, and it applies only to a sign-in at the OpenID Connect provider
 * that returns to the Typeroll app's approval page. Runs after refuseAuthorizationParams, so nothing a browser
 * sent can already carry or replace the parameter.
 */
function withAppAuthorizationParam(oidc: OidcSignInConfig | undefined, origin: string, body: unknown): Record<string, unknown> | null {
  const request = (body ?? {}) as { provider?: unknown; callbackURL?: unknown; additionalParams?: Record<string, string> };
  if (!oidc?.appParam || request.provider !== oidc.providerId || !returnsToAppApproval(origin, request.callbackURL)) return null;
  return { ...request, additionalParams: { ...request.additionalParams, [oidc.appParam.name]: oidc.appParam.value } };
}

function returnsToAppApproval(origin: string, callbackURL: unknown): boolean {
  if (typeof callbackURL !== 'string') return false;
  try {
    const url = new URL(callbackURL, origin);
    const clients = url.searchParams.getAll('client_id');
    return url.origin === origin && url.pathname === '/mcp/consent' && clients.length === 1 && clients[0] === MOBILE_CLIENT_ID;
  } catch { return false; }
}

/** The extra authorization parameters Core sends: account creation at the provider. */
export const PROVIDER_SIGN_UP_PARAMS = Object.freeze({ prompt: 'create' });

function isOnlyPrompt(value: unknown, prompt: string): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const entries = Object.entries(value);
  return entries.length === 1 && entries[0]![0] === 'prompt' && entries[0]![1] === prompt;
}

/** The OpenID Connect sign-in of a request (its endpoint context), for the session it then creates. */
const providerSignIns = new WeakMap<object, { providerId: string; sid: string | null; idToken: string }>();

/**
 * The provider's account is written with the ID token Better Auth has just verified: keep it and its
 * `sid` for the session (not the account, whose tokens are dropped).
 */
function rememberProviderSignIn(oidcProviderId: string | undefined, account: { providerId?: unknown; idToken?: unknown }, ctx: object | null | undefined): void {
  if (!ctx || !oidcProviderId || account.providerId !== oidcProviderId || typeof account.idToken !== 'string') return;
  providerSignIns.set(ctx, { providerId: oidcProviderId, sid: idTokenSessionId(account.idToken), idToken: account.idToken });
}

/** Better Auth routes that take or set a password. */
const PASSWORD_PATHS = ['/sign-in/email', '/sign-up/email', '/request-password-reset', '/reset-password', '/change-password'];

/** Provider tokens are not stored with the account; the session keeps the ID token for sign-out (rememberProviderSignIn). */
function withoutProviderTokens<T extends Record<string, unknown>>(account: T): T {
  const kept: Record<string, unknown> = { ...account };
  for (const field of ['idToken', 'accessToken', 'refreshToken'] as const) if (field in kept) kept[field] = null;
  return kept as T;
}

/**
 * Without password sign-in a password is no way in: unlinking must leave the
 * person at least one provider account, or the account is lost to them. With
 * provider-only sign-in that must be the `requiredProviderId` provider.
 */
async function refuseUnlinkingLastProvider(ctx: Parameters<typeof getSessionFromCtx>[0], requiredProviderId?: string): Promise<void> {
  const current = await getSessionFromCtx(ctx);
  if (!current) throw new APIError('UNAUTHORIZED', { message: 'Sign in again.' });
  // `accountId` is the account row's id.
  const { accountId } = (ctx.body ?? {}) as { accountId?: unknown };
  const accounts = await ctx.context.internalAdapter.findAccounts(current.user.id);
  // Provider-only sign-in: only the OpenID Connect provider is a way in.
  const remaining = accounts.filter(account => account.providerId !== 'credential' && account.id !== accountId
    && (!requiredProviderId || account.providerId === requiredProviderId));
  if (!remaining.length) throw new APIError('BAD_REQUEST', { code: 'FAILED_TO_UNLINK_LAST_ACCOUNT', message: 'This is your only way to sign in.' });
}

type OidcDiscovery = {
  issuer?: unknown;
  authorization_endpoint?: unknown;
  token_endpoint?: unknown;
  userinfo_endpoint?: unknown;
  jwks_uri?: unknown;
  id_token_signing_alg_values_supported?: unknown;
  end_session_endpoint?: unknown;
};

type DiscoveredEndpoints = {
  authorizationUrl: string; tokenUrl: string; userInfoUrl?: string; jwksUrl: string; algorithms: string[];
  /** RP-Initiated Logout; null without one, or when it is not an https URL (sign-out then stays local). */
  endSessionUrl: string | null;
};

/**
 * The discovery document's endpoints, or the reason it cannot be used: it
 * must name exactly the configured issuer (OpenID Connect Discovery 4.3),
 * reach every endpoint over HTTPS and sign ID tokens.
 */
export function checkOidcDiscovery(oidc: Pick<OidcSignInConfig, 'issuer'>, document: OidcDiscovery): DiscoveredEndpoints | string {
  if (document.issuer !== oidc.issuer) return `its issuer ${JSON.stringify(document.issuer)} is not the configured ${JSON.stringify(oidc.issuer)}`;
  const endpoints = { authorization_endpoint: document.authorization_endpoint, token_endpoint: document.token_endpoint, jwks_uri: document.jwks_uri };
  for (const [name, value] of Object.entries(endpoints)) {
    if (typeof value !== 'string' || !isSecureUrl(value)) return `${name} is not an https URL`;
  }
  if (document.userinfo_endpoint !== undefined && (typeof document.userinfo_endpoint !== 'string' || !isSecureUrl(document.userinfo_endpoint))) return 'userinfo_endpoint is not an https URL';
  const algorithms = document.id_token_signing_alg_values_supported;
  if (!Array.isArray(algorithms) || !algorithms.length || !algorithms.every(alg => typeof alg === 'string' && alg && alg !== 'none')) {
    return 'id_token_signing_alg_values_supported lists no signature algorithm';
  }
  return {
    authorizationUrl: endpoints.authorization_endpoint as string,
    tokenUrl: endpoints.token_endpoint as string,
    userInfoUrl: document.userinfo_endpoint as string | undefined,
    jwksUrl: endpoints.jwks_uri as string,
    algorithms: algorithms as string[],
    endSessionUrl: typeof document.end_session_endpoint === 'string' && isSecureUrl(document.end_session_endpoint) ? document.end_session_endpoint : null,
  };
}

/**
 * Sign-in with an external OpenID Connect provider through Better Auth's
 * generic OAuth plugin: authorization code with PKCE and a nonce, client
 * secret over HTTP Basic, and an ID token verified against the configured
 * issuer and the JWKS of a discovery document that names that issuer, with
 * the algorithms it lists (EdDSA included). The account is the token's
 * `sub`. Linking to an existing account by email follows accountLinking
 * above: only when the provider asserts `email_verified`; the provider is
 * deliberately not a trusted one, because Better Auth links trusted
 * providers without that.
 *
 * Discovery is done here rather than by the plugin, so that every use of the
 * provider, at startup or at a later retry, passes checkOidcDiscovery, and
 * so that a new isolate fetches the document once, not once here and again
 * in the plugin: the plugin is given the checked endpoints, and the ID token
 * settings it would have derived from discovery are set from the checked
 * document below.
 */
function externalOidc(oidc: OidcSignInConfig, discoveryTimeoutMs: number) {
  const config: GenericOAuthConfig = {
    providerId: oidc.providerId,
    name: oidc.name,
    // Endpoints come from discover(); without a discoveryUrl the plugin fetches nothing itself.
    authorizationUrl: '',
    clientId: oidc.clientId,
    clientSecret: oidc.clientSecret,
    tokenEndpointAuth: { method: 'client_secret_basic' },
    scopes: [...BASE_OIDC_SCOPES, ...(oidc.extraScopes ?? [])],
    pkce: true,
    // The ID token's subject names the account, as the plugin decides for a discovered OpenID provider.
    accountSubject: ({ tokens, profile }) => {
      if (tokens.idToken) return safeSubject(tokens.idToken);
      const sub = (profile as { sub?: unknown }).sub;
      return typeof sub === 'string' ? sub : '';
    },
    // RFC 8707: the provider issues the access token for this resource.
    ...(oidc.resource ? { authorizationUrlParams: { resource: oidc.resource }, tokenUrlParams: { resource: oidc.resource } } : {}),
  };
  const plugin = genericOAuth({ config: [config] });
  const init = plugin.init;
  type Context = Parameters<typeof init>[0];
  type Provider = Context['socialProviders'][number];

  const withinTimeout = async <T>(work: (signal: AbortSignal) => Promise<T>): Promise<T | null> => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<null>(resolve => { timer = setTimeout(() => { controller.abort(); resolve(null); }, discoveryTimeoutMs); });
    return Promise.race([work(controller.signal), timedOut]).finally(() => clearTimeout(timer));
  };

  // The provider built from a checked discovery document, or null (logged).
  // Every request waits for startup, session lookups included, so a slow or
  // broken provider is left out after the timeout and tried again at its
  // next sign-in; password sign-in and sessions keep working meanwhile.
  async function discover(ctx: Context): Promise<Provider | null> {
    try {
      const provider = await withinTimeout(async signal => {
        const response = await fetch(oidc.discoveryUrl, { headers: { accept: 'application/json' }, signal, redirect: 'manual' });
        if (!response.ok) throw new Error(`discovery answered ${response.status}`);
        const checked = checkOidcDiscovery(oidc, await response.json() as OidcDiscovery);
        if (typeof checked === 'string') throw new Error(`the discovery document cannot be used: ${checked}`);
        config.authorizationUrl = checked.authorizationUrl;
        config.tokenUrl = checked.tokenUrl;
        config.userInfoUrl = checked.userInfoUrl;
        config.endSessionEndpoint = checked.endSessionUrl ?? undefined;
        const built = (await init(ctx)).context.socialProviders.find(candidate => candidate.id === oidc.providerId);
        if (!built) throw new Error('the provider could not be set up from its discovery document');
        // Verify ID tokens, bound to the sign-in's nonce, against what was checked; logout tokens too.
        const jwks = createRemoteJWKSet(new URL(checked.jwksUrl));
        built.issuer = oidc.issuer;
        built.idToken = { jwks, issuer: oidc.issuer, audience: oidc.clientId, algorithms: checked.algorithms } as NonNullable<typeof built.idToken>;
        built.requiresIdTokenNonce = true;
        rememberOidcLogoutEndpoints(oidc.discoveryUrl, { endSessionUrl: checked.endSessionUrl, jwks, algorithms: checked.algorithms });
        return built;
      });
      if (!provider) ctx.logger.error(`OIDC sign-in "${oidc.providerId}": discovery took longer than ${discoveryTimeoutMs} ms; retrying at its next sign-in`);
      return provider;
    } catch (error) {
      ctx.logger.error(`OIDC sign-in "${oidc.providerId}" is unavailable: ${error instanceof Error ? error.message : 'discovery failed'}; retrying at its next sign-in`);
      return null;
    }
  }

  plugin.init = async ctx => {
    const provider = await discover(ctx);
    return { context: { socialProviders: provider ? [provider, ...ctx.socialProviders] : ctx.socialProviders, genericOAuthPendingDiscovery: new Map() } };
  };
  const requested = (ctx: { body?: unknown; query?: unknown; params?: unknown }) => {
    const body = (ctx.body ?? {}) as { provider?: unknown; providerId?: unknown };
    const id = body.provider ?? body.providerId ?? (ctx.query as { provider?: unknown } | undefined)?.provider ?? (ctx.params as { id?: unknown } | undefined)?.id;
    return id === oidc.providerId;
  };
  plugin.hooks.before.push({
    matcher: ctx => requested(ctx) && !ctx.context.socialProviders.some(provider => provider.id === oidc.providerId),
    handler: createAuthMiddleware(async ctx => {
      // Each request looks the provider up itself: a lookup shared between requests would be lost
      // with the request that began it.
      const provider = await discover(ctx.context);
      if (provider && !ctx.context.socialProviders.some(candidate => candidate.id === oidc.providerId)) ctx.context.socialProviders.unshift(provider);
    }),
  });
  return plugin;
}

/** The `sub` of an ID token whose signature the callback verifies; '' when it has none. */
function safeSubject(idToken: string): string {
  try {
    const sub = decodeJwt(idToken).sub;
    return typeof sub === 'string' ? sub : '';
  } catch {
    return '';
  }
}

type AccountAdapter = {
  findUserById(userId: string): Promise<{ emailVerified?: boolean } | null>;
  findAccounts(userId: string): Promise<Array<{ id: string; providerId: string; accountId?: string }>>;
  deleteAccount(id: string): Promise<void>;
  deleteUserSessions(userId: string): Promise<void>;
};

/**
 * A provider account is about to be linked to `userId`. Better Auth links
 * only when the provider verified the same address (no trusted providers,
 * equal emails), so the person signing in controls it. If the local account
 * never confirmed its address, whoever set up its ways in, a password or
 * another provider login, did not prove that control: remove every account
 * already linked, end its sessions and delegated credentials, and let the
 * verified owner take the account over with the one being linked. Better
 * Auth then marks the address confirmed. A confirmed account is left
 * unchanged.
 */
export async function claimUnconfirmedAccount(adapter: AccountAdapter, store: () => ReadWriteStore, userId: string): Promise<boolean> {
  const user = await adapter.findUserById(userId);
  if (!user || user.emailVerified) return false;
  const accounts = await adapter.findAccounts(userId);
  // End what the earlier ways in may have planted before removing them: a removal can fail part way
  // (an access provider that cannot forget the person refuses it), and must not leave a session or a
  // delegated credential of theirs valid.
  await adapter.deleteUserSessions(userId);
  if (accounts.length) await revokeDelegatedCredentials(store, userId);
  for (const account of accounts) await adapter.deleteAccount(account.id);
  return accounts.length > 0;
}

type HookContext = Parameters<typeof getSessionFromCtx>[0];

/**
 * What the browser that signed up holds for the account and password its sign-up created. Only the
 * instance can compute it, and it changes with the account and with the password.
 */
function signUpBrowserProof(secret: string, userId: string, passwordHash: string): string {
  return crypto.createHmac('sha256', secret).update(`sign-up-browser\n${userId}\n${passwordHash}`).digest('base64url');
}

/** The proofs a browser holds, newest last; anything else in the cookie is dropped. */
function signUpBrowserProofs(value: string | null | undefined): string[] {
  return (value ?? '').split('.').filter(entry => SIGN_UP_BROWSER_PROOF.test(entry)).slice(-SIGN_UP_BROWSER_PROOFS);
}

/**
 * A successful sign-up adds one entry to the browser's cookie: the proof for the account it created, or a
 * random value of the same form when the address already had an account, so the two answers stay alike.
 * Earlier entries stay, so signing up again for the same address does not lose the first sign-up's proof.
 */
async function rememberSignUpBrowser(ctx: HookContext, returned: unknown, secret: string): Promise<void> {
  const userId = answeredUserId(returned);
  if (!userId) return;
  const accounts = await ctx.context.internalAdapter.findAccounts(userId);
  const password = accounts.find(account => account.providerId === 'credential')?.password;
  const entry = password ? signUpBrowserProof(secret, userId, password) : crypto.randomBytes(32).toString('base64url');
  const cookie = ctx.context.createAuthCookie(SIGN_UP_BROWSER_COOKIE, { maxAge: SIGN_UP_BROWSER_LIFETIME_S });
  const entries = [...signUpBrowserProofs(ctx.getCookie(cookie.name)), entry].slice(-SIGN_UP_BROWSER_PROOFS);
  ctx.setCookie(cookie.name, entries.join('.'), cookie.attributes);
}

/**
 * A confirmation link is about to confirm an address. Until now nobody had proved control of it, so the
 * ways into the account may be someone else's: every session and delegated credential ends, a provider
 * login goes, and the password stays only when the link opens in the browser whose sign-up set it
 * (signUpBrowserProof). Anywhere else the password is removed, and the person, signed in by the link,
 * sets one through a password reset. Better Auth creates the link's own session after this. A failure
 * refuses the confirmation.
 */
async function endAccessFromBeforeConfirmation(ctx: HookContext, store: () => ReadWriteStore, secret: string): Promise<void> {
  const adapter = ctx.context.internalAdapter;
  // Better Auth has verified the link's signature and expiry before it updates the user.
  let email: unknown;
  try { email = decodeJwt(String((ctx.query as { token?: unknown } | undefined)?.token)).email; } catch { email = undefined; }
  const found = typeof email === 'string' ? await adapter.findUserByEmail(email) : null;
  if (!found) throw new APIError('BAD_REQUEST', { code: 'INVALID_TOKEN', message: 'This link cannot be used.' });
  const userId = found.user.id;
  const cookie = ctx.context.createAuthCookie(SIGN_UP_BROWSER_COOKIE);
  const presented = signUpBrowserProofs(ctx.getCookie(cookie.name));
  for (const account of await adapter.findAccounts(userId)) {
    const expected = account.providerId === 'credential' && account.password ? Buffer.from(signUpBrowserProof(secret, userId, account.password)) : null;
    const sameBrowser = !!expected && presented.some(entry => crypto.timingSafeEqual(Buffer.from(entry), expected));
    if (!sameBrowser) await adapter.deleteAccount(account.id);
  }
  await adapter.deleteUserSessions(userId);
  await revokeDelegatedCredentials(store, userId);
}

/**
 * Whether the person an address leads to already signs in with another account at the same provider. Addresses
 * are reused: a company gives a former employee's address to someone new. The provider then rightly calls it
 * verified for both, and linking by address would hand the new person the earlier one's account. One person has
 * one account per provider, so this is someone else.
 */
async function hasOtherProviderAccount(adapter: Pick<AccountAdapter, 'findAccounts'>, account: { userId?: unknown; providerId?: unknown; accountId?: unknown }): Promise<boolean> {
  const accounts = await adapter.findAccounts(String(account.userId));
  return accounts.some(existing => existing.providerId === account.providerId && existing.accountId !== account.accountId);
}

/**
 * The person's address follows the OpenID Connect provider's when it changed there, so the old one is free for
 * whoever has it next. Only a verified address nobody else has, and only for a person without a password, whose
 * sign-in address is their own to change. Never fails the sign-in.
 */
async function followProviderAddress(
  adapter: Pick<AccountAdapter, 'findAccounts' | 'findUserById'> & {
    findAccountByKey(key: { providerId: string; accountId: string }): Promise<{ userId: string } | null>;
    findUserByEmail(email: string): Promise<unknown>;
    updateUser(userId: string, data: Record<string, unknown>): Promise<unknown>;
  },
  oidcProviderId: string | undefined, account: { providerId?: unknown; idToken?: unknown },
): Promise<void> {
  if (!oidcProviderId || account.providerId !== oidcProviderId || typeof account.idToken !== 'string') return;
  try {
    const claims = decodeJwt(account.idToken) as { sub?: unknown; email?: unknown; email_verified?: unknown };
    if (typeof claims.sub !== 'string' || typeof claims.email !== 'string' || claims.email_verified !== true) return;
    const email = claims.email.trim().toLowerCase();
    const linked = await adapter.findAccountByKey({ providerId: oidcProviderId, accountId: claims.sub });
    const user = linked ? await adapter.findUserById(linked.userId) as { id: string; email?: string } | null : null;
    if (!linked || !user || !email || user.email === email || await adapter.findUserByEmail(email)) return;
    if ((await adapter.findAccounts(linked.userId)).some(existing => existing.providerId === 'credential')) return;
    await adapter.updateUser(linked.userId, { email });
  } catch (error) {
    console.error('[auth] the address could not follow the provider:', error instanceof Error ? error.name : 'unknown error');
  }
}

/**
 * At most one "someone tried to sign up" notice per address and hour, so
 * repeated sign-ups cannot flood the owner's inbox. Counted like
 * limitAuthRequest (auth-request.ts), but in this instance's store. The
 * sign-up answer is the same either way; a storage failure sends nothing.
 */
async function mayNotifyExistingSignUp(store: () => ReadWriteStore, email: string): Promise<boolean> {
  try {
    const key = `existing-signup:${email.trim().toLowerCase()}`;
    return (await consumeRateLimit(store(), 'auth_rate_limits', key, 1, EXISTING_SIGNUP_NOTICE_WINDOW_MS)).allowed;
  } catch (error) {
    logSkipped('portal-auth/mayNotifyExistingSignUp/toLowerCase', error);
    return false;
  }
}

/** The user a successful password change or sign-up answers with; a refusal has none. */
function answeredUserId(returned: unknown): string | undefined {
  if (!returned || typeof returned !== 'object' || returned instanceof Error) return undefined;
  const id = (returned as { user?: { id?: unknown } }).user?.id;
  return typeof id === 'string' && id ? id : undefined;
}

/**
 * Refuse every personal API token and MCP/OAuth connection the person granted
 * until now (identity/account-standing.ts). Portal sessions are not affected.
 */
async function revokeDelegatedCredentials(store: () => ReadWriteStore, userId: string): Promise<void> {
  const now = new Date().toISOString();
  const updated = await store().compareAndUpdateDoc(`${PORTAL_AUTH_PREFIX}_user/${userId}`, () => true, { credentialsValidAfter: now });
  if (!updated) throw new Error('Could not revoke delegated credentials');
}

export function createPortalAuth(config: PortalAuthConfig) {
  const auth = betterAuth(portalAuthOptions(config));
  const handler = auth.handler;
  // Each request may reuse the rows it read itself (withRequestReads, store-adapter.ts).
  auth.handler = (request: Request) => withRequestReads(() => handler(request));
  return auth;
}

export type PortalAuth = ReturnType<typeof createPortalAuth>;

// The instance every request shares, once its startup has settled. Startup can wait for the sign-in
// provider's discovery document, and on Workers that wait belongs to the request that began it: when
// that request ends first, the wait is dropped and never settles. So an instance is shared only after
// it has started; until then each request uses its own.
let cached: { key: string; auth: PortalAuth } | null = null;
const starting = new WeakMap<object, { key: string; auth: PortalAuth }>();

const onWorkers = () => (globalThis as { navigator?: { userAgent?: string } }).navigator?.userAgent === 'Cloudflare-Workers';

/** The configured instance, or null when AUTH_SECRET is not set. */
export function getPortalAuth(env: Record<string, string | undefined> = process.env): PortalAuth | null {
  if (!isIdentityConfigured(env)) return null;
  // Only a local run falls back to the development origin.
  const baseURL = env.PORTAL_PUBLIC_URL?.trim() || (isProductionRuntime(env) ? '' : 'http://localhost:4321');
  if (!baseURL) throw new Error('PORTAL_PUBLIC_URL is required for sign-in');
  const github = githubSignInConfigured(env) ? { clientId: env.GITHUB_SIGNIN_CLIENT_ID!.trim(), clientSecret: env.GITHUB_SIGNIN_CLIENT_SECRET!.trim() } : undefined;
  const oidc = oidcSignInConfig(env) ?? undefined;
  const password = passwordSignInConfig(env);
  const key = JSON.stringify([env.AUTH_SECRET, baseURL, github?.clientId, oidc, password]);
  if (cached?.key === key) return cached.auth;
  const scope = currentRequestScope();
  const own = scope ? starting.get(scope) : undefined;
  if (own?.key === key) return own.auth;
  const entry = { key, auth: createPortalAuth({ secret: env.AUTH_SECRET!.trim(), baseURL, github, oidc, password }) };
  if (scope) starting.set(scope, entry);
  if (scope || onWorkers()) {
    // A startup that fails is not kept: the next request starts again.
    void entry.auth.$context.then(() => { cached = entry; }, () => undefined);
  } else {
    // A script or a test on Node.js: nothing ends under the startup.
    cached = entry;
  }
  return entry.auth;
}

/** Test-only: forget the cached instance. */
export function _resetPortalAuthForTests(): void {
  cached = null;
}

/** HTTPS, or HTTP on this computer for local development. */
function isSecureUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || isLocalOrigin(url.origin);
  } catch {
    return false;
  }
}

function isLocalOrigin(origin: string): boolean {
  const { hostname, protocol } = new URL(origin);
  return protocol === 'http:' && (hostname === 'localhost' || hostname === '127.0.0.1' || hostname.endsWith('.localhost'));
}
