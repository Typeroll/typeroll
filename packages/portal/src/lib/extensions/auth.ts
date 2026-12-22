import crypto from 'node:crypto';
import { assertSiteAppAccess, OrganizationAccessError } from '../organization-access';
import { contractClaim } from './contract-claim';
import {
  EXTENSION_HOST_PROTOCOL_VERSION,
  effectiveExtensionScopes,
  paths,
  type ExtensionApiRoute,
  type ExtensionInstallation,
  type Extension,
  type ExtensionLaunchGrant,
  type ExtensionScope,
  type InstallationCredential,
  type SharePermission,
} from '@typeroll/shared';
import { generateDocId, getStore } from '../datastore';
import { recordExtensionAudit } from './registry';
import { resolveExtensionVersion } from './resolution';
import { isLoopbackPortal, isLoopbackUrl } from '../local-e2e';

const LAUNCH_TTL_SECONDS = 60;
const USER_TOKEN_TTL_SECONDS = 5 * 60;
const PUBLIC_EXTENSION_TOKEN_TTL_SECONDS = 5 * 60;
const SERVICE_CREDENTIAL_BYTES = 32;

export class ExtensionAuthError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
    this.name = 'ExtensionAuthError';
  }
}

async function assertAppAccess(org: string, site: string): Promise<void> {
  try { await assertSiteAppAccess(org, site); }
  catch (error) {
    if (error instanceof OrganizationAccessError) throw new ExtensionAuthError(error.message, error.status);
    throw error;
  }
}

function hash(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function safeEqualHex(actual: string, expected: string): boolean {
  if (actual.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(actual), Buffer.from(expected));
}

function b64Json(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

let ephemeralKeyPair: { privateKey: crypto.KeyObject; publicKey: crypto.KeyObject } | null = null;

/**
 * The signing key as PEM strings. Workers' `node:crypto` refuses a KeyObject
 * as `options.key` when a `dsaEncoding` is given, which is what every ES256
 * JWT here needs, so sign and verify always pass the key as PEM.
 */
function signingKey(): { privateKey: string; publicKey: string; publicJwk: crypto.JsonWebKey; kid: string } {
  const configured = process.env.EXTENSION_SIGNING_PRIVATE_JWK;
  let privateKey: crypto.KeyObject;
  if (configured) {
    let jwk: crypto.JsonWebKey;
    try { jwk = JSON.parse(configured) as crypto.JsonWebKey; } catch { throw new ExtensionAuthError('EXTENSION_SIGNING_PRIVATE_JWK is invalid', 500); }
    privateKey = crypto.createPrivateKey({ key: jwk, format: 'jwk' });
  } else {
    // A loopback portal (local Worker) signs with a per-isolate key like development does.
    if (process.env.NODE_ENV === 'production' && !isLoopbackPortal()) {
      throw new ExtensionAuthError('EXTENSION_SIGNING_PRIVATE_JWK is required in production', 500);
    }
    ephemeralKeyPair ??= crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
    privateKey = ephemeralKeyPair.privateKey;
  }
  const publicKey = crypto.createPublicKey(privateKey);
  const publicJwk = publicKey.export({ format: 'jwk' });
  const kid = hash(JSON.stringify({ crv: publicJwk.crv, kty: publicJwk.kty, x: publicJwk.x, y: publicJwk.y })).slice(0, 16);
  return {
    privateKey: privateKey.export({ format: 'pem', type: 'pkcs8' }) as string,
    publicKey: publicKey.export({ format: 'pem', type: 'spki' }) as string,
    // Only the public members, named explicitly: never a private `d`.
    publicJwk: { kty: publicJwk.kty, crv: publicJwk.crv, x: publicJwk.x, y: publicJwk.y },
    kid,
  };
}

export function extensionIssuer(): string {
  const raw = process.env.PORTAL_PUBLIC_URL;
  if (!raw) throw new ExtensionAuthError('PORTAL_PUBLIC_URL is required for Extension auth', 500);
  try {
    const url = new URL(raw);
    if ((process.env.NODE_ENV === 'production' && url.protocol !== 'https:' && !isLoopbackUrl(url)) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
      throw new Error();
    }
    return url.origin;
  } catch {
    throw new ExtensionAuthError('PORTAL_PUBLIC_URL must be a canonical origin', 500);
  }
}

export function extensionJwks(): { keys: crypto.JsonWebKey[] } {
  const { publicJwk: jwk, kid } = signingKey();
  let previous: crypto.JsonWebKey[] = [];
  if (process.env.EXTENSION_SIGNING_PREVIOUS_PUBLIC_JWKS) {
    try {
      const parsed = JSON.parse(process.env.EXTENSION_SIGNING_PREVIOUS_PUBLIC_JWKS) as { keys?: crypto.JsonWebKey[] };
      // Republish only the public members of each previous key. A private
      // JWK pasted here by mistake must not publish its `d`.
      previous = Array.isArray(parsed.keys)
        ? parsed.keys
          .filter((key) => key && key.kty === 'EC' && key.crv === 'P-256' && typeof key.kid === 'string'
            && typeof key.x === 'string' && typeof key.y === 'string')
          .map((key) => ({ kty: 'EC', crv: 'P-256', x: key.x, y: key.y, kid: key.kid, alg: 'ES256', use: 'sig' }))
        : [];
    } catch {
      throw new ExtensionAuthError('EXTENSION_SIGNING_PREVIOUS_PUBLIC_JWKS is invalid', 500);
    }
  }
  return { keys: [{ ...jwk, kid, use: 'sig', alg: 'ES256' }, ...previous.filter((key) => key.kid !== kid)] };
}

export function extensionIssuerDiscovery(): Record<string, unknown> {
  const issuer = extensionIssuer();
  return {
    issuer,
    jwks_uri: `${issuer}/.well-known/jwks.json`,
    token_endpoint: `${issuer}/api/extensions/token`,
    public_extension_token_endpoint: `${issuer}/api/extensions/public-token/{orgId}/{siteId}/{installationId}`,
    provider_api_transport: 'direct',
    protocol_version: EXTENSION_HOST_PROTOCOL_VERSION,
    signing_algorithms_supported: ['ES256'],
  };
}

/**
 * Every token issued for an installation names the developer organization of
 * its Extension. `aud` is the Extension id, which is not unique across
 * developer organizations for registrations made before id reservations, so
 * providers must also check this claim. Refuse to sign without it rather than
 * issue a token a provider cannot bind to its own organization.
 */
function requireDeveloperOrgId(value: string | undefined): string {
  if (typeof value !== 'string' || !value) throw new ExtensionAuthError('Extension installation has no developer organization', 500);
  return value;
}

export interface DelegatedExtensionClaims {
  /** `delegated_user` for an admin launch, `portal_admin` for a native admin page. */
  token_use: 'delegated_user' | 'portal_admin';
  page_id?: string;
  version?: string;
  /** App contract of the installation; absent without one. */
  contract?: number;
  iss: string;
  aud: string;
  sub: string;
  org_id: string;
  site_id: string;
  installation_id: string;
  /**
   * Developer organization that registered the Extension. Providers compare it
   * with their own developer organization id in addition to `aud`.
   */
  developer_org_id: string;
  permission: SharePermission;
  scopes: ExtensionScope[];
  /**
   * Request binding of a `portal_admin` proof: the uppercase HTTP method, the
   * path plus query exactly as the app receives it, and the hex SHA-256 of
   * the exact request body bytes (of the empty string without a body). A
   * proof is minted for one request only.
   */
  method?: string;
  path?: string;
  body_sha256?: string;
  jti: string;
  iat: number;
  exp: number;
}

/** Binding claims for a `portal_admin` proof that covers exactly one app request. */
export interface AdminProofBinding {
  method: string;
  path: string;
  body_sha256: string;
}

/** Path plus query of an app request URL, as the app receives it. */
export function adminRequestTarget(url: URL): string {
  return `${url.pathname}${url.search}`;
}

export function adminProofBinding(method: string, url: URL, body: string | Uint8Array | undefined): AdminProofBinding {
  return {
    method: method.toUpperCase(),
    path: adminRequestTarget(url),
    body_sha256: crypto.createHash('sha256').update(body ?? '').digest('hex'),
  };
}

export interface PublicExtensionClaims {
  iss: string;
  aud: string;
  sub: string;
  token_use: 'public_extension';
  /** App contract of the installation; absent without one. */
  contract?: number;
  org_id: string;
  site_id: string;
  installation_id: string;
  /** Developer organization that registered the Extension; see DelegatedExtensionClaims. */
  developer_org_id: string;
  origin: string;
  /** Present only on isolated previews. Providers must enforce preview_routes. */
  preview?: true;
  preview_routes?: ExtensionApiRoute[];
  jti: string;
  iat: number;
  exp: number;
}

/**
 * Browser-safe proof that a public Extension is currently installed.
 * This is identity, not a proxy and not authority over provider-owned data.
 */
export function signPublicExtensionToken(args: {
  installation: ExtensionInstallation;
  origin: string;
  previewRoutes?: ExtensionApiRoute[];
  now?: Date;
}): { token: string; claims: PublicExtensionClaims } {
  const { privateKey, kid } = signingKey();
  const issuedAt = Math.floor((args.now ?? new Date()).getTime() / 1000);
  const claims: PublicExtensionClaims = {
    iss: extensionIssuer(),
    aud: args.installation.extension_id,
    sub: args.installation.id,
    token_use: 'public_extension',
    ...contractClaim(args.installation),
    org_id: args.installation.owner_org_id,
    site_id: args.installation.site_id,
    installation_id: args.installation.id,
    developer_org_id: requireDeveloperOrgId(args.installation.developer_org_id),
    origin: args.origin,
    ...(args.previewRoutes ? { preview: true as const, preview_routes: args.previewRoutes } : {}),
    jti: crypto.randomUUID(),
    iat: issuedAt,
    exp: issuedAt + PUBLIC_EXTENSION_TOKEN_TTL_SECONDS,
  };
  const header = b64Json({ alg: 'ES256', typ: 'JWT', kid });
  const payload = b64Json(claims);
  const signature = crypto.sign('sha256', Buffer.from(`${header}.${payload}`), {
    key: privateKey,
    dsaEncoding: 'ieee-p1363',
  }).toString('base64url');
  return { token: `${header}.${payload}.${signature}`, claims };
}

export function verifyPublicExtensionToken(
  token: string,
  expectedAudience: string,
  now = new Date(),
): PublicExtensionClaims {
  const [encodedHeader, encodedPayload, encodedSignature, extra] = token.split('.');
  if (!encodedHeader || !encodedPayload || !encodedSignature || extra) throw new ExtensionAuthError('Invalid token', 401);
  let header: { alg?: string; kid?: string };
  let claims: PublicExtensionClaims;
  try {
    header = JSON.parse(Buffer.from(encodedHeader, 'base64url').toString('utf8'));
    claims = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8'));
  } catch {
    throw new ExtensionAuthError('Invalid token', 401);
  }
  const { publicKey, kid } = signingKey();
  const valid = header.alg === 'ES256' && header.kid === kid && crypto.verify(
    'sha256',
    Buffer.from(`${encodedHeader}.${encodedPayload}`),
    { key: publicKey, dsaEncoding: 'ieee-p1363' },
    Buffer.from(encodedSignature, 'base64url'),
  );
  const epoch = Math.floor(now.getTime() / 1000);
  if (!valid || claims.iss !== extensionIssuer() || claims.aud !== expectedAudience ||
    claims.token_use !== 'public_extension' || claims.exp <= epoch || claims.iat > epoch + 30) {
    throw new ExtensionAuthError('Invalid or expired token', 401);
  }
  return claims;
}

export function signDelegatedExtensionToken(
  claims: Omit<DelegatedExtensionClaims, 'iss' | 'iat' | 'exp' | 'jti'>,
  now = new Date(),
): { token: string; claims: DelegatedExtensionClaims } {
  requireDeveloperOrgId(claims.developer_org_id);
  const { privateKey, kid } = signingKey();
  const issuedAt = Math.floor(now.getTime() / 1000);
  const complete: DelegatedExtensionClaims = {
    ...claims,
    iss: extensionIssuer(),
    jti: crypto.randomUUID(),
    iat: issuedAt,
    exp: issuedAt + USER_TOKEN_TTL_SECONDS,
  };
  const header = b64Json({ alg: 'ES256', typ: 'JWT', kid });
  const payload = b64Json(complete);
  const signature = crypto.sign('sha256', Buffer.from(`${header}.${payload}`), {
    key: privateKey,
    dsaEncoding: 'ieee-p1363',
  }).toString('base64url');
  return { token: `${header}.${payload}.${signature}`, claims: complete };
}

const DELEGATED_TOKEN_USES = new Set<unknown>(['delegated_user', 'portal_admin']);

export function verifyDelegatedExtensionToken(
  token: string,
  expectedAudience: string,
  now = new Date(),
): DelegatedExtensionClaims {
  const [encodedHeader, encodedPayload, encodedSignature, extra] = token.split('.');
  if (!encodedHeader || !encodedPayload || !encodedSignature || extra) throw new ExtensionAuthError('Invalid token', 401);
  let header: { alg?: string; kid?: string };
  let claims: DelegatedExtensionClaims;
  try {
    header = JSON.parse(Buffer.from(encodedHeader, 'base64url').toString('utf8'));
    claims = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8'));
  } catch {
    throw new ExtensionAuthError('Invalid token', 401);
  }
  const { publicKey, kid } = signingKey();
  if (header.alg !== 'ES256' || header.kid !== kid) throw new ExtensionAuthError('Invalid token', 401);
  const valid = crypto.verify('sha256', Buffer.from(`${encodedHeader}.${encodedPayload}`), {
    key: publicKey,
    dsaEncoding: 'ieee-p1363',
  }, Buffer.from(encodedSignature, 'base64url'));
  const epoch = Math.floor(now.getTime() / 1000);
  if (!valid || claims.iss !== extensionIssuer() || claims.aud !== expectedAudience || !DELEGATED_TOKEN_USES.has(claims.token_use) ||
    claims.exp <= epoch || claims.iat > epoch + 30) {
    throw new ExtensionAuthError('Invalid or expired token', 401);
  }
  return claims;
}

export { contractClaim };

export function signInstallationAssertion(args: {
  installation: ExtensionInstallation;
  scopes: ExtensionScope[];
  correlationId: string;
  /**
   * Narrows what the proof may be used for. A derivation token must not be
   * replayable as a documentation read, or the reverse.
   */
  purpose?: 'documentation' | 'build_derivation' | 'form_action' | 'form_options' | 'component_variants' | 'default_markup' | 'email_queue' | 'app_invocation' | 'live_files' | 'content_sync';
  bodySha256?: string;
  version?: string;
  now?: Date;
}): string {
  const { privateKey, kid } = signingKey();
  const issuedAt = Math.floor((args.now ?? new Date()).getTime() / 1000);
  const header = b64Json({ alg: 'ES256', typ: 'JWT', kid });
  const payload = b64Json({
    iss: extensionIssuer(),
    aud: args.installation.extension_id,
    sub: args.installation.id,
    token_use: args.purpose ?? 'installation',
    ...(args.bodySha256 ? { body_sha256: args.bodySha256 } : {}),
    ...(args.version ? { version: args.version } : {}),
    ...contractClaim(args.installation),
    org_id: args.installation.owner_org_id,
    site_id: args.installation.site_id,
    installation_id: args.installation.id,
    developer_org_id: requireDeveloperOrgId(args.installation.developer_org_id),
    scopes: args.scopes,
    correlation_id: args.correlationId,
    jti: crypto.randomUUID(),
    iat: issuedAt,
    exp: issuedAt + 60,
  });
  const signature = crypto.sign('sha256', Buffer.from(`${header}.${payload}`), {
    key: privateKey,
    dsaEncoding: 'ieee-p1363',
  }).toString('base64url');
  return `${header}.${payload}.${signature}`;
}

export function signIssuerPairingAssertion(args: {
  installation: ExtensionInstallation;
  nonce: string;
  now?: Date;
}): string {
  const { privateKey, kid } = signingKey();
  const issuedAt = Math.floor((args.now ?? new Date()).getTime() / 1000);
  const header = b64Json({ alg: 'ES256', typ: 'JWT', kid });
  const payload = b64Json({
    iss: extensionIssuer(),
    aud: args.installation.extension_id,
    sub: args.installation.id,
    token_use: 'issuer_pairing',
    org_id: args.installation.owner_org_id,
    site_id: args.installation.site_id,
    installation_id: args.installation.id,
    developer_org_id: requireDeveloperOrgId(args.installation.developer_org_id),
    nonce: args.nonce,
    jti: crypto.randomUUID(),
    iat: issuedAt,
    exp: issuedAt + 5 * 60,
  });
  const signature = crypto.sign('sha256', Buffer.from(`${header}.${payload}`), {
    key: privateKey,
    dsaEncoding: 'ieee-p1363',
  }).toString('base64url');
  return `${header}.${payload}.${signature}`;
}

/**
 * Proof sent with a credential the host provisions to a provider: who it is
 * for, which release, which scopes, and the SHA-256 of the credential itself,
 * so a captured assertion cannot carry a different credential.
 */
export function signCredentialProvisioningAssertion(args: {
  installation: ExtensionInstallation;
  version: string;
  credentialSha256: string;
  now?: Date;
}): string {
  const { privateKey, kid } = signingKey();
  const issuedAt = Math.floor((args.now ?? new Date()).getTime() / 1000);
  const header = b64Json({ alg: 'ES256', typ: 'JWT', kid });
  const payload = b64Json({
    iss: extensionIssuer(),
    aud: args.installation.extension_id,
    sub: args.installation.id,
    token_use: 'credential_provisioning',
    version: args.version,
    ...contractClaim(args.installation),
    org_id: args.installation.owner_org_id,
    site_id: args.installation.site_id,
    installation_id: args.installation.id,
    developer_org_id: requireDeveloperOrgId(args.installation.developer_org_id),
    scopes: args.installation.granted_scopes,
    credential_sha256: args.credentialSha256,
    jti: crypto.randomUUID(),
    iat: issuedAt,
    exp: issuedAt + 60,
  });
  const signature = crypto.sign('sha256', Buffer.from(`${header}.${payload}`), {
    key: privateKey,
    dsaEncoding: 'ieee-p1363',
  }).toString('base64url');
  return `${header}.${payload}.${signature}`;
}

function encodeLaunchCode(parts: string[]): string {
  return Buffer.from(parts.join('~')).toString('base64url');
}

function decodeLaunchCode(code: string): { orgId: string; siteId: string; installationId: string; grantId: string; secret: string } | null {
  try {
    const parts = Buffer.from(code, 'base64url').toString('utf8').split('~');
    if (parts.length !== 5 || parts.some((part) => !part || part.includes('/'))) return null;
    const [orgId, siteId, installationId, grantId, secret] = parts;
    return { orgId: orgId!, siteId: siteId!, installationId: installationId!, grantId: grantId!, secret: secret! };
  } catch {
    return null;
  }
}

export async function issueExtensionLaunchGrant(args: {
  ownerOrgId: string;
  siteId: string;
  installationId: string;
  userId: string;
  permission: SharePermission;
  minimumPermission: SharePermission;
  now?: Date;
}): Promise<{ code: string; expires_at: string }> {
  await assertAppAccess(args.ownerOrgId, args.siteId);
  const ranks: Record<SharePermission, number> = { read: 0, write: 1, admin: 2 };
  if (ranks[args.permission] < ranks[args.minimumPermission]) throw new ExtensionAuthError('Insufficient permission', 403);
  const store = getStore();
  const installation = await store.getDoc<ExtensionInstallation>(paths.extensionInstallation(args.ownerOrgId, args.siteId, args.installationId));
  if (!installation || installation.status !== 'enabled') throw new ExtensionAuthError('Extension installation is unavailable', 404);
  const version = (await resolveExtensionVersion(installation)).version;
  if (!version) throw new ExtensionAuthError('No compatible Extension release is available', 409);
  const now = args.now ?? new Date();
  const expiresAt = new Date(now.getTime() + LAUNCH_TTL_SECONDS * 1000).toISOString();
  const grantId = `grant_${generateDocId()}`;
  const secret = crypto.randomBytes(32).toString('base64url');
  const grant: Omit<ExtensionLaunchGrant, 'id'> = {
    code_hash: hash(secret),
    extension_id: installation.extension_id,
    installation_id: installation.id,
    owner_org_id: args.ownerOrgId,
    site_id: args.siteId,
    user_id: args.userId,
    permission: args.permission,
    scopes: effectiveExtensionScopes(installation.granted_scopes, args.permission),
    audience: installation.extension_id,
    issued_at: now.toISOString(),
    expires_at: expiresAt,
  };
  await store.setDoc(paths.extensionLaunchGrant(args.ownerOrgId, args.siteId, installation.id, grantId), grant);
  return { code: encodeLaunchCode([args.ownerOrgId, args.siteId, installation.id, grantId, secret]), expires_at: expiresAt };
}

export async function exchangeExtensionLaunchCode(args: {
  code: string;
  clientId: string;
  clientSecret: string;
  now?: Date;
}): Promise<{ access_token: string; token_type: 'Bearer'; expires_in: number }> {
  const parsed = decodeLaunchCode(args.code);
  const reject = () => { throw new ExtensionAuthError('Invalid or expired launch code', 401); };
  if (!parsed) reject();
  await assertAppAccess(parsed!.orgId, parsed!.siteId);
  const store = getStore();
  const installation = await store.getDoc<ExtensionInstallation>(paths.extensionInstallation(parsed!.orgId, parsed!.siteId, parsed!.installationId));
  if (!installation || installation.status !== 'enabled') reject();
  const extension = await store.getDoc<Extension>(paths.extension(installation!.developer_org_id, installation!.extension_id));
  const suppliedHash = hash(args.clientSecret);
  if (!extension || extension.status !== 'active' || extension.client_id !== args.clientId || !extension.client_secret_hash || !safeEqualHex(suppliedHash, extension.client_secret_hash)) reject();
  const now = args.now ?? new Date();
  const grantPath = paths.extensionLaunchGrant(parsed!.orgId, parsed!.siteId, parsed!.installationId, parsed!.grantId);
  const grant = await store.compareAndUpdateDoc<ExtensionLaunchGrant>(grantPath, (current) =>
    !current.used_at &&
    current.installation_id === parsed!.installationId &&
    current.extension_id === installation!.extension_id &&
    Date.parse(current.expires_at) > now.getTime() &&
    safeEqualHex(hash(parsed!.secret), current.code_hash),
  { used_at: now.toISOString() });
  if (!grant) reject();
  const signed = signDelegatedExtensionToken({
    token_use: 'delegated_user',
    aud: grant!.audience,
    sub: grant!.user_id,
    org_id: grant!.owner_org_id,
    site_id: grant!.site_id,
    installation_id: grant!.installation_id,
    developer_org_id: installation!.developer_org_id,
    ...contractClaim(installation!),
    permission: grant!.permission,
    scopes: grant!.scopes,
  }, now);
  await recordExtensionAudit({
    ownerOrgId: grant!.owner_org_id,
    siteId: grant!.site_id,
    extensionId: grant!.extension_id,
    installationId: grant!.installation_id,
    action: 'extension.launch.exchanged',
    actorId: grant!.user_id,
  });
  return { access_token: signed.token, token_type: 'Bearer', expires_in: USER_TOKEN_TTL_SECONDS };
}

/**
 * Store a new service credential for an installation without touching the
 * others. Returns the plaintext, which exists only in this call's memory.
 */
export async function issueInstallationCredential(args: {
  installation: ExtensionInstallation;
  now?: Date;
}): Promise<{ credential: string; prefix: string; id: string }> {
  const { installation } = args;
  const prefix = crypto.randomBytes(6).toString('base64url');
  const secret = crypto.randomBytes(SERVICE_CREDENTIAL_BYTES).toString('base64url');
  const plaintext = `tri_${prefix}_${secret}`;
  const credential: InstallationCredential = {
    id: `cred_${generateDocId()}`,
    installation_id: installation.id,
    prefix,
    secret_hash: hash(plaintext),
    scopes: installation.granted_scopes,
    created_at: (args.now ?? new Date()).toISOString(),
  };
  const { id: _id, ...body } = credential;
  await getStore().setDoc(paths.extensionCredential(installation.owner_org_id, installation.site_id, installation.id, credential.id), body);
  return { credential: plaintext, prefix, id: credential.id };
}

/** Give every other live credential of the installation a grace period. */
export async function retireOtherInstallationCredentials(args: {
  installation: ExtensionInstallation;
  keepId: string;
  graceSeconds?: number;
  now?: Date;
}): Promise<void> {
  const { installation } = args;
  const store = getStore();
  const now = args.now ?? new Date();
  const graceUntil = new Date(now.getTime() + Math.max(0, args.graceSeconds ?? 300) * 1000).toISOString();
  const existing = await store.listDocs<InstallationCredential>(paths.extensionCredentials(installation.owner_org_id, installation.site_id, installation.id));
  for (const item of existing.filter((credential) => credential.id !== args.keepId && !credential.revoked_at && !credential.grace_until)) {
    await store.updateDoc(paths.extensionCredential(installation.owner_org_id, installation.site_id, installation.id, item.id), { grace_until: graceUntil });
  }
}

/** Revoke one credential at once, e.g. one the provider never accepted. */
export async function revokeInstallationCredential(installation: ExtensionInstallation, credentialId: string, now = new Date()): Promise<void> {
  await getStore().updateDoc(paths.extensionCredential(installation.owner_org_id, installation.site_id, installation.id, credentialId), { revoked_at: now.toISOString() });
}

export async function rotateInstallationCredential(args: {
  ownerOrgId: string;
  siteId: string;
  installationId: string;
  actorId: string;
  graceSeconds?: number;
  now?: Date;
}): Promise<{ credential: string; prefix: string }> {
  const store = getStore();
  const installation = await store.getDoc<ExtensionInstallation>(paths.extensionInstallation(args.ownerOrgId, args.siteId, args.installationId));
  if (!installation || installation.status === 'revoked') throw new ExtensionAuthError('Installation not found', 404);
  const issued = await issueInstallationCredential({ installation: { ...installation, id: args.installationId }, now: args.now });
  await retireOtherInstallationCredentials({ installation: { ...installation, id: args.installationId }, keepId: issued.id, graceSeconds: args.graceSeconds, now: args.now });
  await recordExtensionAudit({
    ownerOrgId: args.ownerOrgId,
    siteId: args.siteId,
    extensionId: installation.extension_id,
    installationId: installation.id,
    action: 'extension.credential_rotated',
    actorId: args.actorId,
    metadata: { grace_seconds: args.graceSeconds ?? 300 },
  });
  await (await import('./events')).notifyExtensionLifecycle({ installation, eventType: 'extension.credential_rotated' });
  return { credential: issued.credential, prefix: issued.prefix };
}

export async function authenticateInstallationCredential(args: {
  ownerOrgId: string;
  siteId: string;
  installationId: string;
  credential: string;
  now?: Date;
}): Promise<{ installation: ExtensionInstallation; scopes: ExtensionScope[] }> {
  await assertAppAccess(args.ownerOrgId, args.siteId);
  const match = /^tri_([A-Za-z0-9_-]{8})_([A-Za-z0-9_-]+)$/.exec(args.credential);
  if (!match) throw new ExtensionAuthError('Invalid installation credential', 401);
  const store = getStore();
  const installation = await store.getDoc<ExtensionInstallation>(paths.extensionInstallation(args.ownerOrgId, args.siteId, args.installationId));
  if (!installation || installation.status !== 'enabled') throw new ExtensionAuthError('Invalid installation credential', 401);
  const credentials = await store.listDocs<InstallationCredential>(paths.extensionCredentials(args.ownerOrgId, args.siteId, args.installationId), {
    filters: [{ field: 'prefix', op: '==', value: match[1] }],
    limit: 1,
  });
  const credential = credentials[0];
  const now = args.now ?? new Date();
  if (!credential || credential.revoked_at || (credential.expires_at && Date.parse(credential.expires_at) <= now.getTime()) ||
    (credential.grace_until && Date.parse(credential.grace_until) <= now.getTime()) ||
    !safeEqualHex(hash(args.credential), credential.secret_hash)) {
    throw new ExtensionAuthError('Invalid installation credential', 401);
  }
  await store.updateDoc(paths.extensionCredential(args.ownerOrgId, args.siteId, args.installationId, credential.id), { last_used_at: now.toISOString() });
  // The credential's scopes were copied from the grant when it was issued.
  // The current grant is authoritative: a scope the administrator removed
  // since then is not usable, and one added since then needs a new credential.
  const granted = new Set(installation.granted_scopes ?? []);
  return { installation, scopes: (credential.scopes ?? []).filter((scope) => granted.has(scope)) };
}
