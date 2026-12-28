// The words of the Forms and Workflows screens (and the Site's incoming-email
// settings) for their client components: i18n/catalogs/<language>/forms.json.
// A page passes `labels={labelsFor(language, 'forms.common.', …)}`; a component
// without labels reads English, exactly as before.
import { createElement, Fragment, type ReactNode } from 'react';
import type { InterfaceLanguage } from '@typeroll/shared';
import english from '../i18n/catalogs/en/forms.json' with { type: 'json' };
import { clientTranslator, type ClientTranslator, type Labels } from '../i18n/client';

export type { Labels };
export type FormsTranslator = ClientTranslator<string>;

/** The translator of a Forms or Workflows component. */
export function formsTranslator(labels?: Labels | null): FormsTranslator {
  return clientTranslator<string>(english, labels);
}

/** Whether the area has a text under this key (a workflow or field type an app added has none). */
export function hasFormsText(key: string): boolean {
  return Object.hasOwn(english, key);
}

/** The locale dates are written in: the person's language, and the browser's own for English, as before. */
export function dateLocale(labels?: Labels | null): InterfaceLanguage | undefined {
  return !labels || labels.language === 'en' ? undefined : labels.language;
}

/** A message with elements in its `{name}` placeholders: rich(t('key'), { link: <a>…</a> }). */
export function rich(message: string, slots: Readonly<Record<string, ReactNode>>): ReactNode {
  const parts = message.split(/(\{[a-z][a-z0-9_]*\})/i).filter(Boolean);
  return createElement(Fragment, null, ...parts.map((part, index) => {
    const name = /^\{([a-z][a-z0-9_]*)\}$/i.exec(part)?.[1];
    return createElement(Fragment, { key: index }, name !== undefined && name in slots ? slots[name] : part);
  }));
}
