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
 * turn those off). `script_markup` is read from the answers too, but is not
 * part of the content filter: it flags whatever the site's setting says.
 */
export type SpamReason =
  | 'honeypot'
  | 'turnstile_missing'
  | 'no_ticket'
  | 'unscripted_post'
  | 'links'
  | 'link_markup'
  | 'link_in_field'
  | 'html_markup'
  | 'html_tag'
  | 'template_probe'
  | 'script_markup'
  | 'spam_terms'
  | 'price_template'
  | 'same_value'
  | 'script_mismatch';

/**
 * Points per signal. Protocol signals that only a bot (or a broken page)
 * produces flag on their own, and so does markup in an answer: a form's
 * values are text, and nobody writes an attribute or a closing tag into a
 * contact form by accident. A bare tag name in angle brackets (`html_tag`)
 * is something people do write, so it needs another signal beside it.
 */
export const SPAM_SIGNAL_POINTS: Readonly<Record<SpamReason, number>> = {
  honeypot: 10,
  turnstile_missing: 10,
  no_ticket: 10,
  unscripted_post: 2,
  links: 2,
  link_markup: 5,
  link_in_field: 3,
  html_markup: 5,
  html_tag: 3,
  template_probe: 5,
  script_markup: 10,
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

// ─── Markup in answers ───────────────────────────────────────────────────
//
// A form's answers are text. An answer that holds markup is either an attempt
// to get script or HTML into whatever shows the submission later (the inbox,
// a notification e-mail, a spreadsheet, another system behind a webhook), or
// link spam written as HTML. Four signals:
//
//   script_markup   something that can run, in a shape only markup has: a
//                   script element; a frame, object, embed, base or meta
//                   element with an attribute; an inline event handler in a
//                   tag or after a quote that closes an attribute; a
//                   javascript:, vbscript: or data:text/html address as an
//                   attribute's value, in a CSS url() or as a whole value;
//                   and all of these written with HTML entities, percent or
//                   backslash escapes. Flags on its own and is always on,
//                   also with the site's content filter off.
//   html_markup     other HTML that somebody wrote as HTML: a tag with an
//                   attribute, a closing tag, a comment, a doctype, CDATA or
//                   a processing instruction. Flags on its own; part of the
//                   content filter.
//   template_probe  what template-injection scanners send to see whether a
//                   value is evaluated: `{{7*7}}`, `${{7*7}}`, `<%= 7*7 %>`
//                   and the constructor.constructor expression. Flags on its
//                   own; part of the content filter. `${7*7}` and `#{2*500}`
//                   are not read: people write them in prose and code.
//   html_tag        nothing but bare opening tags (`<p>`, `<br/>`) in the
//                   whole submission. Somebody who writes "the <div> on our
//                   homepage" names a tag; they do not send markup. A weak
//                   signal that needs company; part of the content filter.
//
// Because script_markup cannot be turned off, it must not read prose. A word
// followed by a colon ("JavaScript:4", "data: text"), a tag's name in angle
// brackets ("the <object> of the contract") and a handler's name in quotes
// ('"onload=1 is wrong"') are text; each rule below needs the context that
// makes a browser act on it.
//
// The boundary of the HTML signals to ordinary writing: `<` must be followed
// at once by the name of an HTML element and then by `>`, `/>` or an
// attribute with a value. So `a < b`, `x<3`, `a<b and c>d`, `<-- arrows -->`,
// `<<quoted>>`, `<your name>` and an address in angle brackets
// (`Anna <anna@example.com>`) are text. An opening tag glued to a word
// (`a<b>c`, `List<data>`) is read as comparison or code, not markup; a
// closing tag, an attribute or a handler still counts.

const HTML_ELEMENT = '(?:' + [
  'a', 'abbr', 'acronym', 'address', 'applet', 'area', 'article', 'aside', 'audio', 'b', 'base', 'basefont', 'bdi',
  'bdo', 'bgsound', 'big', 'blink', 'blockquote', 'body', 'br', 'button', 'canvas', 'caption', 'center', 'cite',
  'code', 'col', 'colgroup', 'data', 'datalist', 'dd', 'del', 'details', 'dfn', 'dialog', 'dir', 'div', 'dl', 'dt',
  'em', 'embed', 'fieldset', 'figcaption', 'figure', 'font', 'footer', 'form', 'frame', 'frameset', 'h[1-6]', 'head',
  'header', 'hgroup', 'hr', 'html', 'i', 'iframe', 'image', 'img', 'input', 'ins', 'isindex', 'kbd', 'keygen', 'label',
  'legend', 'li', 'link', 'listing', 'main', 'map', 'mark', 'marquee', 'math', 'menu', 'meta', 'meter', 'nav',
  'noembed', 'noframes', 'noscript', 'object', 'ol', 'optgroup', 'option', 'output', 'p', 'param', 'picture',
  'plaintext', 'pre', 'progress', 'q', 'rp', 'rt', 'ruby', 's', 'samp', 'script', 'section', 'select', 'slot', 'small',
  'source', 'span', 'strike', 'strong', 'style', 'sub', 'summary', 'sup', 'svg', 'table', 'tbody', 'td', 'template',
  'textarea', 'tfoot', 'th', 'thead', 'time', 'title', 'tr', 'track', 'tt', 'u', 'ul', 'var', 'video', 'wbr', 'xmp',
].join('|') + ')';
/** The start of a tag's first attribute: a name and `=`. */
const ATTRIBUTE_START = '[\\s/]+[a-z_:@][\\w:.-]*\\s*=';
/** HTML somebody wrote as HTML: a comment, doctype, CDATA, processing instruction, closing tag or a tag with an attribute. */
const HTML_MARKUP_RE = new RegExp([
  '<!--', '<!doctype(?![a-z])', '<!\\[CDATA\\[', '<\\?(?:xml|php)(?![a-z])',
  `(?<!<)</${HTML_ELEMENT}\\s*>`,
  `(?<![\\p{L}\\p{N}<])<${HTML_ELEMENT}${ATTRIBUTE_START}`,
].join('|'), 'iu');
/** A bare opening tag: `<p>`, `<br/>`. */
const HTML_TAG_RE = new RegExp(`(?<![\\p{L}\\p{N}<])<${HTML_ELEMENT}\\s*/?>`, 'iu');
/** The classic probes of template-injection scanners; `${7*7}` and `#{7*7}` also occur in prose and are left alone. */
const TEMPLATE_PROBE_RE = /\{\{\s*\d+\s*\*\s*['"]?\d+['"]?\s*\}\}|<%=?\s*\d+\s*\*\s*\d+\s*%>|\{\{[^{}]{0,80}constructor\s*\.\s*constructor\s*\(/;

/** `javascript` as a browser reads it in an address: tabs and line breaks between the letters are dropped. */
const scheme = (word: string) => word.split('').join('[\\t\\r\\n]*');
const SCRIPT_SCHEME = `(?:${scheme('javascript')}|${scheme('vbscript')}|${scheme('livescript')})[\\t\\r\\n]*:`;
const DATA_SCHEME = 'data:[\\t\\r\\n ]*(?:text/html|text/xml|application/xhtml\\+xml)';
/**
 * Where an address is an address: the value of an attribute (`href="…`,
 * `src=…`; the attribute's name must start the value or follow whitespace,
 * a quote or a slash, so `?q=javascript:…` in a referrer is not one) or a
 * CSS `url(`.
 */
const ADDRESS_CONTEXT = '(?:(?:^|[\\s"\'`/])[a-z_:@][\\w:.-]*\\s*=\\s*["\'`]?\\s*|url\\(\\s*["\'`]?\\s*)';
/** How script after `javascript:` begins when the address is the whole value: a call, an assignment, a comment, an escape. */
const SCRIPT_START = '(?:/[/*]|[a-z_$][\\w$.]*[(`=]|[%&\\\\(`\'"\\[!+~-])';
const SCRIPT_MARKUP_RES = [
  // <script, </script, also with a space or slash before the name.
  /<[\s/]*script(?![a-z0-9_-])/i,
  // Elements that load or run something else, once they carry an attribute; a bare `<object>` is a word in angle brackets.
  new RegExp(`<[\\s/]*(?:iframe|frame|frameset|object|embed|applet|base|meta)${ATTRIBUTE_START}`, 'i'),
  // An inline event handler in a tag of any name, closed or not: <svg/onload=, <img src=x onerror=.
  // Quotes are not read here, so a handler inside a quoted value counts too; tagHandler reads them.
  /<[a-z][a-z0-9:-]*[\s/](?:[^<>]*?[\s/])?on[a-z]{3,}\s*=/i,
  // A handler after a quote that would close an attribute: `" onmouseover="alert(1)`, `" onfocus=x autofocus="`.
  // Its value must begin like script or be followed by another attribute; `"onload=1 is wrong"` is a quotation.
  /["'`]\s*on[a-z]{3,}\s*=\s*(?:["'`]?\s*[a-z_$][\w$.]*(?:[(`]|\s*=(?!=))|[^\s"'`<>=]+\s+[a-z_:@][\w:.-]*\s*=)/i,
  // javascript:, vbscript: and data:text/html where a browser follows them; whitespace may follow the colon there.
  new RegExp(`${ADDRESS_CONTEXT}(?:${SCRIPT_SCHEME}|${DATA_SCHEME})`, 'i'),
  // The same as a whole value (a URL field, a hidden field); "JavaScript: The Good Parts" and "JavaScript:4" are text.
  new RegExp(`^\\s*(?:${SCRIPT_SCHEME}${SCRIPT_START}|${DATA_SCHEME})`, 'i'),
];

const TAG_SPACE = new Set([' ', '\t', '\n', '\f', '\r']);
const HANDLER_NAME_RE = /^on[a-z]{3,}$/i;

/**
 * True when a tag carries an inline event handler, reading the tag as a
 * browser does: a quoted attribute value may hold `>` or `<`
 * (`<video a=">" onloadstart=…>`). One pass over the text; a tag is read
 * once, from its `<` to its end.
 */
function tagHandler(text: string): boolean {
  const length = text.length;
  let i = 0;
  while (i < length) {
    const open = text.indexOf('<', i);
    if (open < 0) return false;
    i = open + 1;
    if (!/[a-z]/i.test(text[i] ?? '')) continue;
    while (i < length && !TAG_SPACE.has(text[i]!) && text[i] !== '/' && text[i] !== '>') i++;
    for (;;) {
      while (i < length && (TAG_SPACE.has(text[i]!) || text[i] === '/')) i++;
      if (i >= length) return false;
      if (text[i] === '>') { i++; break; }
      const nameStart = i;
      if (text[i] === '=') i++;
      while (i < length && !TAG_SPACE.has(text[i]!) && text[i] !== '/' && text[i] !== '>' && text[i] !== '=') i++;
      const name = text.slice(nameStart, i);
      while (i < length && TAG_SPACE.has(text[i]!)) i++;
      if (text[i] !== '=') continue;
      if (HANDLER_NAME_RE.test(name)) return true;
      i++;
      while (i < length && TAG_SPACE.has(text[i]!)) i++;
      const quote = text[i];
      if (quote === '"' || quote === "'") {
        const close = text.indexOf(quote, i + 1);
        if (close < 0) return false;
        i = close + 1;
      } else {
        while (i < length && !TAG_SPACE.has(text[i]!) && text[i] !== '>') i++;
      }
    }
  }
  return false;
}

const MARKUP_ENTITIES: Record<string, string> = {
  lt: '<', gt: '>', amp: '&', quot: '"', apos: "'", colon: ':', tab: '\t', newline: '\n',
  lpar: '(', rpar: ')', sol: '/', equals: '=', grave: '`', nbsp: ' ',
};
const ENTITY_RE = new RegExp(`&(?:#x([0-9a-f]{1,6})|#([0-9]{1,7})|(${Object.keys(MARKUP_ENTITIES).sort((a, b) => b.length - a.length).join('|')}));?`, 'gi');
const PERCENT_RE = /%([0-7][0-9a-f])/gi;
const BACKSLASH_RE = /\\u\{?(00[0-7][0-9a-f])\}?|\\x([0-7][0-9a-f])/gi;
/**
 * Characters a parser drops or a reader never sees: control characters
 * other than tab, LF, form feed and CR (those four are whitespace inside a
 * tag), zero-width characters, the soft hyphen.
 */
const INVISIBLE_RE = /[\u0000-\u0008\u000B\u000E-\u001F\u007F\u00AD\u200B-\u200D\u2060\uFEFF]/g;
const codePoint = (code: number) => (code > 0 && code <= 0x10FFFF ? String.fromCodePoint(code) : '');

/** One round of undoing HTML entities, percent escapes and backslash escapes of ASCII characters. */
function decodeMarkupEscapes(text: string): string {
  return text
    .replace(ENTITY_RE, (_match, hex: string | undefined, dec: string | undefined, name: string | undefined) =>
      hex ? codePoint(parseInt(hex, 16)) : dec ? codePoint(parseInt(dec, 10)) : MARKUP_ENTITIES[name!.toLowerCase()]!)
    .replace(PERCENT_RE, (_match, hex: string) => String.fromCharCode(parseInt(hex, 16)))
    .replace(BACKSLASH_RE, (_match, unicode: string | undefined, byte: string | undefined) => String.fromCharCode(parseInt(unicode ?? byte!, 16)))
    .replace(INVISIBLE_RE, '');
}

/** How many times an escaped value is unescaped: `%253Cscript` is `<script` two steps away. */
const MARKUP_DECODE_ROUNDS = 3;

function hasScriptMarkup(value: string): boolean {
  let text = value.replace(INVISIBLE_RE, '');
  for (let round = 0; ; round++) {
    if (SCRIPT_MARKUP_RES.some((re) => re.test(text)) || tagHandler(text)) return true;
    if (round === MARKUP_DECODE_ROUNDS) return false;
    const decoded = decodeMarkupEscapes(text);
    if (decoded === text) return false;
    text = decoded;
  }
}

export type MarkupReason = 'script_markup' | 'html_markup' | 'template_probe' | 'html_tag';

/**
 * The markup signals of a submission's values. `script_markup` stands
 * alone. Otherwise `html_markup` when a value holds HTML written as HTML,
 * or `html_tag` when the only tags in the whole submission are bare opening
 * tags, and `template_probe` beside either. See the notes above for where
 * text ends and markup begins.
 */
export function markupSignals(values: Iterable<string>): MarkupReason[] {
  let html = false, tag = false, probe = false;
  for (const value of values) {
    if (!value || !/[<&%\\:{"'`]/.test(value)) continue;
    if (hasScriptMarkup(value)) return ['script_markup'];
    const text = value.replace(INVISIBLE_RE, '');
    html ||= HTML_MARKUP_RE.test(text);
    tag ||= HTML_TAG_RE.test(text);
    probe ||= TEMPLATE_PROBE_RE.test(text);
  }
  return [...(html ? ['html_markup' as const] : tag ? ['html_tag' as const] : []), ...(probe ? ['template_probe' as const] : [])];
}

/** The strongest markup signal of a list of submitted values, or null. */
export function markupSignal(values: Iterable<string>): MarkupReason | null {
  return markupSignals(values)[0] ?? null;
}

/** Every submitted value that is text, whatever its field's type, and also for a key the form does not declare. */
function submittedTexts(data: Record<string, unknown>): string[] {
  return Object.values(data).flatMap((value) => strings(value));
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

/** Content signals of a submission's answers: what the site's content filter adds to the score. */
export function contentSpamSignals(fields: FormField[], data: Record<string, unknown>, siteLanguage?: string | null): SpamReason[] {
  const reasons: SpamReason[] = [];
  // Not script markup: scoreSubmission adds that itself, filter or not.
  for (const reason of markupSignals(submittedTexts(data))) if (reason !== 'script_markup') reasons.push(reason);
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
 * Script markup in any submitted value is added either way. Two distinct
 * spam terms count double.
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
  if (markupSignals(submittedTexts(input.data)).includes('script_markup')) reasons.add('script_markup');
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
