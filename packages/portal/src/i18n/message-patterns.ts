// How a text that shared code or a route wrote in English is recognised as one of the catalog's messages.
//
// A message with a name, a number or an address in it has no exact English text. It is said from a pattern:
// the catalog's English with `{placeholders}` where the writer interpolates. A text is the pattern's only when
// every fixed part of it is there, in order and to both ends; what stood in the placeholders is put back as it
// was. Nothing is guessed. The API's answers (lib/api-language.ts) and the client's own checks (knownMessages()
// below) read texts the same way. Pure: no catalogs and no server imports, so a component can bundle it.

/** A catalog text with placeholders: its fixed parts in order, and the names between them. */
export interface Pattern { key: string; fixed: string[]; names: string[]; weight: number }

/** The pattern of a message, or null for one without placeholders or with two placeholders nothing tells apart. */
export function patternOf(key: string, message: string): Pattern | null {
  const parts = message.split(/\{([A-Za-z0-9_]+)\}/);
  if (parts.length < 3) return null;
  const fixed = parts.filter((_, index) => index % 2 === 0);
  const names = parts.filter((_, index) => index % 2 === 1);
  if (fixed.slice(1, -1).some(part => !part)) return null;
  return { key, fixed, names, weight: fixed.reduce((sum, part) => sum + part.length, 0) };
}

/** What stood in the placeholders of `pattern` when `text` is one of its texts, else null. No expression is run: each fixed part is found in order. */
export function valuesOf(pattern: Pattern, text: string): string[] | null {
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

/**
 * The messages of a small English table (a model's own, i18n/shared/*.ts) as a reader of texts: `say(text, t)`
 * gives the text in the language of `t` when it is one of the table's messages, exactly or by a pattern (the
 * most specific first), and the text as it is otherwise. In English a recognised text comes back unchanged.
 */
export function knownMessages<Key extends string>(english: Readonly<Record<Key, string>>): (text: string, t: (key: Key, values?: Readonly<Record<string, string | number>>) => string) => string {
  const exact = new Map<string, Key>();
  const patterns: Pattern[] = [];
  for (const [key, message] of Object.entries(english) as Array<[Key, string]>) {
    const pattern = patternOf(key, message);
    if (pattern) patterns.push(pattern); else exact.set(message, key);
  }
  patterns.sort((a, b) => b.weight - a.weight);
  return (text, t) => {
    const key = exact.get(text);
    if (key) return t(key);
    for (const pattern of patterns) {
      const values = valuesOf(pattern, text);
      if (values) return t(pattern.key as Key, Object.fromEntries(pattern.names.map((name, index) => [name, values[index]!])));
    }
    return text;
  };
}
