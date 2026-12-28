// A translated sentence with something other than text inside it: a link, a
// name in bold, a piece of code. The catalog text names each such place as
// `{slot}`; the words around it stay in the translation's own order.
import { Fragment, createElement, type ReactNode } from 'react';

/** `text` with each `{name}` in `slots` replaced by its node; other text is kept as written. */
export function slotted(text: string, slots: Readonly<Record<string, ReactNode>>): ReactNode {
  const parts = text.split(/\{([a-z][a-z0-9_]*)\}/gi);
  return createElement(Fragment, null, ...parts.map((part, index) => {
    if (index % 2 === 0) return part;
    return part in slots ? createElement(Fragment, { key: index }, slots[part]) : `{${part}}`;
  }));
}
