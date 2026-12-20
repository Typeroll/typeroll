import { logSkipped } from '../runtime/error-log';
// Signed site transfer hook events.
//
// A deployment's hook service (the portal's SITE_TRANSFER_HOOK binding) is
// reached only through a service binding, so it knows the portal called it.
// What it calls next (Typeroll Cloud's apps) does not: they see an event, not
// who built it. With a signing key configured, Core signs what the receiver
// acts on, so the receiver can verify the transfer, both sides and the
// installations itself, with a public key that gives it no power to sign.
//
// Format: a JWS in compact serialization (RFC 7515) signed with Ed25519
// (WebCrypto; `alg` "Ed25519", RFC 9864), header
// `{ alg: "Ed25519", typ: "typeroll-site-transfer-hook+jws", kid }`, payload
// SiteTransferHookClaims. It travels as `signed_event` beside the plain event.
// A receiver verifies the signature with the public key named by `kid`, checks
// `typ`, `aud`, `iss` and the time window, and then acts on the claims, never
// on the plain fields beside them.
//
// Replay: an event is valid for SITE_TRANSFER_HOOK_EVENT_TTL_SECONDS after it
// is signed. Core signs again on every call (each retry, and each operator
// repair through the operator API), so the window only has to cover one call.
// Inside it a repeated event can only repeat the same idempotent move of the
// same transfer; `jti` is unique per signature for receivers that keep a log.
//
// Keys: `SITE_TRANSFER_HOOK_SIGNING_KEY` is the private Ed25519 key as a JWK
// with a `kid` ({ kty: "OKP", crv: "Ed25519", d, x, kid }). Without it events
// are not signed, which is how a deployment without a key keeps working. A key
// that is set but unusable fails the hook step (retried, then needs an
// operator); Core never falls back to an unsigned event then. Rotation: the
// receiver accepts every public key it lists; add the new public key there
// first, then replace the private key here, then drop the old public key.

/** The JWS `typ` of a signed site transfer hook event. */
export const SITE_TRANSFER_HOOK_EVENT_TYPE = 'typeroll-site-transfer-hook+jws';
/** The `aud` of every signed site transfer hook event. */
export const SITE_TRANSFER_HOOK_EVENT_AUDIENCE = 'site_transfer_hook';
/** How long a signed event is valid, from `iat` to `exp`. */
export const SITE_TRANSFER_HOOK_EVENT_TTL_SECONDS = 300;
/** Clock difference a verifier tolerates for an `iat` in the future. */
export const SITE_TRANSFER_HOOK_EVENT_CLOCK_SKEW_SECONDS = 60;
/** The environment variable holding the private signing key (JWK). */
export const SITE_TRANSFER_HOOK_SIGNING_KEY = 'SITE_TRANSFER_HOOK_SIGNING_KEY';

/** What signed an event: the transfer's own `hooks` step, or an operator's repair run through the operator API. */
export type SiteTransferHookEventStep = 'hooks' | 'repair';
export type SiteTransferHookDecisionChoice = 'source' | 'target';
type Installation = { id: string; extension_id: string; developer_org_id: string };

/** The signed payload. A receiver acts on these, not on the plain event beside them. */
export interface SiteTransferHookClaims {
  iss: string;
  aud: typeof SITE_TRANSFER_HOOK_EVENT_AUDIENCE;
  iat: number;
  exp: number;
  jti: string;
  transfer_id: string;
  step: SiteTransferHookEventStep;
  from: { org_id: string; site_id: string };
  to: { org_id: string; site_id: string };
  installations: Installation[];
  /** Only on a repair run: the platform administrator's choice per installation. */
  decisions?: Record<string, SiteTransferHookDecisionChoice>;
}

export class SiteTransferHookSignatureError extends Error {
  constructor(readonly code: 'signing_key_invalid' | 'signature_invalid', message: string) {
    super(`site_transfer_hook/${code}: ${message}`);
    this.name = 'SiteTransferHookSignatureError';
  }
}

const encoder = new TextEncoder();
const encodeJson = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64url');
const KID = /^[A-Za-z0-9_.:-]{1,64}$/;

/** A public Ed25519 key as a receiver lists it. */
export interface SiteTransferHookPublicKey { kty: 'OKP'; crv: 'Ed25519'; x: string; kid: string }
type SigningKey = { key: CryptoKey; kid: string; publicKey: SiteTransferHookPublicKey };

let cached: { raw: string; key: Promise<SigningKey> } | null = null;

async function importSigningKey(raw: string): Promise<SigningKey> {
  const invalid = (message: string) => new SiteTransferHookSignatureError('signing_key_invalid', `${SITE_TRANSFER_HOOK_SIGNING_KEY} ${message}`);
  let jwk: JsonWebKey & { kid?: unknown };
  try { jwk = JSON.parse(raw) as JsonWebKey & { kid?: unknown }; } catch { throw invalid('is not JSON'); }
  if (!jwk || jwk.kty !== 'OKP' || jwk.crv !== 'Ed25519' || typeof jwk.d !== 'string' || typeof jwk.x !== 'string') {
    throw invalid('must be a private Ed25519 JWK (kty OKP, crv Ed25519, d, x, kid)');
  }
  if (typeof jwk.kid !== 'string' || !KID.test(jwk.kid)) throw invalid('needs a kid (1-64 characters of A-Z a-z 0-9 _ . : -)');
  let key: CryptoKey;
  let verifier: CryptoKey;
  try {
    key = await crypto.subtle.importKey('jwk', { kty: 'OKP', crv: 'Ed25519', d: jwk.d, x: jwk.x }, { name: 'Ed25519' }, false, ['sign']);
    verifier = await crypto.subtle.importKey('jwk', { kty: 'OKP', crv: 'Ed25519', x: jwk.x }, { name: 'Ed25519' }, false, ['verify']);
  } catch {
    throw invalid('could not be imported as an Ed25519 private key');
  }
  // `x` is what receivers list and what the portal reports as its public key
  // (siteTransferHookSigningPublicKey), so it must belong to `d`.
  const probe = encoder.encode('typeroll site transfer hook signing key');
  if (!await crypto.subtle.verify({ name: 'Ed25519' }, verifier, await crypto.subtle.sign({ name: 'Ed25519' }, key, probe), probe)) {
    throw invalid('has an x that is not the public half of its d');
  }
  return { key, kid: jwk.kid, publicKey: { kty: 'OKP', crv: 'Ed25519', x: jwk.x, kid: jwk.kid } };
}

function signingKey(raw: string): Promise<SigningKey> {
  if (cached?.raw !== raw) {
    const key = importSigningKey(raw);
    cached = { raw, key };
    // A failed import is not kept: the next call reads the key again.
    key.catch(() => { if (cached?.key === key) cached = null; });
  }
  return cached.key;
}

/**
 * The public half of the configured signing key (what receivers list), or
 * null when no key is set. Throws SiteTransferHookSignatureError when a key is
 * set but unusable. The portal reports it on /api/version so a deployment can
 * check, before a new version serves traffic, that its receivers know the key.
 */
export async function siteTransferHookSigningPublicKey(
  env: Record<string, string | undefined> = process.env,
): Promise<SiteTransferHookPublicKey | null> {
  const raw = env[SITE_TRANSFER_HOOK_SIGNING_KEY]?.trim();
  if (!raw) return null;
  return { ...(await signingKey(raw)).publicKey };
}

export interface SiteTransferHookSigningInput {
  transfer_id: string;
  from: { org_id: string; site_id: string };
  to: { org_id: string; site_id: string };
  installations: Installation[];
  decisions?: Record<string, SiteTransferHookDecisionChoice>;
}

/**
 * The event signed for `issuer`, or null when no signing key is set. Throws
 * SiteTransferHookSignatureError when a key is set but unusable.
 */
export async function signSiteTransferHookEvent(
  event: SiteTransferHookSigningInput,
  options: { issuer: string; step: SiteTransferHookEventStep; now?: Date; env?: Record<string, string | undefined> },
): Promise<string | null> {
  const raw = (options.env ?? process.env)[SITE_TRANSFER_HOOK_SIGNING_KEY]?.trim();
  if (!raw) return null;
  const { key, kid } = await signingKey(raw);
  const iat = Math.floor((options.now ?? new Date()).getTime() / 1000);
  const claims: SiteTransferHookClaims = {
    iss: options.issuer,
    aud: SITE_TRANSFER_HOOK_EVENT_AUDIENCE,
    iat,
    exp: iat + SITE_TRANSFER_HOOK_EVENT_TTL_SECONDS,
    jti: crypto.randomUUID(),
    transfer_id: event.transfer_id,
    step: options.step,
    from: { org_id: event.from.org_id, site_id: event.from.site_id },
    to: { org_id: event.to.org_id, site_id: event.to.site_id },
    installations: event.installations.map(item => ({ id: item.id, extension_id: item.extension_id, developer_org_id: item.developer_org_id })),
    ...(event.decisions && Object.keys(event.decisions).length ? { decisions: { ...event.decisions } } : {}),
  };
  const signingInput = `${encodeJson({ alg: 'Ed25519', typ: SITE_TRANSFER_HOOK_EVENT_TYPE, kid })}.${encodeJson(claims)}`;
  const signature = await crypto.subtle.sign({ name: 'Ed25519' }, key, encoder.encode(signingInput));
  return `${signingInput}.${Buffer.from(signature).toString('base64url')}`;
}

/**
 * Verify a signed event against public Ed25519 JWKs (each with its `kid`) and
 * return its claims. For tests and for deployments whose hook service is
 * written in TypeScript; Typeroll Cloud keeps its own copy of this check.
 */
export async function verifySiteTransferHookEvent(
  token: unknown,
  options: { keys: ReadonlyArray<JsonWebKey & { kid?: string }>; issuer: string; now?: Date },
): Promise<SiteTransferHookClaims> {
  const fail = (message: string): never => { throw new SiteTransferHookSignatureError('signature_invalid', message); };
  const parts = typeof token === 'string' ? token.split('.') : [];
  if (parts.length !== 3 || parts.some(part => !/^[A-Za-z0-9_-]+$/.test(part))) fail('not a compact JWS');
  let header: { alg?: unknown; typ?: unknown; kid?: unknown } = {};
  let claims: Partial<SiteTransferHookClaims> | null = null;
  try {
    header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
    claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  } catch { fail('unreadable header or payload'); }
  if (!header || header.alg !== 'Ed25519' || header.typ !== SITE_TRANSFER_HOOK_EVENT_TYPE || typeof header.kid !== 'string') fail('unexpected header');
  const jwk = options.keys.find(item => item.kid === header.kid && item.kty === 'OKP' && item.crv === 'Ed25519' && typeof item.x === 'string');
  if (!jwk) fail(`unknown key ${String(header.kid)}`);
  let valid = false;
  try {
    const key = await crypto.subtle.importKey('jwk', { kty: 'OKP', crv: 'Ed25519', x: jwk!.x }, { name: 'Ed25519' }, false, ['verify']);
    valid = await crypto.subtle.verify({ name: 'Ed25519' }, key, Buffer.from(parts[2], 'base64url'), encoder.encode(`${parts[0]}.${parts[1]}`));
  } catch (error) {
    logSkipped('hook-signature/verifySiteTransferHookEvent/importKey', error);
    // A malformed listed key verifies nothing.
    valid = false;
  }
  if (!valid) fail('bad signature');
  const now = Math.floor((options.now ?? new Date()).getTime() / 1000);
  if (!claims || typeof claims !== 'object' || claims.aud !== SITE_TRANSFER_HOOK_EVENT_AUDIENCE || claims.iss !== options.issuer) fail('wrong audience or issuer');
  const { iat, exp } = claims!;
  if (!Number.isInteger(iat) || !Number.isInteger(exp) || exp! - iat! > SITE_TRANSFER_HOOK_EVENT_TTL_SECONDS
    || iat! > now + SITE_TRANSFER_HOOK_EVENT_CLOCK_SKEW_SECONDS || exp! <= now) fail('expired or not yet valid');
  if (claims!.step !== 'hooks' && claims!.step !== 'repair') fail('unknown step');
  // Only an operator's repair run carries decisions.
  if (claims!.decisions !== undefined && claims!.step !== 'repair') fail('decisions outside a repair run');
  return claims as SiteTransferHookClaims;
}
