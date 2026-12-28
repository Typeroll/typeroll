// What the empty conversation offers to try (components/ChatInterface.tsx).
// A suggestion names a page only when the Site has that page: it is sent as
// it reads, and one about a page that does not exist asks for nothing.
// No server imports: this module is bundled for the client.
import { chatTranslator, type ChatTranslator } from '../../i18n/chat';

export interface SuggestionPage { title: string; slug: string }

const isHome = (page: SuggestionPage): boolean => !page.slug || page.slug === 'home' || page.slug === 'index';

/** A page title as a suggestion may quote it: one short line, or none. */
function quotable(title: string): string | null {
  const text = title.replace(/\s+/g, ' ').trim();
  return text && text.length <= 40 ? text : null;
}

/** Suggestions for a conversation about the whole Site, from the pages it has, in the person's language. */
export function siteSuggestions(pages: readonly SuggestionPage[], t: ChatTranslator = chatTranslator()): string[] {
  const home = pages.some(isHome);
  const named = pages.filter(page => !isHome(page)).map(page => quotable(page.title)).find((title): title is string => title !== null);
  // A Services page under its English name or the name the suggestion would give it.
  const services = new Set(['services', t('chat.suggestion.services_name').toLowerCase()]);
  const hasServices = pages.some(page => services.has(page.title.trim().toLowerCase()) || services.has(page.slug.toLowerCase()));
  return [
    t(home ? 'chat.suggestion.homepage_tagline' : 'chat.suggestion.site_tagline'),
    named ? t('chat.suggestion.page_typos', { title: named }) : t('chat.suggestion.site_typos'),
    t(hasServices ? 'chat.suggestion.new_page' : 'chat.suggestion.new_services_page'),
    t(home ? 'chat.suggestion.home_headline' : 'chat.suggestion.headlines'),
  ];
}

/** Suggestions for a conversation about one open page; they name no page. */
export function pageSuggestions(t: ChatTranslator = chatTranslator()): string[] {
  return [t('chat.suggestion.page_headline'), t('chat.suggestion.page_meta'), t('chat.suggestion.page_cta'), t('chat.suggestion.page_tone')];
}

/** The same in English. */
export const PAGE_SUGGESTIONS: readonly string[] = pageSuggestions();
