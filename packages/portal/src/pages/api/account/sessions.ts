// POST /api/account/sessions  { session_id } | { others: true } → { ended }
//
// Ends the person's other browser sessions: one, or all but this one. AI
// connections and API tokens are separate (Account → AI connections).

import type { APIRoute } from 'astro';
import { json, requireSession } from '../../../lib/access';
import { endAccountSessions } from '../../../lib/account-security';

export const POST: APIRoute = async ({ request, cookies }) => {
  const guard = await requireSession(cookies);
  if (!guard.ok) return guard.response;
  const body = await request.json().catch(() => null) as { session_id?: unknown; others?: unknown } | null;
  const which = body?.others === true ? 'others' as const : typeof body?.session_id === 'string' && body.session_id ? { id: body.session_id } : null;
  if (!which) return json({ error: 'Send { session_id } or { others: true }' }, 400);
  return json({ ended: await endAccountSessions(cookies, guard.value, which) });
};
