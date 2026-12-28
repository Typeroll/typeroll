// A catalog text with emphasis: `<strong>…</strong>` and `<code>…</code>` in a
// message become elements, and `{name}` placeholders take the given values, so a
// translation decides where the emphasized words go. Values are placed as text
// or elements, never parsed, so a name with angle brackets stays a name.
import { createElement, Fragment, type ReactNode } from 'react';

const TOKEN = /<(strong|code)>(.*?)<\/\1>|\{([a-z][a-z0-9_]*)\}/gis;

/** The message as React children. Translate it without the values first, so the placeholders are still there. */
export function richLabel(message: string, values: Readonly<Record<string, ReactNode>> = {}): ReactNode {
  const parts: ReactNode[] = [];
  let last = 0;
  for (const match of message.matchAll(TOKEN)) {
    if (match.index > last) parts.push(message.slice(last, match.index));
    if (match[1]) parts.push(createElement(match[1].toLowerCase(), { key: parts.length }, richLabel(match[2] ?? '', values)));
    else parts.push(match[3]! in values ? createElement(Fragment, { key: parts.length }, values[match[3]!]) : match[0]);
    last = match.index + match[0].length;
  }
  if (last < message.length) parts.push(message.slice(last));
  return parts;
}
