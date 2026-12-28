// A page's title as the reader's language joins its parts.
//
// Pages name themselves "Page — Site" with the English dash. Swedish, German and Dutch set an en dash there,
// and their catalogs do too, so a title joined in the page and one taken whole from the catalog read differently
// side by side ("Sidor — Acme" and "Acme – Formulär"). The layout joins every title the same way instead.

import type { InterfaceLanguage } from '@typeroll/shared';
import { translator } from '../i18n';

const ENGLISH_JOIN = ' — ';

/** `title` with its parts joined as `language` does. English, and a title of one part, is returned as it is. */
export function pageTitleIn(language: InterfaceLanguage, title: string): string {
  if (!title.includes(ENGLISH_JOIN)) return title;
  const t = translator(language);
  return title.split(ENGLISH_JOIN).reduce((page, context) => t('core.layout.title_join', { page, context }));
}
