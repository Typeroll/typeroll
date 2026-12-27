import type { APIRoute } from 'astro';
import { getSession } from '../../../lib/auth';
import { requireAuthOrigin, readAuthBody } from '../../../lib/auth-request';
import { revokePersonalConnection } from '../../../lib/api-keys';

export const POST: APIRoute = async ({ request, cookies }) => {
  const origin = requireAuthOrigin(request);
  if (origin) return origin;
  const session = await getSession(cookies);
  if (!session) return new Response('Sign in again.', { status: 401 });
  let form: URLSearchParams;
  try { form = new URLSearchParams(await readAuthBody(request)); }
  catch { return new Response('Invalid request.', { status: 400 }); }
  if (!await revokePersonalConnection(session.userId, form.get('connection_id') || '')) return new Response('Connection not found.', { status: 404 });
  // A device of the Typeroll app is signed out from the Account page.
  const location = form.get('from') === 'account' ? '/app/settings/account?device_signed_out=1' : '/app/settings/ai-connections?revoked=1';
  return new Response(null, { status: 303, headers: { Location: location, 'Cache-Control': 'no-store' } });
};
