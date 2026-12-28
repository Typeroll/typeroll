// What visitors see (lib/visibility.ts), said in a reader's language on the
// server: the same sentences the API writes in English, from the portal's
// catalogs. The browser builds them itself from a component's `labels`.
import type { InterfaceLanguage } from '@typeroll/shared';
import { PORTAL_CATALOGS } from '../i18n';
import { visibilityMessage, visibilityTranslator, type Visibility, type VisibilityFacts, type VisibilityTranslator, type VisibilityWords } from './visibility';

/** The translator of the visibility sentences for a language. */
export function visibilityIn(language: InterfaceLanguage | null | undefined): VisibilityTranslator {
  return visibilityTranslator(language ? { language, messages: PORTAL_CATALOGS[language] } : null);
}

/** The full answer, with its places and times, in `language`. Times stay as the API writes them unless `words.time` says otherwise. */
export function visibilityMessageIn(facts: VisibilityFacts, language: InterfaceLanguage | null | undefined, words: Omit<VisibilityWords, 't'> = {}): string {
  return visibilityMessage(facts, { ...words, t: visibilityIn(language) });
}

/** Whether a value has everything visibilityMessage() reads: an answer of page-visibility.ts, or one kept from it. */
export function isVisibilityFacts(value: unknown): value is VisibilityFacts {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const facts = value as Partial<VisibilityFacts>;
  return typeof facts.state === 'string' && Array.isArray(facts.shown_in) && Array.isArray(facts.waits_for_publication)
    && !!facts.record && typeof facts.record === 'object' && typeof facts.record.status === 'string'
    && !!facts.site && typeof facts.site === 'object'
    // The sentences read these without asking whether they are there.
    && (facts.state !== 'visible' || typeof facts.visible_since === 'string')
    && (facts.state !== 'scheduled' || typeof facts.scheduled?.at === 'string');
}

/** An answer with its `message` in `language`; English and an answer that lacks what the sentences read are left as they are. */
export function localizedVisibility<T extends Pick<Visibility, 'message'>>(visibility: T, language: InterfaceLanguage | null | undefined): T {
  if (!language || language === 'en' || !isVisibilityFacts(visibility)) return visibility;
  return { ...visibility, message: visibilityMessageIn(visibility, language) };
}
