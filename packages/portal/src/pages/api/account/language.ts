// POST /api/account/language  { language } → { language }. The language the person reads the portal in.

import type { APIRoute } from 'astro';
import { INTERFACE_LANGUAGES, isInterfaceLanguage } from '@typeroll/shared';
import { json, requireSession } from '../../../lib/access';
import { rememberInterfaceLanguage, saveInterfaceLanguage } from '../../../lib/interface-language';

export const POST: APIRoute = async ({ request, cookies, url }) => {
  const guard = await requireSession(cookies);
  if (!guard.ok) return guard.response;
  const language = (await request.json().catch(() => null) as { language?: unknown } | null)?.language;
  if (!isInterfaceLanguage(language)) return json({ error: `Choose one of: ${INTERFACE_LANGUAGES.join(', ')}.`, code: 'language_invalid' }, 400);
  await saveInterfaceLanguage(guard.value.userId, language);
  rememberInterfaceLanguage(cookies, language, url.protocol === 'https:');
  return json({ language });
};
