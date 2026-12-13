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
//                                (OIDC_SIGNIN_PROVIDER_ID, OIDC_SIGNIN_DISCOVERY_URL)
//   AUTH_PASSWORD_SIGNUP=off     no new password accounts
//   AUTH_PASSWORD_SIGNIN=off     no password sign-in, sign-up, reset or change
//   ACCOUNT_EMAIL                provider for confirmation and reset mail
//   LEGACY_FIREBASE_SCRYPT       only while imported Firebase hashes remain

import { betterAuth, type BetterAuthOptions } from 'better-auth';
import { APIError, createAuthMiddleware, getSessionFromCtx } from 'better-auth/api';
import { hashPassword, verifyPassword } from 'better-auth/crypto';
import { genericOAuth, type GenericOAuthConfig } from 'better-auth/plugins/generic-oauth';
import { getStore, type ReadWriteStore } from '../datastore';
import { sendAccountMail, verificationMail, passwordResetMail, existingAccountSignUpMail } from './account-mail';
import { firebaseScryptParamsFromEnv, isFirebaseScryptHash, verifyFirebaseScrypt } from './firebase-scrypt';
import { consumeRateLimit, storeAdapter, storeRateLimitStorage } from './store-adapter';
import { reservePasswordAttempt, returnPasswordAttempt } from './password-attempts';
import { isProductionRuntime } from '../local-e2e';

import { PORTAL_AUTH_BASE_PATH, PORTAL_AUTH_PREFIX, PORTAL_COOKIE_PREFIX } from './constants';

export { PORTAL_AUTH_BASE_PATH, PORTAL_AUTH_PREFIX, PORTAL_COOKIE_PREFIX };
const SESSION_LIFETIME_S = 14 * 24 * 60 * 60;
const MIN_SECRET_LENGTH = 32;
const EXISTING_SIGNUP_NOTICE_WINDOW_MS = 60 * 60 * 1000;
/** Every request waits for provider discovery when the instance starts; see externalOidc. */
const OIDC_DISCOVERY_TIMEOUT_MS = 5_000;
const OIDC_PROVIDER_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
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
  const issuer = env.OIDC_SIGNIN_ISSUER?.trim().replace(/\/+$/, '');
  const clientId = env.OIDC_SIGNIN_CLIENT_ID?.trim();
  const clientSecret = env.OIDC_SIGNIN_CLIENT_SECRET?.trim();
  if (!issuer || !clientId || !clientSecret) return null;
  const providerId = env.OIDC_SIGNIN_PROVIDER_ID?.trim() || 'oidc';
  if (!OIDC_PROVIDER_ID.test(providerId) || RESERVED_PROVIDER_IDS.has(providerId)) {
    throw new Error('OIDC_SIGNIN_PROVIDER_ID must be lower-case letters, digits and hyphens, and not credential, email or github');
  }
  const discoveryUrl = env.OIDC_SIGNIN_DISCOVERY_URL?.trim() || `${issuer}/.well-known/openid-configuration`;
  for (const [name, value] of [['OIDC_SIGNIN_ISSUER', issuer], ['OIDC_SIGNIN_DISCOVERY_URL', discoveryUrl]] as const) {
    if (!isSecureUrl(value)) throw new Error(`${name} must be an https URL`);
  }
  return { providerId, name: env.OIDC_SIGNIN_NAME?.trim() || 'SSO', issuer, discoveryUrl, clientId, clientSecret };
}

/** `AUTH_PASSWORD_SIGNIN=off` also turns off password sign-up: such an account could not sign in. */
export function passwordSignInConfig(env: Record<string, string | undefined> = process.env): PasswordSignInConfig {
  const signIn = switchedOn(env.AUTH_PASSWORD_SIGNIN);
  return { signIn, signUp: signIn && switchedOn(env.AUTH_PASSWORD_SIGNUP) };
}

function switchedOn(value: string | undefined): boolean {
  const normalized = (value ?? '').trim().toLowerCase();
  return normalized !== 'off' && normalized !== 'false' && normalized !== '0';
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
      autoSignIn: false,
      requireEmailVerification: false,
      onExistingUserSignUp: async ({ user }) => {
        if (!await mayNotifyExistingSignUp(store, user.email)) return;
        await sendAccountMail(existingAccountSignUpMail(user.email, `${origin}/login`));
      },
      revokeSessionsOnPasswordReset: true,
      resetPasswordTokenExpiresIn: 60 * 60,
      password: { hash: hashPassword, verify: verifyAccountPassword },
      sendResetPassword: async ({ user, url }) => { await sendAccountMail(passwordResetMail(user.email, url)); },
      onPasswordReset: async ({ user }) => { await revokeDelegatedCredentials(store, user.id); },
    },
    emailVerification: {
      sendOnSignUp: true,
      sendOnSignIn: false,
      autoSignInAfterVerification: true,
      expiresIn: 60 * 60,
      sendVerificationEmail: async ({ user, url }) => { await sendAccountMail(verificationMail(user.email, url)); },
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
    },
    // Better Auth serves this route to browsers although the portal never uses it: it would check
    // passwords outside the shared budget (password-attempts.ts). Without password sign-in
    // (AUTH_PASSWORD_SIGNIN=off) the password routes answer 404 too; existing sessions stay.
    disabledPaths: ['/verify-password', ...passwordSignIn ? [] : PASSWORD_PATHS],
    plugins: config.oidc ? [externalOidc(config.oidc, config.oidcDiscoveryTimeoutMs ?? OIDC_DISCOVERY_TIMEOUT_MS)] : [],
    rateLimit: {
      enabled: true,
      window: 60,
      max: 60,
      customStorage: storeRateLimitStorage(store, PORTAL_AUTH_PREFIX),
      customRules: {
        '/sign-in/email': { window: 60, max: 10 },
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
    databaseHooks: {
      user: {
        create: {
          // Better Auth answers a sign-up for an existing address with a
          // stand-in user whose absent optional fields are null. Store them
          // as null too, so a new account's answer has the same keys.
          before: async (user) => ({ data: { ...user, image: user.image ?? null } }),
        },
      },
      account: {
        create: {
          before: async (account, ctx) => {
            if (account.providerId === 'credential' || !ctx) return;
            await claimUnconfirmedAccount(ctx.context.internalAdapter, store, String(account.userId));
          },
        },
      },
      session: {
        create: {
          before: async (session, ctx) => {
            const user = await ctx?.context.internalAdapter.findUserById(session.userId) as { disabled?: boolean } | null;
            if (!user || user.disabled) return false;
          },
        },
      },
    },
    hooks: {
      // Changing the password checks the current one: the same budget as
      // confirming it (password-attempts.ts). Storage failure refuses.
      before: createAuthMiddleware(async ctx => {
        if (ctx.path !== '/change-password') return;
        const current = await getSessionFromCtx(ctx);
        // No session, or one that cannot be read: refused, never checked uncounted.
        if (!current) throw new APIError('UNAUTHORIZED', { message: 'Sign in again.' });
        const attempt = await reservePasswordAttempt(store(), current.user.id).catch(() => null);
        if (!attempt) throw new APIError('SERVICE_UNAVAILABLE', { message: 'Your password cannot be checked right now. Please try again shortly.' });
        if (!attempt.allowed) throw new APIError('TOO_MANY_REQUESTS', { message: 'Too many attempts. Please wait and try again.' });
      }),
      // An imported Firebase hash is replaced with the default algorithm on
      // the first successful sign-in; nobody has to reset a password.
      after: createAuthMiddleware(async ctx => {
        // A password change always ends delegated credentials (personal API
        // tokens, MCP connections), which may have been granted by whoever
        // knew the old password. Other browser sessions follow
        // revokeOtherSessions. The new session belongs to the person.
        if (ctx.path === '/change-password') {
          const userId = changedPasswordUserId(ctx.context.returned);
          if (!userId) return;
          await returnPasswordAttempt(store(), userId);
          await revokeDelegatedCredentials(store, userId);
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

/** Better Auth routes that take or set a password. */
const PASSWORD_PATHS = ['/sign-in/email', '/sign-up/email', '/request-password-reset', '/reset-password', '/change-password'];

/**
 * Sign-in with an external OpenID Connect provider through Better Auth's
 * generic OAuth plugin: authorization code with PKCE and a nonce, client
 * secret over HTTP Basic, and an ID token verified against the issuer's
 * discovered JWKS, with the algorithms the discovery document lists (EdDSA
 * included). The account is the token's `sub`. Linking to an existing
 * account by email follows accountLinking above: only when the provider
 * asserts `email_verified`; the provider is deliberately not a trusted one,
 * because Better Auth links trusted providers without that.
 */
function externalOidc(oidc: OidcSignInConfig, discoveryTimeoutMs: number) {
  const config: GenericOAuthConfig = {
    providerId: oidc.providerId,
    name: oidc.name,
    discoveryUrl: oidc.discoveryUrl,
    requireIdTokenVerification: true,
    clientId: oidc.clientId,
    clientSecret: oidc.clientSecret,
    tokenEndpointAuth: { method: 'client_secret_basic' },
    scopes: ['openid', 'profile', 'email'],
    pkce: true,
  };
  const plugin = genericOAuth({ config: [config] });
  const init = plugin.init;
  // Discovery runs when the instance starts, and every request waits for
  // that, session lookups included. A slow provider must not hold up the
  // portal: after the timeout the provider is left out as after a failed
  // discovery, and the next sign-in with it discovers again.
  plugin.init = async ctx => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), discoveryTimeoutMs); });
    const started = await Promise.race([init(ctx), timedOut]).finally(() => clearTimeout(timer));
    if (started) return started;
    ctx.logger.error(`Discovery for "${config.providerId}" took longer than ${discoveryTimeoutMs} ms; retrying at its next sign-in`);
    return { context: { socialProviders: ctx.socialProviders, genericOAuthPendingDiscovery: new Map([[config.providerId, { config }]]) } };
  };
  return plugin;
}

type AccountAdapter = {
  findUserById(userId: string): Promise<{ emailVerified?: boolean } | null>;
  findAccounts(userId: string): Promise<Array<{ id: string; providerId: string }>>;
  deleteAccount(id: string): Promise<void>;
  deleteUserSessions(userId: string): Promise<void>;
};

/**
 * A social account is about to be linked to `userId`. Better Auth links only
 * when the provider verified the same address (no trusted providers, equal
 * emails), so the person signing in controls it. If the local account never
 * confirmed its address, whoever chose its password did not prove that
 * control: remove the password, end its sessions and delegated credentials,
 * and let the verified owner take the account over. Better Auth then marks the
 * address confirmed. A confirmed account is left unchanged.
 */
export async function claimUnconfirmedAccount(adapter: AccountAdapter, store: () => ReadWriteStore, userId: string): Promise<boolean> {
  const user = await adapter.findUserById(userId);
  if (!user || user.emailVerified) return false;
  const passwords = (await adapter.findAccounts(userId)).filter(account => account.providerId === 'credential');
  if (!passwords.length) return false;
  for (const account of passwords) await adapter.deleteAccount(account.id);
  await adapter.deleteUserSessions(userId);
  await revokeDelegatedCredentials(store, userId);
  return true;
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
  } catch {
    return false;
  }
}

/** The account whose password changed: only a successful change answers with its user. */
function changedPasswordUserId(returned: unknown): string | undefined {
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
  return betterAuth(portalAuthOptions(config));
}

export type PortalAuth = ReturnType<typeof createPortalAuth>;

let cached: { key: string; auth: PortalAuth } | null = null;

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
  if (cached?.key !== key) cached = { key, auth: createPortalAuth({ secret: env.AUTH_SECRET!.trim(), baseURL, github, oidc, password }) };
  return cached.auth;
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
