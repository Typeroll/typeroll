// The three ways to give Typeroll repository access, shown before GitHub's installation page. Shared by the
// server (diagnosis, public API) and the Publishing card, so it imports nothing server-only.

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
export function githubRepositoryAccessOptions(owner?: string | null): GithubRepositoryAccessOption[] {
  return [
    { mode: 'placeholder', recommended: true, label: 'Create a placeholder repository',
      summary: `Create an empty private repository named ${PLACEHOLDER_REPOSITORY}. Typeroll adds its own repositories automatically.`,
      instruction: `On GitHub, choose Only select repositories and select only ${PLACEHOLDER_REPOSITORY}.`,
      create_url: placeholderRepositoryUrl(owner),
      create_instruction: owner
        ? `GitHub fills in the name ${PLACEHOLDER_REPOSITORY}, Private and ${owner} as owner. If it shows another owner, choose ${owner}, then select Create repository.`
        : `GitHub fills in the name ${PLACEHOLDER_REPOSITORY} and Private. Choose the account that will store your sites as owner, then select Create repository.` },
    { mode: 'existing', label: 'Choose existing repositories',
      summary: 'Select the repositories Typeroll may use. Its own new repositories are still added automatically.',
      instruction: 'On GitHub, choose Only select repositories and select the repositories Typeroll may use, including any your sites already publish from.' },
    { mode: 'all', label: 'All repositories',
      summary: 'Simplest. Typeroll can reach every repository in the account.',
      instruction: 'On GitHub, choose All repositories.' },
  ];
}
