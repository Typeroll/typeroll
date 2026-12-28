// The name of a content type as a screen shows it.
//
// Every Site has the built-in Page type, named "Page" / "Pages" in English by
// the platform, not by anyone at the Site. A person reads that name in their
// interface language. A name the Site gave it, and every other content type's
// name, is the Site's own word and is shown as it is. Nothing stored changes.
// Client-safe: no server imports.
import { DEFAULT_CONTENT_TYPE } from '@typeroll/shared';

type Say = (key: 'content.common.type_page' | 'content.common.type_pages') => string;

/** `label` as shown: the built-in Page type's own English name in the language of `t`, any other name unchanged. */
export function contentTypeLabel(id: string | null | undefined, label: string, form: 'singular' | 'plural', t: Say): string {
  if ((id || DEFAULT_CONTENT_TYPE.id) !== DEFAULT_CONTENT_TYPE.id) return label;
  if (form === 'singular') return label === DEFAULT_CONTENT_TYPE.label_singular ? t('content.common.type_page') : label;
  return label === DEFAULT_CONTENT_TYPE.label_plural ? t('content.common.type_pages') : label;
}
