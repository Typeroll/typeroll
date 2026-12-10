// Form spam defences that need no third party: the raw-value rules the
// submit endpoint applies before anything is stored, the honeypot names
// forms render from render version 35, and the spam score that decides
// whether a submission is kept as spam (hidden from the inbox, no actions)
// instead of delivered.
//
// Pure functions, shared by the submit endpoint, the renderer and tests.
// Every signal is recorded by name on a flagged submission, so an
// administrator can see why it was held and release it.

import type { FormField } from './types.js';

/** A submission scoring this much or more is kept as spam. */
export const SPAM_FLAG_SCORE = 5;

/** Days a submission kept as spam is retained before it is deleted. */
export const SPAM_RETENTION_DAYS = 30;

/**
 * Why a submission was kept as spam. Protocol signals come from how it was
 * sent; content signals from its answers (the site's content filter can
 * turn those off).
 */
export type SpamReason =
  | 'honeypot'
  | 'turnstile_missing'
  | 'no_ticket'
  | 'unscripted_post'
  | 'links'
  | 'link_markup'
  | 'link_in_field'
  | 'spam_terms'
  | 'price_template'
  | 'same_value'
  | 'script_mismatch';

/** Points per signal. Protocol signals that only a bot (or a broken page) produces flag on their own. */
export const SPAM_SIGNAL_POINTS: Readonly<Record<SpamReason, number>> = {
  honeypot: 10,
  turnstile_missing: 10,
  no_ticket: 10,
  unscripted_post: 2,
  links: 2,
  link_markup: 5,
  link_in_field: 3,
  spam_terms: 3,
  price_template: 3,
  same_value: 3,
  script_mismatch: 3,
};

/** Field types a browser sends as one line: an input strips CR and LF from them. */
const SINGLE_LINE_TYPES = new Set(['text', 'email', 'tel', 'url', 'number', 'date', 'time']);
/** Control characters other than tab, CR and LF. */
const CONTROL_EXCEPT_LINE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;
/** Any control character, line breaks included. */
const ANY_CONTROL = /[\u0000-\u001F\u007F]/;
const ANY_CONTROL_GLOBAL = /[\u0000-\u001F\u007F]/g;

function strings(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((v): v is string => typeof v === 'string');
  return typeof value === 'string' ? [value] : [];
}

/**
 * The raw-value rule for one posted answer, checked before trimming:
 * a one-line field (text, email, phone, URL, number, date, time) must not
 * contain a line break or another control character, which no browser input
 * sends; a multi-line field may contain tabs and line breaks only. Hidden
 * fields are cleaned instead (see cleanHiddenAnswer). Returns the field
 * error code, or null.
 */
export function rawAnswerError(field: Pick<FormField, 'type'>, value: unknown): 'invalid_email' | 'pattern' | null {
  if (field.type === 'hidden') return null;
  const values = strings(value);
  if (SINGLE_LINE_TYPES.has(String(field.type))) {
    if (values.some((v) => ANY_CONTROL.test(v))) return field.type === 'email' ? 'invalid_email' : 'pattern';
    return null;
  }
  return values.some((v) => CONTROL_EXCEPT_LINE.test(v)) ? 'pattern' : null;
}

/**
 * A hidden field's answer without control characters. Hidden fields are
 * filled from the page address (campaign values), so a strange link must
 * never stop a visitor; its control characters are dropped instead.
 */
export function cleanHiddenAnswer(value: unknown): unknown {
  if (typeof value === 'string') return value.replace(ANY_CONTROL_GLOBAL, '');
  if (Array.isArray(value)) return value.map((v) => (typeof v === 'string' ? v.replace(ANY_CONTROL_GLOBAL, '') : v));
  return value;
}

/**
 * The name of the render version 35 honeypot: a plausible text field that
 * people never see. The first of these names that is not one of the form's
 * own fields.
 */
export const HONEYPOT_FIELD_NAMES = ['website', 'homepage', 'url2'] as const;

/** The honeypot field name for a form whose fields have these names. */
export function honeypotFieldName(fieldNames: Iterable<string>): string {
  const taken = new Set(fieldNames);
  return HONEYPOT_FIELD_NAMES.find((name) => !taken.has(name)) ?? '_hp';
}

/**
 * True when the post filled a honeypot: the legacy `_hp` field, or one of
 * the render version 35 names that is not a field of the form now. A form
 * that gained a field with that name keeps its answer as an answer.
 */
export function honeypotFilled(data: Record<string, unknown>, fieldNames: Iterable<string>): boolean {
  const declared = new Set(fieldNames);
  const filled = (value: unknown) => strings(value).some((v) => v.trim().length > 0);
  if (filled(data._hp)) return true;
  return HONEYPOT_FIELD_NAMES.some((name) => !declared.has(name) && filled(data[name]));
}

// ─── Content signals ─────────────────────────────────────────────────────

const URL_RE = /\bhttps?:\/\/[^\s<>"']+|\bwww\.[a-z0-9-]+\.[a-z]{2,}[^\s<>"']*/gi;
const LINK_MARKUP_RE = /<a\s[^>]*href|\[url[=\]]|\[link[=\]]/i;
// Terms that genuine enquiries to the sites Typeroll serves practically never
// contain together. One distinct term is a weak signal; two flag together
// with almost any other signal.
const SPAM_TERMS = [
  'bitcoin', 'crypto', 'cryptocurrency', 'btc', 'usdt', 'binance', 'airdrop', 'forex',
  'casino', 'jackpot', 'lottery', 'lotto', 'giveaway winner', 'you have won', 'you won',
  'claim your prize', 'claim your reward', 'withdraw your', 'viagra', 'cialis', 'porn',
  'escort', 'betting', 'sportsbook', 'loan approved', 'telegra.ph', 'whatsapp me',
];
const SPAM_TERM_RE = new RegExp(`(?:^|[^\\p{L}\\p{N}])(${SPAM_TERMS.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(?=$|[^\\p{L}\\p{N}])`, 'giu');
// "Hi, I wanted to know your price." The same short template arrives in a
// different language each time. Only a short message that is essentially
// the template counts, and it never flags on its own.
const PRICE_WORDS = /(price|prices|pris|priser|prisen|preis|prix|precio|preço|prezzo|prijs|cena|cenu|hinta|hintasi|fiyat|árát|kaina|preț|prețul|цен|прайс|ціну|phraghas)/iu;
const PRICE_ASK = /(know|veta|vite|kende|wissen|connaître|saber|sapere|weten|poznać|tietää|öğrenmek|kérdezni|sužinoti|știu|узнать|дізнатися|fháil|znát)/iu;

/** Languages whose own script is not Latin; anything else is read as Latin-script. */
const NON_LATIN_LANGUAGES = new Set([
  'ru', 'uk', 'be', 'bg', 'mk', 'sr', 'kk', 'ky', 'mn', 'tg', 'el', 'ar', 'fa', 'ur', 'ps',
  'he', 'yi', 'zh', 'ja', 'ko', 'th', 'lo', 'km', 'my', 'hi', 'mr', 'ne', 'bn', 'pa', 'gu',
  'ta', 'te', 'kn', 'ml', 'si', 'ka', 'hy', 'am',
]);

function textFields(fields: FormField[]): FormField[] {
  return fields.filter((f) => f.type === 'text' || f.type === 'textarea');
}

function answerText(data: Record<string, unknown>, field: FormField): string {
  return strings(data[field.name]).join('\n').trim();
}

/** Content signals of a submission's answers. */
export function contentSpamSignals(fields: FormField[], data: Record<string, unknown>, siteLanguage?: string | null): SpamReason[] {
  const reasons: SpamReason[] = [];
  const free = textFields(fields).map((f) => ({ field: f, text: answerText(data, f) })).filter((a) => a.text);
  const all = free.map((a) => a.text).join('\n');

  const links = all.match(URL_RE)?.length ?? 0;
  if (links >= 2) reasons.push('links');
  if (LINK_MARKUP_RE.test(all)) reasons.push('link_markup');
  // A link in a one-line answer that is not a URL field (a name, a phone
  // number, a subject line).
  const oneLine = fields.filter((f) => f.type === 'text' || f.type === 'tel');
  if (oneLine.some((f) => new RegExp(URL_RE.source, 'i').test(answerText(data, f)))) reasons.push('link_in_field');

  const terms = new Set<string>();
  for (const match of all.matchAll(SPAM_TERM_RE)) terms.add(match[1]!.toLowerCase());
  if (terms.size >= 1) reasons.push('spam_terms');

  const message = free.map((a) => a.text).sort((a, b) => b.length - a.length)[0] ?? '';
  if (message.length > 0 && message.length <= 80 && PRICE_WORDS.test(message) && PRICE_ASK.test(message) && !/\d/.test(message)) {
    reasons.push('price_template');
  }

  const compared = free.map((a) => a.text.toLowerCase());
  if (compared.length >= 2 && compared[0]!.length >= 2 && compared.every((t) => t === compared[0])) reasons.push('same_value');

  const lang = String(siteLanguage ?? '').toLowerCase().split(/[-_]/)[0] ?? '';
  if (!NON_LATIN_LANGUAGES.has(lang)) {
    const letters = all.match(/\p{L}/gu) ?? [];
    const latin = all.match(/\p{Script=Latin}/gu)?.length ?? 0;
    if (letters.length >= 12 && (letters.length - latin) / letters.length > 0.6) reasons.push('script_mismatch');
  }
  return reasons;
}

export interface SpamVerdict {
  score: number;
  reasons: SpamReason[];
  flagged: boolean;
}

/**
 * Score a submission. `protocol` holds the signals from how it was sent;
 * content signals are added unless the site turned its content filter off.
 * Two distinct spam terms count double.
 */
export function scoreSubmission(input: {
  fields: FormField[];
  data: Record<string, unknown>;
  siteLanguage?: string | null;
  protocol?: SpamReason[];
  contentFilter?: boolean;
}): SpamVerdict {
  const reasons = new Set<SpamReason>(input.protocol ?? []);
  let bonus = 0;
  if (input.contentFilter !== false) {
    for (const reason of contentSpamSignals(input.fields, input.data, input.siteLanguage)) reasons.add(reason);
    const all = textFields(input.fields).map((f) => answerText(input.data, f)).join('\n');
    const terms = new Set<string>();
    for (const match of all.matchAll(SPAM_TERM_RE)) terms.add(match[1]!.toLowerCase());
    if (terms.size >= 2) bonus += SPAM_SIGNAL_POINTS.spam_terms;
    if ((all.match(URL_RE)?.length ?? 0) >= 3) bonus += SPAM_SIGNAL_POINTS.links;
  }
  const list = [...reasons];
  const score = list.reduce((sum, reason) => sum + SPAM_SIGNAL_POINTS[reason], 0) + bonus;
  return { score, reasons: list, flagged: score >= SPAM_FLAG_SCORE };
}
