// Access and refresh tokens are client-bound, authenticated encrypted envelopes.
// Embedded API keys are checked for live revocation on every use; authorization
// codes are opaque single-use grants.

import crypto from 'node:crypto';
import { paths } from '@typeroll/shared';
import { getStore } from './datastore';

const ACCESS_TTL_SECONDS = 60 * 60; // 1 hour
// A connection lasts until it is revoked: refresh tokens have no practical
// expiry. Each one is single-use; its chain head below detects a replay.
const REFRESH_TTL_SECONDS = 60 * 60 * 24 * 365 * 100;
// A client that lost the response may present the token it just rotated again
// within this short window and receives the same successor; later it is a
// replay.
const REFRESH_RETRY_WINDOW_MS = 60 * 1000;
const CODE_TTL_SECONDS = 10 * 60; // 10 minutes
/** How long an authorization code can be exchanged. */
export const AUTHORIZATION_CODE_TTL_MS = CODE_TTL_SECONDS * 1000;

type TokenKind = 'access' | 'refresh';
/**
 * What a token may be used for. `mcp` (the default, and every token minted
 * before scopes existed) is accepted only by the MCP endpoint; `build_agent`
 * only by the build-agent registration endpoint, with its own audience;
 * `mobile` (the Typeroll app, lib/mobile-app.ts) only by the REST API.
 */
export type OAuthScope = 'mcp' | 'build_agent' | 'mobile';
/** The Organization (and optionally one Site) a `build_agent` grant was approved for. */
export interface BuildAgentTarget { org_id: string; site_id: string | null }
const SCOPES: readonly OAuthScope[] = ['mcp', 'build_agent', 'mobile'];

interface TokenPayload {
  /** The underlying typeroll_live_... key. Embedded so the MCP route can
   *  loopback into /api/v1/* without a separate store lookup. */
  api_key: string;
  client_id: string;
  /** Audience (this portal's MCP endpoint URL). RFC 8707. */
  aud: string;
  /** Distinguishes access credentials from refresh credentials. */
  kind: TokenKind;
  /** Issued-at and expiry (seconds since epoch). */
  iat: number;
  exp: number;
  /** Random id so two tokens minted in the same second are still distinct. */
  jti: string;
  /** Absent on tokens minted before scopes existed: those are `mcp`. */
  scope?: OAuthScope;
  /** Required for `build_agent`. */
  target?: BuildAgentTarget;
}

function validTarget(target: unknown): target is BuildAgentTarget {
  const value = target as BuildAgentTarget | null;
  const segment = (id: unknown) => typeof id === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(id);
  return !!value && typeof value === 'object' && segment(value.org_id) && (value.site_id === null || segment(value.site_id));
}

function getSigningKey(): Buffer {
  const raw = process.env.MCP_OAUTH_SIGNING_KEY;
  if (!raw || raw.length < 32) {
    throw new Error(
      'MCP_OAUTH_SIGNING_KEY is not set or is shorter than 32 chars. ' +
        'Generate one with `node -e "console.log(require(\'node:crypto\').randomBytes(32).toString(\'base64url\'))"`.',
    );
  }
  return Buffer.from(raw, 'utf8');
}

function b64urlJSON(obj: unknown): string {
  return Buffer.from(JSON.stringify(obj)).toString('base64url');
}

function ttlFor(kind: TokenKind): number {
  if (kind === 'access') return ACCESS_TTL_SECONDS;
  return REFRESH_TTL_SECONDS;
}

export interface IssueArgs {
  apiKey: string;
  audience: string;
  kind: TokenKind;
  /** The registered OAuth client the token is bound to. */
  clientId: string;
  expiresAt?: number;
  /** Token id; refresh rotation records it as the chain head. */
  jti?: string;
  /** Default `mcp`. A `build_agent` token needs its target. */
  scope?: OAuthScope;
  target?: BuildAgentTarget;
}

/** Issue a credential bound to this portal's MCP endpoint audience and one client. */
export function issueToken(args: IssueArgs): { token: string; expiresIn: number } {
  if (args.kind !== 'access' && args.kind !== 'refresh') throw new Error('Unsupported token kind');
  if (typeof args.clientId !== 'string' || !args.clientId) throw new Error('A token needs a client id');
  const scope = args.scope ?? 'mcp';
  if (!SCOPES.includes(scope)) throw new Error('Unsupported token scope');
  if (scope === 'build_agent' && (!validTarget(args.target) || args.kind !== 'access')) throw new Error('A build agent grant issues one access token for its target');
  const now = Math.floor(Date.now() / 1000);
  const exp = Math.min(now + ttlFor(args.kind), args.expiresAt ?? Infinity);
  const payload: TokenPayload = {
    api_key: args.apiKey,
    client_id: args.clientId,
    aud: args.audience,
    kind: args.kind,
    iat: now,
    exp,
    jti: args.jti ?? newTokenId(),
    ...(scope === 'build_agent' ? { scope, target: { org_id: args.target!.org_id, site_id: args.target!.site_id } } : {}),
    ...(scope === 'mobile' ? { scope } : {}),
  };
  const nonce = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', grantEncryptionKey(), nonce);
  cipher.setAAD(Buffer.from('typeroll-mcp-token-v1'));
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final()]);
  return { token: 'trm1_' + Buffer.concat([nonce, cipher.getAuthTag(), encrypted]).toString('base64url'), expiresIn: exp - now };
}

export interface VerifiedToken {
  apiKey: string;
  audience: string;
  kind: TokenKind;
  clientId: string;
  /** Random token identifier. */
  jti: string;
  /** Expiry in seconds since the epoch. */
  exp: number;
  /** Always set by verifyToken; absent only on hand-built values, which mean `mcp`. */
  scope?: OAuthScope;
  /** Present for `build_agent`. */
  target?: BuildAgentTarget;
}

/**
 * Verify a credential minted by this server. Returns null on any failure —
 * including audience mismatch and expiry. Callers MUST treat null as
 * "401 invalid token" without leaking which check failed.
 */
export function verifyToken(token: string, expectedAudience?: string): VerifiedToken | null {
  if (!token.startsWith('trm1_')) return null;
  try {
    const sealed = Buffer.from(token.slice(5), 'base64url');
    const decipher = crypto.createDecipheriv('aes-256-gcm', grantEncryptionKey(), sealed.subarray(0, 12));
    decipher.setAAD(Buffer.from('typeroll-mcp-token-v1'));
    decipher.setAuthTag(sealed.subarray(12, 28));
    const payload = JSON.parse(Buffer.concat([decipher.update(sealed.subarray(28)), decipher.final()]).toString('utf8')) as TokenPayload;
    if (!payload.client_id || !payload.api_key || !payload.jti || !Number.isFinite(payload.exp) || payload.exp <= Date.now() / 1000 ||
        (expectedAudience && payload.aud !== expectedAudience) || !['access', 'refresh'].includes(payload.kind)) return null;
    const scope = payload.scope ?? 'mcp';
    if (!SCOPES.includes(scope) || (scope === 'build_agent' && !validTarget(payload.target))) return null;
    return { apiKey: payload.api_key, audience: payload.aud, kind: payload.kind, clientId: payload.client_id, jti: payload.jti, exp: payload.exp, scope,
      ...(scope === 'build_agent' ? { target: payload.target } : {}) };
  } catch { return null; }
}

/**
 * PKCE S256 verification — sha256(code_verifier) base64url-encoded must
 * equal the stored code_challenge.
 */
export function verifyPkce(codeVerifier: string, codeChallenge: string): boolean {
  const computed = crypto
    .createHash('sha256')
    .update(codeVerifier, 'utf8')
    .digest('base64url');
  if (computed.length !== codeChallenge.length) return false;
  return crypto.timingSafeEqual(Buffer.from(computed), Buffer.from(codeChallenge));
}

// ─── Signed client_id ────────────────────────────────────────────────────
//
// Dynamic Client Registration is open per the MCP auth spec — anyone can
// POST /register. But we MUST bind the registered redirect_uris to the
// returned client_id so an attacker can't reuse another client's id with
// a hijacked redirect_uri (the classic OAuth phishing pattern).
//
// We stay stateless by encoding the registered redirect_uris directly into
// the client_id and signing it with the same MCP_OAUTH_SIGNING_KEY used
// for tokens. /authorize and /complete decode the id, verify the
// signature, and require the request's redirect_uri to be in the bound
// list. Self-hosters work unchanged: each portal signs its own ids with
// its own key.
//
// Format: `mcp-<base64url(payload)>.<base64url(hmac)>`
// Payload: `{ "ru": ["https://…"], "iat": 1700000000 }`
//
// The `mcp-` prefix is cosmetic — RFC 7591 places no constraints on
// client_id shape, but keeping a visible scheme makes leaked ids
// grep-able and signals "this came from a Typeroll-flavoured server".

interface ClientIdPayload {
  /** Registered redirect URIs. /authorize requires an exact-match against
   *  this list. */
  ru: string[];
  /** Issued-at — recorded so a future "rotate signing key" migration can
   *  cut off old ids by date. Not currently enforced. */
  iat: number;
}

/**
 * Mint a `client_id` that cryptographically binds the registered
 * redirect_uris. Callers MUST treat the returned string as opaque on the
 * wire — only this module decodes it.
 */
export function signClientId(redirectUris: string[]): string {
  const payload: ClientIdPayload = {
    ru: redirectUris,
    iat: Math.floor(Date.now() / 1000),
  };
  const body = b64urlJSON(payload);
  const sig = crypto
    .createHmac('sha256', getSigningKey())
    .update(body)
    .digest('base64url');
  return `mcp-${body}.${sig}`;
}

/**
 * Verify a `client_id` and return the bound redirect URIs. Returns null on
 * any failure (unknown prefix, missing/invalid signature, malformed
 * payload). Callers MUST 400 on null without leaking which check tripped.
 */
export function parseClientId(clientId: string): { redirectUris: string[] } | null {
  if (!clientId.startsWith('mcp-')) return null;
  const rest = clientId.slice('mcp-'.length);
  const dot = rest.indexOf('.');
  if (dot <= 0) return null;
  const body = rest.slice(0, dot);
  const sig = rest.slice(dot + 1);
  let expected: string;
  try {
    expected = crypto.createHmac('sha256', getSigningKey()).update(body).digest('base64url');
  } catch {
    return null;
  }
  if (sig.length !== expected.length) return null;
  if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
  let payload: ClientIdPayload;
  try {
    payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as ClientIdPayload;
  } catch {
    return null;
  }
  if (!Array.isArray(payload.ru)) return null;
  const ru = payload.ru.filter((u): u is string => typeof u === 'string' && u.length > 0);
  if (ru.length === 0) return null;
  return { redirectUris: ru };
}

interface AuthorizationGrant {
  sealed_key: string | null;
  audience: string;
  pkce: string;
  redirect_uri: string;
  client_id?: string;
  expires_at: number;
  /** Store TTL: removed a day after the code expired. */
  delete_at: number;
  consumed: boolean;
  /** Absent means `mcp`. */
  scope?: OAuthScope;
  target?: BuildAgentTarget;
}

const USED_RECORD_GRACE_MS = 24 * 60 * 60 * 1000;

function grantEncryptionKey(): Buffer {
  return Buffer.from(crypto.hkdfSync('sha256', getSigningKey(), '', 'typeroll-oauth-code-v1', 32));
}

export async function issueAuthorizationCode(args: {
  apiKey: string; audience: string; pkce: string; redirectUri: string; clientId?: string;
  scope?: OAuthScope; target?: BuildAgentTarget;
}): Promise<{ token: string; expiresIn: number }> {
  if (args.scope === 'build_agent' && (!validTarget(args.target) || !args.clientId)) throw new Error('A build agent grant needs a client and target');
  if (args.scope === 'mobile' && !args.clientId) throw new Error('A mobile grant needs its client');
  const token = crypto.randomBytes(32).toString('base64url');
  const id = crypto.createHash('sha256').update(token).digest('hex');
  const nonce = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', grantEncryptionKey(), nonce);
  cipher.setAAD(Buffer.from(id));
  const encrypted = Buffer.concat([cipher.update(args.apiKey, 'utf8'), cipher.final()]);
  const sealed = Buffer.concat([nonce, cipher.getAuthTag(), encrypted]).toString('base64url');
  const created = await getStore().createDocIfMissing(paths.mcpAuthorizationCode(id), {
    sealed_key: sealed,
    audience: args.audience,
    pkce: args.pkce,
    redirect_uri: args.redirectUri,
    ...(args.clientId ? { client_id: args.clientId } : {}),
    ...(args.scope === 'build_agent' ? { scope: 'build_agent' as const, target: { org_id: args.target!.org_id, site_id: args.target!.site_id } } : {}),
    ...(args.scope === 'mobile' ? { scope: 'mobile' as const } : {}),
    expires_at: Date.now() + CODE_TTL_SECONDS * 1000,
    delete_at: Date.now() + CODE_TTL_SECONDS * 1000 + USED_RECORD_GRACE_MS,
    consumed: false,
  } satisfies AuthorizationGrant);
  if (!created) throw new Error('Could not reserve authorization code');
  return { token, expiresIn: CODE_TTL_SECONDS };
}

/** Validate all bindings and claim the grant in the same transaction. Only `mcp` grants. */
export async function exchangeAuthorizationCode(args: {
  code: string; audience: string; codeVerifier: string; redirectUri: string; clientId?: string;
}): Promise<string | null> {
  const grant = await exchangeAuthorizationGrant({ ...args, audiences: [args.audience] });
  return grant?.scope === 'mcp' ? grant.apiKey : null;
}

export interface ExchangedGrant { apiKey: string; audience: string; scope: OAuthScope; target?: BuildAgentTarget }

/**
 * Validate all bindings and claim the grant in the same transaction. The
 * grant's audience must be one of `audiences` (and equal `resource` when the
 * client names one); the caller issues tokens for the returned scope and
 * audience only.
 */
export async function exchangeAuthorizationGrant(args: {
  code: string; audiences: string[]; resource?: string; codeVerifier: string; redirectUri: string; clientId?: string;
}): Promise<ExchangedGrant | null> {
  if (typeof args.code !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(args.code)) return null;
  if (typeof args.codeVerifier !== 'string' || typeof args.redirectUri !== 'string') return null;
  const id = crypto.createHash('sha256').update(args.code).digest('hex');
  const grant = await getStore().compareAndUpdateDoc<AuthorizationGrant>(
    paths.mcpAuthorizationCode(id),
    (current) => !current.consumed && current.expires_at > Date.now() &&
      args.audiences.includes(current.audience) && (!args.resource || args.resource === current.audience) && current.redirect_uri === args.redirectUri &&
      (!current.client_id || (current.client_id === args.clientId && /^[A-Za-z0-9._~-]{43,128}$/.test(args.codeVerifier))) && verifyPkce(args.codeVerifier, current.pkce),
    { consumed: true, sealed_key: null },
  );
  if (!grant?.sealed_key) return null;
  const scope = grant.scope ?? 'mcp';
  if (!SCOPES.includes(scope) || (scope === 'build_agent' && (!validTarget(grant.target) || !grant.client_id)) || (scope === 'mobile' && !grant.client_id)) return null;
  try {
    const sealed = Buffer.from(grant.sealed_key, 'base64url');
    const decipher = crypto.createDecipheriv('aes-256-gcm', grantEncryptionKey(), sealed.subarray(0, 12));
    decipher.setAAD(Buffer.from(id));
    decipher.setAuthTag(sealed.subarray(12, 28));
    const apiKey = Buffer.concat([decipher.update(sealed.subarray(28)), decipher.final()]).toString('utf8');
    return { apiKey, audience: grant.audience, scope, ...(scope === 'build_agent' ? { target: grant.target } : {}) };
  } catch {
    return null;
  }
}

/** A refresh credential is consumed once across every portal instance. */
export async function consumeRefreshToken(token: VerifiedToken): Promise<boolean> {
  return getStore().createDocIfMissing(`mcp_refresh_uses/${crypto.createHash('sha256').update(token.jti).digest('hex')}`, {
    expires_at: token.exp * 1000,
    // Kept past the token's expiry: once the token is expired it cannot be replayed anyway.
    delete_at: token.exp * 1000 + USED_RECORD_GRACE_MS,
  });
}

export function newTokenId(): string {
  return crypto.randomBytes(8).toString('hex');
}

// One small document per connection and client holds the id of the only
// refresh token that may be used next. Rotation moves it forward; any other
// token of that chain is a replay. It replaces per-token use records, which
// would never expire now that refresh tokens do not.
function refreshHeadPath(prefix: string, clientId: string): string {
  return `mcp_refresh_heads/${crypto.createHash('sha256').update(`${prefix}\n${clientId}`).digest('hex')}`;
}

/** A new authorization starts this client's chain; an older chain ends. */
export async function startRefreshChain(prefix: string, clientId: string, jti: string): Promise<void> {
  await getStore().setDoc(refreshHeadPath(prefix, clientId), { jti });
}

interface RefreshHead { jti: string; previous?: string; rotated_at?: number }

/**
 * Accept a refresh token once and return the id of its successor, which
 * becomes the chain head. The token just rotated is accepted again within
 * REFRESH_RETRY_WINDOW_MS and returns the same successor. Null means a replay.
 */
export async function advanceRefreshChain(token: VerifiedToken, prefix: string, nextJti: string, now = Date.now()): Promise<string | null> {
  const store = getStore(), path = refreshHeadPath(prefix, token.clientId);
  const rotated: RefreshHead = { jti: nextJti, previous: token.jti, rotated_at: now };
  if (await store.compareAndUpdateDoc<RefreshHead>(path, current => current.jti === token.jti, { ...rotated })) return nextJti;
  const head = await store.getDoc<RefreshHead>(path);
  if (head) {
    const retry = head.previous === token.jti && typeof head.rotated_at === 'number' && now - head.rotated_at >= 0 && now - head.rotated_at <= REFRESH_RETRY_WINDOW_MS;
    return retry ? head.jti : null;
  }
  // Tokens issued before chain heads existed are consumed once, then start a chain.
  return await consumeRefreshToken(token) && await store.createDocIfMissing(path, { ...rotated }) ? nextJti : null;
}
