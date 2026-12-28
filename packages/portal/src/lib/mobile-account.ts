// What a person does with their own account from the Typeroll app, besides
// working in their Sites: the routes under /api/v1/account.
//
// The app has the rights the person has in the portal. Most of them are the
// REST API's, which a device's access token reaches like a personal token
// (lib/api-auth.ts). These are the few a personal token does not have, because
// in the portal they belong to the signed-in person, not to an Organization:
// their name, their devices and browser sessions, creating an Organization and
// accepting an invitation. Only a device of the Typeroll app is accepted here:
// an API key, a personal token or an AI connection is refused, and none of
// these routes creates a credential.
//
// A person without any Organization can use them: that is who creates the
// first one or accepts an invitation.

import { listMobileDevices, type PersonalConnection } from './api-keys';
import { getPortalAuth } from './identity/portal-auth';
import { verifyMobileAccessToken } from './mobile-app';
import { rateLimit } from './rate-limit';
import { previewBody, recordAudit } from './api-audit';
import { authClientAddress } from './auth-request';

export const APP_DEVICE_REQUIRED = 'app_device_required';

// As the REST API's own limits (lib/api-auth.ts), counted per device together with them.
const READ_LIMIT = 600;
const WRITE_LIMIT = 60;
const WINDOW_MS = 60_000;

export interface MobilePerson {
  userId: string;
  email: string;
  displayName: string | null;
  /** The connection id of the device that sent the request. */
  deviceId: string;
}

export type MobileGuard = { ok: true; value: MobilePerson } | { ok: false; response: Response };

export function accountJson(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
}

const refuse = (status: number, error: string, code?: string): MobileGuard => ({ ok: false, response: accountJson({ error, ...(code ? { code } : {}) }, status) });

/** The person behind a request of the Typeroll app, or the refusal. */
export async function requireMobileDevice(request: Request): Promise<MobileGuard> {
  const header = request.headers.get('authorization') ?? '';
  const token = header.toLowerCase().startsWith('bearer ') ? header.slice(7).trim() : '';
  if (!token) return refuse(401, 'Missing bearer token.');
  if (!token.startsWith('trm1_')) return refuse(403, 'Only the Typeroll app can use this address. In the portal, open Account.', APP_DEVICE_REQUIRED);
  const verified = await verifyMobileAccessToken(token, request);
  if (!verified) return refuse(401, 'Invalid or revoked token');
  const isWrite = request.method !== 'GET' && request.method !== 'HEAD';
  const limit = await rateLimit(`${isWrite ? 'w' : 'r'}:${verified.prefix}`, isWrite ? WRITE_LIMIT : READ_LIMIT, WINDOW_MS);
  if (!limit.allowed) return refuse(429, 'Rate limit exceeded');
  const auth = getPortalAuth();
  const user = auth ? await (await auth.$context).internalAdapter.findUserById(verified.personalUserId) : null;
  if (!user?.email) return refuse(401, 'Invalid or revoked token');
  return { ok: true, value: { userId: verified.personalUserId, email: user.email, displayName: user.name?.trim() || null, deviceId: verified.prefix } };
}

/** A device as the app and the portal show it. Never its key. */
export function deviceView(device: PersonalConnection, currentId: string) {
  return {
    id: device.id, name: device.name, platform: device.platform ?? null,
    signed_in_at: device.created_at, last_used_at: device.last_used_at ?? null, current: device.id === currentId,
  };
}

export async function deviceViews(person: MobilePerson) {
  return (await listMobileDevices(person.userId)).map(device => deviceView(device, person.deviceId));
}

export type AccountChange = 'rename' | 'sign_out_device' | 'end_session' | 'create_organization' | 'accept_organization_invitation' | 'accept_site_invitation';

/**
 * Record what a device of the Typeroll app changed on its person's account, successful or refused. The
 * device's connection id names the credential, as a key's prefix does for the REST API (lib/api-audit.ts).
 * A change that concerns an Organization or a Site is written to that one's audit log, where its
 * administrators read it; every change is also one structured line in the server log, because a person's
 * own name, devices and sessions belong to no Organization. Neither holds a token, a session id or an
 * address: the body preview masks them as for every audited request. Never fails the request.
 */
export async function auditAccountChange(request: Request, person: MobilePerson, change: {
  action: AccountChange; status: number; orgId?: string | null; siteId?: string | null; targetDeviceId?: string; body?: unknown;
}): Promise<void> {
  try {
    console.log(JSON.stringify({
      event: 'app_account_change', action: change.action, status: change.status, user_id: person.userId, device: person.deviceId,
      ...(change.orgId ? { organization_id: change.orgId } : {}), ...(change.siteId ? { site_id: change.siteId } : {}),
      ...(change.targetDeviceId ? { target_device: change.targetDeviceId } : {}),
    }));
    if (!change.orgId) return;
    await recordAudit({
      orgId: change.orgId, siteId: change.siteId ?? '', keyPrefix: person.deviceId, actorUserId: person.userId,
      method: request.method, path: new URL(request.url).pathname, status: change.status,
      ip: authClientAddress(request, '') || undefined, userAgent: request.headers.get('user-agent') ?? undefined,
      bodyPreview: previewBody(change.body),
    });
  } catch { /* the change itself is done */ }
}
