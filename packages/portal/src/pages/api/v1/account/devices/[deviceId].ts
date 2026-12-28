// DELETE /api/v1/account/devices/{id} → { signed_out: true }
//
// Sign out one of the person's own devices; the device that asks may name
// itself. Only a device of the Typeroll app (lib/mobile-account.ts). Another
// person's device, an AI connection or an API token is not found here.

import type { APIRoute } from 'astro';
import { isApiKeyPrefix, listMobileDevices, revokePersonalConnection } from '../../../../../lib/api-keys';
import { accountJson, auditAccountChange, requireMobileDevice } from '../../../../../lib/mobile-account';

export const prerender = false;

export const DELETE: APIRoute = async ({ request, params }) => {
  const guard = await requireMobileDevice(request);
  if (!guard.ok) return guard.response;
  const id = params.deviceId;
  const device = isApiKeyPrefix(id) ? (await listMobileDevices(guard.value.userId)).find(entry => entry.id === id) : undefined;
  if (!device || !await revokePersonalConnection(guard.value.userId, device.id)) return accountJson({ error: 'Device not found', code: 'not_found' }, 404);
  await auditAccountChange(request, guard.value, { action: 'sign_out_device', status: 200, targetDeviceId: device.id });
  return accountJson({ signed_out: true, id: device.id });
};
