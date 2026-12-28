// What the empty conversation offers to try (components/ChatInterface.tsx).
// A suggestion names a page only when the Site has that page: it is sent as
// it reads, and one about a page that does not exist asks for nothing.
// No server imports: this module is bundled for the client.

export interface SuggestionPage { title: string; slug: string }

const isHome = (page: SuggestionPage): boolean => !page.slug || page.slug === 'home' || page.slug === 'index';

/** A page title as a suggestion may quote it: one short line, or none. */
function quotable(title: string): string | null {
  const text = title.replace(/\s+/g, ' ').trim();
  return text && text.length <= 40 ? text : null;
}

/** Suggestions for a conversation about the whole Site, from the pages it has. */
export function siteSuggestions(pages: readonly SuggestionPage[]): string[] {
  const home = pages.some(isHome);
  const named = pages.filter(page => !isHome(page)).map(page => quotable(page.title)).find((title): title is string => title !== null);
  const hasServices = pages.some(page => page.title.trim().toLowerCase() === 'services' || page.slug.toLowerCase() === 'services');
  return [
    home ? 'Update the homepage tagline' : 'Suggest a tagline for the site',
    named ? `Fix the typos on the page “${named}”` : 'Check the site for typos',
    hasServices ? 'Add a new page' : 'Add a new page called Services',
    home ? 'Make the headline on the home page more punchy' : 'Make the headlines more punchy',
  ];
}

/** Suggestions for a conversation about one open page; they name no page. */
export const PAGE_SUGGESTIONS: readonly string[] = [
  'Make the headline punchier',
  'Improve the meta description',
  'Add a call-to-action at the bottom',
  'Rewrite this in a more friendly tone',
];
