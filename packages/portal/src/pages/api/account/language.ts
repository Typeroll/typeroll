// POST /api/account/language  { language } → { language }. The language the person reads the portal in.
//
// With an access provider whose account owns the language (lib/account-language.ts) the choice is saved there
// first and the answer adds `account`: `saved`, or `pending` when the provider did not take it (the browser keeps
// the choice all the same). `{ language, adopt: true }` is the page following the language the provider's account
// names: stored here and in the cookie, nothing sent to the provider.

import type { APIRoute } from 'astro';
import { INTERFACE_LANGUAGES, isInterfaceLanguage } from '@typeroll/shared';
import { json, requireSession } from '../../../lib/access';
import { adoptAccountLanguage, chooseInterfaceLanguage } from '../../../lib/account-language';

export const POST: APIRoute = async ({ request, cookies, url }) => {
  const guard = await requireSession(cookies);
  if (!guard.ok) return guard.response;
  const body = await request.json().catch(() => null) as { language?: unknown; adopt?: unknown } | null;
  const language = body?.language;
  if (!isInterfaceLanguage(language)) return json({ error: `Choose one of: ${INTERFACE_LANGUAGES.join(', ')}.`, code: 'language_invalid' }, 400);
  const browser = { cookies, secure: url.protocol === 'https:' };
  const result = body?.adopt === true
    ? await adoptAccountLanguage(guard.value.userId, language, browser)
    : await chooseInterfaceLanguage(guard.value.userId, language, browser);
  return json(result.account === 'none' ? { language } : result);
};
