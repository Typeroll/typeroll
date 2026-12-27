// GET /api/v1/account/devices → { devices }: the person's devices signed in with the Typeroll app.
// Only a device of the Typeroll app (lib/mobile-account.ts).

import type { APIRoute } from 'astro';
import { accountJson, deviceViews, requireMobileDevice } from '../../../../../lib/mobile-account';

export const prerender = false;

export const GET: APIRoute = async ({ request }) => {
  const guard = await requireMobileDevice(request);
  if (!guard.ok) return guard.response;
  return accountJson({ devices: await deviceViews(guard.value) });
};
