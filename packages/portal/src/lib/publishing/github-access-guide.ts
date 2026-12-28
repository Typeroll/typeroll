// The three ways to give Typeroll repository access, shown before GitHub's installation page. Shared by the
// server (diagnosis, public API) and the Publishing card, so it imports nothing server-only.

import { words, type Words } from '../../i18n/model-words';
import { GITHUB_ENGLISH } from '../../i18n/shared/github';

/** The words of the three choices; the Organization pages' translator fits. English without one (the API and MCP). */
export type GithubAccessT = Words<typeof GITHUB_ENGLISH>;
const ENGLISH: GithubAccessT = words(GITHUB_ENGLISH);

/** The empty repository a person may create so they can select one repository before Typeroll has any. */
export const PLACEHOLDER_REPOSITORY = 'typeroll';

export type GithubRepositoryAccessMode = 'placeholder' | 'existing' | 'all';
export interface GithubRepositoryAccessOption {
  mode: GithubRepositoryAccessMode;
  label: string;
  /** One plain line: what this choice means. */
  summary: string;
  /** What to do on GitHub's installation page. */
  instruction: string;
  recommended?: boolean;
  /** placeholder: GitHub's page that creates the empty repository first. */
  create_url?: string;
  /** placeholder: what to check on that page. */
  create_instruction?: string;
}

/**
 * GitHub's "new repository" page for the placeholder. `name`, `visibility`, `description` and `owner` are
 * documented URL query parameters; GitHub ignores one the person may not use, such as an owner they cannot
 * create repositories in. Without a known account the person picks the owner there.
 */
export function placeholderRepositoryUrl(owner?: string | null) {
  const url = new URL('https://github.com/new');
  if (owner && /^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/i.test(owner)) url.searchParams.set('owner', owner);
  url.searchParams.set('name', PLACEHOLDER_REPOSITORY);
  url.searchParams.set('visibility', 'private');
  url.searchParams.set('description', 'Lets Typeroll access only selected repositories. Can stay empty.');
  return url.toString();
}

/**
 * The three ways to give Typeroll repository access, for the question before GitHub's installation page. The
 * choice only selects guidance: on return Typeroll accepts the selection the person actually made.
 */
export function githubRepositoryAccessOptions(owner?: string | null, t: GithubAccessT = ENGLISH): GithubRepositoryAccessOption[] {
  const name = PLACEHOLDER_REPOSITORY;
  return [
    { mode: 'placeholder', recommended: true, label: t('org.shared.github.placeholder.label'),
      summary: t('org.shared.github.placeholder.summary', { name }),
      instruction: t('org.shared.github.placeholder.instruction', { name }),
      create_url: placeholderRepositoryUrl(owner),
      create_instruction: owner
        ? t('org.shared.github.placeholder.create_owner', { name, owner })
        : t('org.shared.github.placeholder.create', { name }) },
    { mode: 'existing', label: t('org.shared.github.existing.label'),
      summary: t('org.shared.github.existing.summary'),
      instruction: t('org.shared.github.existing.instruction') },
    { mode: 'all', label: t('org.shared.github.all.label'),
      summary: t('org.shared.github.all.summary'),
      instruction: t('org.shared.github.all.instruction') },
  ];
}

/**
 * The choices a diagnosis carries (written in English on the server, which the API and MCP also answer with) in
 * the person's language: each text that still reads as this file writes it is replaced by its translation;
 * anything else, and every address, is kept as served.
 */
export function localizedRepositoryAccessOptions(options: readonly GithubRepositoryAccessOption[], t: GithubAccessT): GithubRepositoryAccessOption[] {
  return options.map(option => {
    let owner: string | null = null;
    try { owner = option.create_url ? new URL(option.create_url).searchParams.get('owner') : null; } catch { owner = null; }
    const english = githubRepositoryAccessOptions(owner).find(entry => entry.mode === option.mode);
    const local = githubRepositoryAccessOptions(owner, t).find(entry => entry.mode === option.mode);
    if (!english || !local) return option;
    const text = (field: 'label' | 'summary' | 'instruction' | 'create_instruction') => option[field] !== undefined && option[field] === english[field] ? local[field] : option[field];
    return { ...option, label: text('label')!, summary: text('summary')!, instruction: text('instruction')!, ...(option.create_instruction !== undefined ? { create_instruction: text('create_instruction') } : {}) };
  });
}
