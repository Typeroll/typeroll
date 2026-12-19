// POST /api/account/name  { name } → { name }. The person's own name, as their organizations and sites show it.

import type { APIRoute } from 'astro';
import { json, requireSession } from '../../../lib/access';
import { changeDisplayName, displayName, MAX_DISPLAY_NAME, nameManagedHere } from '../../../lib/account-security';

export const POST: APIRoute = async ({ request, cookies }) => {
  const guard = await requireSession(cookies);
  if (!guard.ok) return guard.response;
  if (!nameManagedHere()) return json({ error: 'Your name is managed where you sign in.', code: 'name_managed_externally' }, 409);
  if (guard.value.authSource !== 'account') return json({ error: 'This development identity has no account.' }, 409);
  const name = displayName((await request.json().catch(() => null) as { name?: unknown } | null)?.name);
  if (!name) return json({ error: `Enter a name of at most ${MAX_DISPLAY_NAME} characters.`, code: 'name_invalid' }, 400);
  await changeDisplayName(guard.value, name);
  return json({ name });
};
