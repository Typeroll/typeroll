// What the portal's own API routes say in the caller's language.
//
// The routes write English, and keep doing so for a caller that names no
// language: `code` and every other field is what a program reads, and never
// changes. A person's client prints some of the texts as they are, so for a
// caller with a language (the portal's cookie, or Accept-Language from the
// app) two of them are given from the portal's catalogs as the answer is
// written (json() in lib/access.ts and apiResponse() in lib/api-auth.ts):
//
// - a refusal's `error`: by its exact English text (`system.error.text.*`),
//   else by its `code` (`system.error.code.*`, for codes that mean one thing
//   whatever the text). A text the catalog has no words for stays English.
// - `visibility.message`, what visitors see (lib/visibility-language.ts).
//
// The conversations API does the same for its own texts (lib/chat/localize.ts).
// Routes that answer visitors or machines (forms, analytics, extensions,
// webhooks, MCP, build agents) are not touched: a visitor reads the Site's
// language, not the browser's.
import { translate, type InterfaceLanguage } from '@typeroll/shared';
import { PORTAL_CATALOGS } from '../i18n';
import { languageOfRequest } from './request-language';
import { currentAccessRequest } from './organization-access';
import { isVisibilityFacts, visibilityMessageIn } from './visibility-language';

const CODE_PREFIX = 'system.error.code.';
const ERROR_PREFIX = 'system.error.';

/** The routes whose answers a signed-in person, or their app, reads. */
const PERSON_ROUTES = ['/api/v1/', '/api/sites/', '/api/orgs/', '/api/account/', '/api/auth/', '/api/me/', '/api/site-invites/'];
const PERSON_ROUTE_FILES = ['/api/me'];

/** English text → the key that has its translations. */
let byText: Map<string, string> | null = null;
function keyOfText(text: string): string | undefined {
  byText ??= new Map(Object.entries(PORTAL_CATALOGS.en).filter(([key]) => key.startsWith(ERROR_PREFIX)).map(([key, message]) => [message, key]));
  return byText.get(text);
}

/** A refusal's text in `language`: by its English text, else by its code; the text given when the catalog has neither. */
export function localizedApiError(language: InterfaceLanguage | null | undefined, code: string | null | undefined, text: string): string {
  if (!language || language === 'en') return text;
  const key = keyOfText(text) ?? (code && `${CODE_PREFIX}${code}` in PORTAL_CATALOGS.en ? `${CODE_PREFIX}${code}` : undefined);
  return key ? translate(PORTAL_CATALOGS, language, key) : text;
}

/** How deep an answer is searched for `visibility`: `{ results: [{ page: { visibility } }] }` is the deepest the routes write. */
const MAX_DEPTH = 4;

/** `value` with every `visibility.message` in `language`; the same object when there is none. */
function withVisibility(value: unknown, language: InterfaceLanguage, depth: number): unknown {
  if (!value || typeof value !== 'object' || depth > MAX_DEPTH) return value;
  if (Array.isArray(value)) {
    let changed = false;
    const items = value.map(item => { const next = withVisibility(item, language, depth + 1); changed ||= next !== item; return next; });
    return changed ? items : value;
  }
  // Only what a route wrote as a plain object: a Response, a Date or a class instance is not an answer's field.
  if (Object.getPrototypeOf(value) !== Object.prototype) return value;
  let copy: Record<string, unknown> | null = null;
  for (const [key, field] of Object.entries(value)) {
    const next = key === 'visibility' && isVisibilityFacts(field) && typeof (field as { message?: unknown }).message === 'string'
      ? { ...field, message: visibilityMessageIn(field, language) }
      : withVisibility(field, language, depth + 1);
    if (next !== field) (copy ??= { ...(value as Record<string, unknown>) })[key] = next;
  }
  return copy ?? value;
}

/** An answer's body with the texts a person reads in `language`. English, and a body without such texts, is returned as it is. */
export function localizeApiBody<T>(body: T, language: InterfaceLanguage | null | undefined): T {
  if (!language || language === 'en' || !body || typeof body !== 'object') return body;
  let answer: unknown = withVisibility(body, language, 0);
  if (!Array.isArray(answer)) {
    const { error, code } = answer as { error?: unknown; code?: unknown };
    if (typeof error === 'string') {
      const text = localizedApiError(language, typeof code === 'string' ? code : null, error);
      if (text !== error) answer = { ...(answer as Record<string, unknown>), error: text };
    }
  }
  return answer as T;
}

/** The language to answer `request` in: none for English, for a caller that names no language and for routes that answer visitors or machines. */
export function apiLanguage(request: Request | null | undefined = currentAccessRequest()): InterfaceLanguage | null {
  if (!request) return null;
  let pathname: string;
  try { pathname = new URL(request.url).pathname; } catch { return null; }
  if (!PERSON_ROUTES.some(prefix => pathname.startsWith(prefix)) && !PERSON_ROUTE_FILES.includes(pathname)) return null;
  const language = languageOfRequest(request);
  return language && language !== 'en' ? language : null;
}

/** An answer's body in the language of the request being answered now. Outside a request, and in English, nothing changes. */
export function inRequestLanguage<T>(body: T): T {
  const language = apiLanguage();
  return language ? localizeApiBody(body, language) : body;
}
