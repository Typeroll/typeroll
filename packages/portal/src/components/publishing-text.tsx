// The words of the publishing and DNS components (PublishingDomains,
// SiteDnsRecords, the Cloudflare connection and their parts) in the person's
// interface language. Each takes the page's `labels` (coreLabels() in
// i18n/core.ts) and reads English without them.
import { Fragment, type ReactNode } from 'react';
import english from '../i18n/catalogs/en/core.json' with { type: 'json' };
import { clientTranslator, type ClientTranslator, type Labels } from '../i18n/client';

type PluralBase<Key> = Key extends `${infer Base}.${'one' | 'other'}` ? Base : never;
export type CoreKey = keyof typeof english | PluralBase<keyof typeof english>;
export type CoreT = ClientTranslator<CoreKey>;
export type { Labels };

/** English, for a component or model called without labels. */
export const ENGLISH: CoreT = clientTranslator<CoreKey>(english);

const translators = new WeakMap<Labels, CoreT>();
/** The translator for a component's `labels`: the same one for the same labels, so it is safe in hook dependencies. */
export function coreT(labels?: Labels | null): CoreT {
  if (!labels || labels.language === 'en') return ENGLISH;
  let translator = translators.get(labels);
  if (!translator) translators.set(labels, translator = clientTranslator<CoreKey>(english, labels));
  return translator;
}

/** The locale for dates and times the component formats itself; `fallback` is what English used before. */
export function localeOf(labels?: Labels | null, fallback?: string): string | undefined {
  return labels && labels.language !== 'en' ? labels.language : fallback;
}

/** A message whose `{name}` placeholders are elements (a link, a strong host name), not text. */
export function rich(message: string, nodes: Readonly<Record<string, ReactNode>>): ReactNode {
  return message.split(/(\{[a-z][a-z0-9_]*\})/i).map((part, index) => {
    const name = /^\{(.+)\}$/.exec(part)?.[1];
    return <Fragment key={index}>{name && name in nodes ? nodes[name] : part}</Fragment>;
  });
}
