// The language a request asks for, from its headers alone: the portal's
// cookie (it mirrors the person's stored choice, lib/interface-language.ts),
// else the first offered language of Accept-Language, which is what the app
// sends. A request that names neither asks for none, and is answered in
// English as the API always was. A route that has Astro's cookies uses
// requestLanguage() in lib/chat/callers.ts, which reads the same two.
import { interfaceLanguage, interfaceLanguageFromHeader, type InterfaceLanguage } from '@typeroll/shared';
import { LANGUAGE_COOKIE } from './interface-language';
import { currentAccessRequest } from './organization-access';

function cookieValue(header: string | null, name: string): string | undefined {
  for (const part of (header ?? '').split(';')) {
    const at = part.indexOf('=');
    if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
  }
  return undefined;
}

/** The language `request` asks for, or null when it names none that is offered. */
export function languageOfRequest(request: Request | null | undefined): InterfaceLanguage | null {
  if (!request) return null;
  return interfaceLanguage(cookieValue(request.headers.get('cookie'), LANGUAGE_COOKIE)) ?? interfaceLanguageFromHeader(request.headers.get('accept-language'));
}

/** The language of the request being answered now (the middleware's request scope), or null outside one. */
export function currentRequestLanguage(): InterfaceLanguage | null {
  return languageOfRequest(currentAccessRequest());
}
