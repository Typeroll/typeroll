// What the conversations API says in the caller's language.
//
// The API's own texts are English, and stay English for a caller that names
// no language: `code`, `error_code`, `type` and `state` are what a program
// reads. A person's client shows some of the texts as they are, so for a
// caller with a language (the portal's cookie, or Accept-Language from the
// app) they are given from the portal's catalogs: a refusal by its `code`, an
// answer that was not given by its `error_code`, an action's line by its tool
// and what visitors see by its `state`. A text the catalog has no words for
// is left as it is.

import { translate, type InterfaceLanguage } from '@typeroll/shared';
import { PORTAL_CATALOGS } from '../../i18n';
import { isVisibilityFacts, visibilityMessageIn } from '../visibility-language';
import { CHAT_MAX_ATTACHMENTS, CHAT_MAX_TEXT, type ChatActionSummary, type ChatActionVisibility, type ChatSnapshot, type ChatSnapshotMessage } from './types';

type Values = Readonly<Record<string, string | number>>;

/** The catalog's message for `key` in `language`, or null when no catalog has it. */
function message(language: InterfaceLanguage, key: string, values?: Values): string | null {
  return key in PORTAL_CATALOGS.en ? translate(PORTAL_CATALOGS, language, key, values) : null;
}

/** English is what the API writes itself: nothing is replaced for it. */
const translated = (language: InterfaceLanguage | null | undefined): language is InterfaceLanguage => !!language && language !== 'en';

const ERROR_VALUES: Values = { max_text: CHAT_MAX_TEXT, max_attachments: CHAT_MAX_ATTACHMENTS };

/** A refusal's text by its code, in the caller's language; the text given when there is none for it. */
export function localizedError(language: InterfaceLanguage | null | undefined, code: string | undefined, text: string): string {
  return translated(language) && code ? message(language, `chat.error.${code}`, ERROR_VALUES) ?? text : text;
}

/** A word of the chat's catalog in the caller's language; English for a caller that names none. */
export function chatWord(language: InterfaceLanguage | null | undefined, key: string, values?: Values): string {
  return translate(PORTAL_CATALOGS, language ?? 'en', key, values);
}

/** The body of an answer, with a refusal's `error` in the caller's language. */
export function localizeBody(body: unknown, language: InterfaceLanguage | null | undefined): unknown {
  if (!translated(language) || !body || typeof body !== 'object' || Array.isArray(body)) return body;
  const { error, code, snapshot } = body as { error?: unknown; code?: unknown; snapshot?: unknown };
  if (typeof error === 'string' && typeof code === 'string') return { ...body, error: localizedError(language, code, error) };
  if (snapshot && typeof snapshot === 'object' && Array.isArray((snapshot as ChatSnapshot).messages)) return { ...body, snapshot: localizeSnapshot(snapshot as ChatSnapshot, language) };
  return body;
}

const EDITED_ITEMS: ReadonlySet<string> = new Set(['page', 'partial', 'page_template', 'block_type', 'menu', 'site_fields', 'snippet']);

/**
 * What visitors see, in the caller's language. An action that kept the write's own answer (`facts`, everything
 * lib/visibility.ts reads) gets the full sentences, with their places and times. One that kept only the state gets
 * the short form: the state, and whether part is unsaved or follows with the next publication.
 */
function visibilityText(visibility: ChatActionVisibility, language: InterfaceLanguage): string {
  const facts = (visibility as ChatActionVisibility & { facts?: unknown }).facts;
  if (isVisibilityFacts(facts)) return visibilityMessageIn(facts, language);
  const state = message(language, `chat.visibility.${visibility.state}`) ?? message(language, 'chat.visibility.unknown')!;
  return [
    visibility.unsaved_changes ? message(language, 'chat.visibility.unsaved') : null,
    state,
    visibility.in_next_publication && visibility.state !== 'waiting' ? message(language, 'chat.visibility.more_later') : null,
  ].filter(Boolean).join(' ');
}

function localizeAction(action: ChatActionSummary, language: InterfaceLanguage): ChatActionSummary {
  const description = message(language, `chat.tool.${action.type}`);
  const label = action.link_label && action.item && EDITED_ITEMS.has(action.item.type) ? message(language, `chat.edit.${action.item.type}`) : null;
  return {
    ...action,
    ...(description ? { description } : {}),
    ...(label ? { link_label: label } : {}),
    ...(action.visibility ? { visibility: { ...action.visibility, message: visibilityText(action.visibility, language) } } : {}),
  };
}

function localizeMessage(entry: ChatSnapshotMessage, language: InterfaceLanguage): ChatSnapshotMessage {
  const error = entry.error && entry.error_code ? message(language, `chat.error.${entry.error_code}`) : null;
  if (!error && !entry.actions?.length) return entry;
  return { ...entry, ...(error ? { error } : {}), ...(entry.actions?.length ? { actions: entry.actions.map(action => localizeAction(action, language)) } : {}) };
}

/** A snapshot with the server's own texts in the caller's language. What the assistant and the person wrote is never touched. */
export function localizeSnapshot(snapshot: ChatSnapshot, language: InterfaceLanguage | null | undefined): ChatSnapshot {
  return translated(language) ? { ...snapshot, messages: snapshot.messages.map(entry => localizeMessage(entry, language)) } : snapshot;
}
