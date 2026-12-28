// A translated text with marked parts, for the template, global block and
// block type screens: `<b>…</b>` reads as strong, `<c>…</c>` as code, and
// any other single-letter mark (`<a>…</a>`) is rendered by the caller, so a
// translation can place the link or the emphasis where its sentence needs it.
import { Fragment, createElement, type ReactNode } from 'react';
import { dangerConfirmation, type ConfirmationText } from '../lib/confirm-dialog';
import type { ContentT } from './content-i18n';

type Renderers = Readonly<Record<string, (children: string) => ReactNode>>;

const DEFAULTS: Renderers = {
  b: children => createElement('strong', null, children),
  c: children => createElement('code', null, children),
};

export function rich(text: string, renderers: Renderers = {}): ReactNode {
  const out: ReactNode[] = [];
  const pattern = /<([a-z])>([\s\S]*?)<\/\1>/g;
  let last = 0;
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    if (match.index > last) out.push(text.slice(last, match.index));
    const render = renderers[match[1]!] ?? DEFAULTS[match[1]!];
    out.push(createElement(Fragment, { key: match.index }, render ? render(match[2]!) : match[2]));
    last = match.index + match[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return createElement(Fragment, null, ...out);
}

/** A confirmation that deletes or discards something, with its Cancel button in the person's language. */
export function dangerQuestion(t: ContentT, title: string, body: string | string[], confirmLabel: string): ConfirmationText {
  return { ...dangerConfirmation(title, body, confirmLabel), cancelLabel: t('content.common.cancel') };
}
