// Sign-in for the official Typeroll mobile app.
//
// The app is one fixed, server-known OAuth client: MOBILE_CLIENT_ID with the
// exact callback MOBILE_REDIRECT_URI, PKCE S256 and the scope `mobile`. It is
// not a dynamically registered client (register.ts refuses its id and its
// callback scheme), so no other client can ask for this scope.
//
// A sign-in is a personal connection of kind `mobile_app` (a device): it has
// exactly the person's own access and lasts until it is revoked, in the portal
// (Account → AI connections → Devices) or by the app signing out (revoke.ts).
// The app holds only `trm1_` tokens (mcp-tokens.ts) with the audience
// mobileAudience(): /api/v1 accepts the access token as a bearer credential
// and checks the device's connection on every request, so revoking the device
// ends access at once. The MCP endpoint has another audience and refuses it,
// and /api/v1 refuses MCP tokens.
//
// The app names the device with two authorization parameters: a stable id it
// generates and stores (DEVICE_ID_PARAM) and a name the person recognizes
// (DEVICE_NAME_PARAM). Both are untrusted. The id is kept only as a hash under
// the person, so one person's id never names another person's device; a new
// sign-in from the same device replaces its earlier record.

import crypto from 'node:crypto';
import { verifyToken } from './mcp-tokens';
import { verifyApiToken, type VerifiedKey } from './api-keys';

export const MOBILE_CLIENT_ID = 'typeroll-mobile';
/**
 * The app's one callback address; everything else derives from it. A custom scheme can be claimed by another
 * app on the same phone, which is why the approval page warns and PKCE is required. An https app link
 * (Universal Link, Android App Link) as a second address would need: this to become a list that
 * mobileConsentError and mobileAppDiscovery read, the association files served by the portal
 * (/.well-known/apple-app-site-association and /.well-known/assetlinks.json, naming the app's signing
 * identities, per deployment), and that path kept away from every other client's registration.
 */
export const MOBILE_REDIRECT_URI = 'typerollmobile://oauth';
/** The callback scheme no other client may register. */
export const MOBILE_REDIRECT_SCHEME = new URL(MOBILE_REDIRECT_URI).protocol;
export const MOBILE_SCOPE = 'mobile';
export const MOBILE_CLIENT_NAME = 'Typeroll app';
export const DEVICE_ID_PARAM = 'device_id';
export const DEVICE_NAME_PARAM = 'device_name';
export const DEVICE_PLATFORM_PARAM = 'device_platform';
export const DEVICE_PLATFORMS = ['ios', 'android'] as const;
export type DevicePlatform = (typeof DEVICE_PLATFORMS)[number];
export const MAX_DEVICE_NAME = 64;
/**
 * Devices a person can be signed in on at once. API tokens and AI connections
 * are counted separately. A sign-in beyond it signs out the device that was
 * used longest ago, so signing in never fails for this reason.
 */
export const MAX_ACTIVE_DEVICES = 20;

function publicBase(request: Request): string {
  return (process.env.PORTAL_PUBLIC_URL || new URL(request.url).origin).replace(/\/+$/, '');
}

/** The audience of `mobile` tokens: this portal's REST API. */
export function mobileAudience(request: Request): string {
  return `${publicBase(request)}/api/v1`;
}

/** The portal page where a person deletes their own account (standard sign-in only). */
export const ACCOUNT_DELETION_PATH = '/account/delete';

/**
 * Where a person deletes their account, for the app to open in a browser, or
 * null when this deployment cannot say. With standard sign-in it is Core's own
 * page. With provider-only sign-in the account is the identity provider's, so
 * it is that provider's page when the operator configured one
 * (OIDC_SIGNIN_ACCOUNT_DELETION_URL, https).
 */
export function accountDeletionUrl(request: Request, mode: 'standard' | 'provider_only' | 'unavailable', env: Record<string, string | undefined> = process.env): string | null {
  if (mode === 'standard') return `${publicBase(request)}${ACCOUNT_DELETION_PATH}`;
  if (mode !== 'provider_only') return null;
  const configured = env.OIDC_SIGNIN_ACCOUNT_DELETION_URL?.trim();
  if (!configured) return null;
  try {
    const url = new URL(configured);
    return url.protocol === 'https:' && !url.username && !url.password ? url.toString() : null;
  } catch { return null; }
}

/**
 * What the app needs to sign in here, for GET /api/version. Nothing in it is
 * secret. Null when this deployment cannot issue tokens (no MCP_OAUTH_SIGNING_KEY).
 */
export function mobileAppDiscovery(request: Request, mode: 'standard' | 'provider_only' | 'unavailable', env: Record<string, string | undefined> = process.env) {
  if ((env.MCP_OAUTH_SIGNING_KEY?.length ?? 0) < 32 || mode === 'unavailable') return null;
  const base = publicBase(request);
  const deletion = accountDeletionUrl(request, mode, env);
  return {
    client_id: MOBILE_CLIENT_ID,
    redirect_uri: MOBILE_REDIRECT_URI,
    scope: MOBILE_SCOPE,
    resource: mobileAudience(request),
    authorization_endpoint: `${base}/api/mcp/oauth/authorize`,
    token_endpoint: `${base}/api/mcp/oauth/token`,
    revocation_endpoint: `${base}/api/mcp/oauth/revoke`,
    code_challenge_method: 'S256',
    device_id_parameter: DEVICE_ID_PARAM,
    device_name_parameter: DEVICE_NAME_PARAM,
    device_platform_parameter: DEVICE_PLATFORM_PARAM,
    device_platforms: [...DEVICE_PLATFORMS],
    ...(deletion ? { account_deletion_url: deletion } : {}),
  };
}

/** Whether a callback address uses the app's reserved scheme, in any spelling. */
export function usesMobileScheme(value: string): boolean {
  return value.trim().toLowerCase().startsWith(MOBILE_REDIRECT_SCHEME);
}

/** A device name as it is stored and shown: plain text on one line, or null. */
export function deviceName(value: unknown): string | null {
  const name = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
  return name && name.length <= MAX_DEVICE_NAME && !/[\x00-\x1f\x7f<>]/.test(name) ? name : null;
}

/** The id the app generated for its installation, or null when it cannot be one. */
export function deviceId(value: unknown): string | null {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{16,128}$/.test(value) ? value : null;
}

export function devicePlatform(value: unknown): DevicePlatform | null {
  return DEVICE_PLATFORMS.includes(value as DevicePlatform) ? value as DevicePlatform : null;
}

/** What is kept of a device id: a hash bound to the person it belongs to. */
export function deviceHash(userId: string, id: string): string {
  return crypto.createHash('sha256').update(`typeroll-mobile-device\n${userId}\n${id}`).digest('hex');
}

export interface MobileDeviceRequest { id: string; name: string; platform: DevicePlatform | null }

/** The device an authorization request names, or the reason it is refused. */
export function requestedDevice(params: URLSearchParams): MobileDeviceRequest | string {
  const id = deviceId(params.get(DEVICE_ID_PARAM));
  if (!id) return `Send ${DEVICE_ID_PARAM}: 16 to 128 letters, digits, "-" or "_" that the app generated for this device.`;
  const name = deviceName(params.get(DEVICE_NAME_PARAM));
  if (!name) return `Send ${DEVICE_NAME_PARAM}: the device's name, at most ${MAX_DEVICE_NAME} characters of plain text.`;
  const platform = params.get(DEVICE_PLATFORM_PARAM);
  if (platform !== null && !devicePlatform(platform)) return `${DEVICE_PLATFORM_PARAM} must be one of ${DEVICE_PLATFORMS.join(', ')}.`;
  return { id, name, platform: devicePlatform(platform) };
}

/**
 * The reason an authorization request of the app is refused, or null. Every
 * binding is exact: the callback, the scope, S256 PKCE and, when named, the
 * resource.
 */
export function mobileConsentError(params: URLSearchParams, request: Request): string | null {
  if (params.get('redirect_uri') !== MOBILE_REDIRECT_URI) return 'Invalid callback address. Start sign-in again from the Typeroll app.';
  if (params.get('scope') !== MOBILE_SCOPE) return 'Unsupported access scope.';
  if (params.get('code_challenge_method') !== 'S256' || !/^[A-Za-z0-9_-]{43}$/.test(params.get('code_challenge') || '')) return 'Sign-in requires S256 PKCE. Start sign-in again from the Typeroll app.';
  if (params.has('resource') && params.get('resource') !== mobileAudience(request)) return 'This request targets a different Typeroll server.';
  if ((params.get('state') || '').length > 2048) return 'Invalid sign-in state.';
  const device = requestedDevice(params);
  return typeof device === 'string' ? device : null;
}

/** A verified device credential: the connection behind it, and when the presented access token ends. */
export type VerifiedMobileKey = VerifiedKey & { personalUserId: string; mobileApp: true; tokenExpiresAtMs: number };

/**
 * An access token of the app as a personal credential, or null. Checked: the
 * token is this server's, unexpired, an access token with the `mobile` scope
 * and audience issued to the app's client; and the device's connection is live
 * (not revoked, account in good standing), which is read on every call.
 */
export async function verifyMobileAccessToken(token: string, request: Request): Promise<VerifiedMobileKey | null> {
  let audience: string;
  try { audience = mobileAudience(request); } catch { return null; }
  const verified = verifyToken(token, audience);
  if (!verified || verified.kind !== 'access' || verified.scope !== MOBILE_SCOPE || verified.clientId !== MOBILE_CLIENT_ID) return null;
  const live = await verifyApiToken(verified.apiKey);
  if (!live?.personalUserId || !live.mobileApp) return null;
  return { ...live, personalUserId: live.personalUserId, mobileApp: true, tokenExpiresAtMs: verified.exp * 1000 };
}

/** How often an open event stream checks the credential that opened it. */
export const STREAM_CREDENTIAL_CHECK_MS = 30_000;

/**
 * A server-sent event stream that ends when the credential that opened it
 * does. Nothing else checks a credential while a stream stays open, so the
 * stream is closed at the access token's expiry (an hour at most), and every
 * STREAM_CREDENTIAL_CHECK_MS `stillValid` asks again what a request asks: a
 * device that was signed out, a disabled account or a changed password ends
 * the stream within that time. A check that cannot be made ends it too; the
 * app connects again, which checks the device as any request does.
 */
export function endStreamAt(
  response: Response, expiresAtMs: number | undefined,
  { stillValid, everyMs = STREAM_CREDENTIAL_CHECK_MS, now = Date.now() }: { stillValid?: () => Promise<boolean>; everyMs?: number; now?: number } = {},
): Response {
  const expires = typeof expiresAtMs === 'number' && Number.isFinite(expiresAtMs);
  if (!response.body || (!expires && !stillValid)) return response;
  const reader = response.body.getReader();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let check: ReturnType<typeof setInterval> | undefined;
  let checking = false;
  const stop = () => { clearTimeout(timer); clearInterval(check); };
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const end = () => { stop(); void reader.cancel().catch(() => undefined); try { controller.close(); } catch { /* already closed */ } };
      if (expires) timer = setTimeout(end, Math.max(0, expiresAtMs! - now));
      if (stillValid) check = setInterval(() => {
        if (checking) return;
        checking = true;
        void stillValid().catch(() => false).then(valid => { checking = false; if (!valid) end(); });
      }, everyMs);
      void (async () => {
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            controller.enqueue(value);
          }
          stop();
          try { controller.close(); } catch { /* ended with the credential */ }
        } catch (error) {
          stop();
          try { controller.error(error); } catch { /* ended with the credential */ }
        }
      })();
    },
    cancel(reason) { stop(); return reader.cancel(reason); },
  });
  return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
}
