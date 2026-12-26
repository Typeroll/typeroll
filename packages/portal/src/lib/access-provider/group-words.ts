// What an access group is called on screen. A provider may name the level
// itself (`describe().group_label`, e.g. "workspace"); without one Core says
// "access group". No server imports: client components read this too.

export interface AccessGroupWords {
  singular: string;
  plural: string;
}

export const DEFAULT_GROUP_WORDS: AccessGroupWords = { singular: 'access group', plural: 'access groups' };

/** The word after its article: "an access group", "a workspace". */
export function withArticle(word: string): string {
  return `${/^[aeiou]/i.test(word) ? 'an' : 'a'} ${word}`;
}

/** The word starting a sentence or a heading: "Workspace", "Access group". */
export function titled(word: string): string {
  return word ? word[0]!.toUpperCase() + word.slice(1) : word;
}
