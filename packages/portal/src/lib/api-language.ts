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
// - the other texts an answer hands a person (MESSAGE_FIELDS, MESSAGE_LISTS):
//   a warning from a save, what a validator found, what publishing still
//   needs. They are the same catalog's, and looked up the same way.
// - `visibility.message`, what visitors see (lib/visibility-language.ts).
//
// A text with a name, a number or an address in it has no exact English text.
// It is said from a pattern (`system.message.pattern.*`): the catalog's
// English with `{placeholders}` where the route interpolates. A text is the
// pattern's only when every fixed part of it is there, in order and to both
// ends; what stood in the placeholders is put back as it was. Nothing is ever
// guessed: a text that is neither a catalog text nor a pattern's stays English.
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
/** Where the catalog keeps the English texts the routes and their libraries write. */
const TEXT_PREFIXES = ['system.error.', 'system.message.text.'];
const PATTERN_PREFIX = 'system.message.pattern.';

/** The routes whose answers a signed-in person, or their app, reads. */
const PERSON_ROUTES = ['/api/v1/', '/api/sites/', '/api/orgs/', '/api/account/', '/api/auth/', '/api/me/', '/api/site-invites/'];
const PERSON_ROUTE_FILES = ['/api/me'];

/** An answer's fields that hold one text for a person, and those that hold a list of them. */
const MESSAGE_FIELDS = new Set(['error', 'message', 'warning', 'reason']);
const MESSAGE_LISTS = new Set(['errors', 'warnings', 'problems', 'blockers', 'issues', 'notes', 'reasons', 'messages']);

/** Longer than any message of the catalog: such a text is content, and is not looked at. */
const MAX_MESSAGE_LENGTH = 1500;

/** English text → the key that has its translations. */
let byText: Map<string, string> | null = null;
function keyOfText(text: string): string | undefined {
  byText ??= new Map(Object.entries(PORTAL_CATALOGS.en).filter(([key]) => TEXT_PREFIXES.some(prefix => key.startsWith(prefix))).map(([key, message]) => [message, key]));
  return byText.get(text);
}

/** A catalog text with placeholders: its fixed parts in order, and the names between them. */
interface Pattern { key: string; fixed: string[]; names: string[]; weight: number }

const firstWord = (text: string) => { const at = text.indexOf(' '); return at < 0 ? text : text.slice(0, at); };

/** Patterns by the word they begin with; '' holds those that begin with a placeholder or inside a word. The most specific first. */
let patterns: Map<string, Pattern[]> | null = null;
function patternsBy(): Map<string, Pattern[]> {
  if (patterns) return patterns;
  const found = new Map<string, Pattern[]>();
  for (const [key, message] of Object.entries(PORTAL_CATALOGS.en)) {
    if (!key.startsWith(PATTERN_PREFIX)) continue;
    const parts = message.split(/\{([A-Za-z0-9_]+)\}/);
    if (parts.length < 3) continue;
    const fixed = parts.filter((_, index) => index % 2 === 0);
    const names = parts.filter((_, index) => index % 2 === 1);
    // Two placeholders with nothing between them cannot be told apart.
    if (fixed.slice(1, -1).some(part => !part)) continue;
    const head = fixed[0]!;
    const bucket = head.includes(' ') ? firstWord(head) : '';
    const list = found.get(bucket) ?? [];
    list.push({ key, fixed, names, weight: fixed.reduce((sum, part) => sum + part.length, 0) });
    found.set(bucket, list);
  }
  for (const list of found.values()) list.sort((a, b) => b.weight - a.weight);
  return patterns = found;
}

/** What stood in the placeholders of `pattern` when `text` is one of its texts, else null. No expression is run: each fixed part is found in order. */
function valuesOf(pattern: Pattern, text: string): string[] | null {
  const { fixed } = pattern;
  const head = fixed[0]!, tail = fixed[fixed.length - 1]!;
  if (text.length <= head.length + tail.length || !text.startsWith(head) || !text.endsWith(tail)) return null;
  const end = text.length - tail.length;
  const values: string[] = [];
  let at = head.length;
  for (let index = 1; index < fixed.length - 1; index++) {
    // A placeholder holds at least one character.
    const next = text.indexOf(fixed[index]!, at + 1);
    if (next < 0 || next + fixed[index]!.length > end) return null;
    values.push(text.slice(at, next));
    at = next + fixed[index]!.length;
  }
  if (at >= end) return null;
  values.push(text.slice(at, end));
  return values;
}

function fromPattern(language: InterfaceLanguage, text: string, depth: number): string | undefined {
  const all = patternsBy();
  for (const list of [all.get(firstWord(text)), all.get('')]) {
    for (const pattern of list ?? []) {
      const values = valuesOf(pattern, text);
      if (!values) continue;
      // What a placeholder held may itself be a message ("{message} Read the page again …"); a name is left as it is.
      const said = values.map(value => (depth < 2 && value.includes(' ') ? whole(language, value, depth + 1) ?? value : value));
      return translate(PORTAL_CATALOGS, language, pattern.key, Object.fromEntries(pattern.names.map((name, index) => [name, said[index]!])));
    }
  }
  return undefined;
}

/** One message as the catalog has it: its exact text, else a pattern. */
function single(language: InterfaceLanguage, text: string, depth: number): string | undefined {
  const key = keyOfText(text);
  return key ? translate(PORTAL_CATALOGS, language, key) : fromPattern(language, text, depth);
}

const SENTENCE_BREAK = /(?<=[.!?])\s+(?=[A-Z0-9"“(])/;

/**
 * A text in `language`, or undefined when the catalog cannot say it: one message; else several sentences that are
 * each a message (all of them, or the text stays English); else a list joined with "; ", item by item.
 */
function whole(language: InterfaceLanguage, text: string, depth = 0): string | undefined {
  if (!text || text.length > MAX_MESSAGE_LENGTH) return undefined;
  const one = single(language, text, depth);
  if (one !== undefined) return one;
  const sentences = text.split(SENTENCE_BREAK);
  if (sentences.length > 1) {
    const said = sentences.map(sentence => single(language, sentence, depth));
    if (said.every(sentence => sentence !== undefined)) return said.join(' ');
  }
  if (text.includes('; ')) {
    const items = text.split('; ');
    const said = items.map(item => single(language, item, depth));
    if (said.some(item => item !== undefined)) return said.map((item, index) => item ?? items[index]!).join('; ');
  }
  return undefined;
}

/** A message a library or validator wrote, in `language`; the text given when the catalog has no words for it. */
export function localizedMessage(language: InterfaceLanguage | null | undefined, text: string): string {
  if (!language || language === 'en') return text;
  return whole(language, text) ?? text;
}

/** A refusal's text in `language`: by its English text, else by its code; the text given when the catalog has neither. */
export function localizedApiError(language: InterfaceLanguage | null | undefined, code: string | null | undefined, text: string): string {
  if (!language || language === 'en') return text;
  const said = whole(language, text);
  if (said !== undefined) return said;
  return code && `${CODE_PREFIX}${code}` in PORTAL_CATALOGS.en ? translate(PORTAL_CATALOGS, language, `${CODE_PREFIX}${code}`) : text;
}

/** How deep an answer is searched: `{ results: [{ page: { visibility } }] }` is the deepest the routes write. */
const MAX_DEPTH = 4;

/** `value` with every text a person reads in `language`; the same object when there is none. */
function localized(value: unknown, language: InterfaceLanguage, depth: number): unknown {
  if (!value || typeof value !== 'object' || depth > MAX_DEPTH) return value;
  if (Array.isArray(value)) {
    let changed = false;
    const items = value.map(item => { const next = localized(item, language, depth + 1); changed ||= next !== item; return next; });
    return changed ? items : value;
  }
  // Only what a route wrote as a plain object: a Response, a Date or a class instance is not an answer's field.
  if (Object.getPrototypeOf(value) !== Object.prototype) return value;
  let copy: Record<string, unknown> | null = null;
  for (const [key, field] of Object.entries(value)) {
    let next: unknown;
    if (typeof field === 'string') {
      if (!MESSAGE_FIELDS.has(key)) continue;
      const code = key === 'error' ? (value as { code?: unknown }).code : null;
      next = localizedApiError(language, typeof code === 'string' ? code : null, field);
    } else if (key === 'visibility' && isVisibilityFacts(field) && typeof (field as { message?: unknown }).message === 'string') {
      next = { ...field, message: visibilityMessageIn(field, language) };
    } else if (Array.isArray(field) && MESSAGE_LISTS.has(key)) {
      let changed = false;
      const items = field.map(item => { const said = typeof item === 'string' ? localizedMessage(language, item) : localized(item, language, depth + 2); changed ||= said !== item; return said; });
      next = changed ? items : field;
    } else {
      next = localized(field, language, depth + 1);
    }
    if (next !== field) (copy ??= { ...(value as Record<string, unknown>) })[key] = next;
  }
  return copy ?? value;
}

/** An answer's body with the texts a person reads in `language`. English, and a body without such texts, is returned as it is. */
export function localizeApiBody<T>(body: T, language: InterfaceLanguage | null | undefined): T {
  if (!language || language === 'en' || !body || typeof body !== 'object') return body;
  return localized(body, language, 0) as T;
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
