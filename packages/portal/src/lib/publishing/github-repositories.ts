// Repository access of a GitHub App installation, including "Only select repositories".
//
// GitHub adds every repository the App creates to a selected installation by itself, so Typeroll's own new
// repositories (site repositories, build engine runners) need no step from the person. Repositories that
// already exist are different: an installation limited to selected repositories reaches only the ones the
// person selected on GitHub. Before Typeroll relies on an existing repository it checks that it is selected,
// and names the ones that are not. It never asks for access to all repositories.

import { paths, siteTransferPaths, usesCustomerPublishing, type Site, type SiteTransfer } from '@typeroll/shared';
import { getStore } from '../datastore';
import { engineConfigurationPath, type EngineConfiguration } from '../builds/state';
import { generatedCloudflareNames } from './cloudflare-account-claims';
import { ConnectionError } from './connections';
import { ProviderError, type ProviderClient } from './providers.mjs';

/** How long after Typeroll created a repository a read that does not find it yet is waited for (selection lag). */
export const REPOSITORY_READ_GRACE_MS = 5 * 60_000;
/** Short in-process waits right after a creation, before a durable wait takes over. Tests shorten them. */
export const githubRepositoryTiming = { delays: [500, 1500, 3000] as readonly number[] };

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const repositoryRoot = (owner: string, name: string) => `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;

/** "a", "a and b", "a, b and c". */
export function repositoryList(owner: string, names: readonly string[]) {
  const full = names.map(name => `${owner}/${name}`);
  return full.length < 2 ? full.join('') : `${full.slice(0, -1).join(', ')} and ${full[full.length - 1]}`;
}

/** The error a publication, build setup or cleanup stops with when an existing repository is outside the selection. */
export function repositoryNotSelected(owner: string, names: readonly string[]) {
  const one = names.length === 1;
  return new ConnectionError(`Typeroll cannot reach ${repositoryList(owner, names)}. Add ${one ? 'it' : 'them'} to the repositories Typeroll can access on GitHub, then try again.`,
    409, 'repository_not_selected', { owner, repositories: [...names] });
}

/** Build setup created its runner repository, but GitHub does not show it yet. Setup is retried, never created twice. */
export function githubRepositoryPending() {
  return new ConnectionError('GitHub is still preparing the new repository. Retry setup in a minute.', 409, 'github_repository_pending');
}

/** A repository read that GitHub may answer with 404 or 403 while a new repository joins the installation's selection. */
function notReadableYet(error: unknown) {
  return error instanceof ProviderError && (error.status === 404 || (error.status === 403 && !error.rateLimited && !error.ssoUrl));
}

/** GitHub refused the name because a repository with it already exists in the account. */
function nameTaken(error: unknown) {
  return error instanceof ProviderError && error.status === 422 && error.errorTypes.some(item => item.field === 'name');
}

async function readOnce(github: ProviderClient, root: string) {
  try { return await github(root, { missing: true }); }
  catch (error) { if (notReadableYet(error)) return null; throw error; }
}

async function readWithin(github: ProviderClient, root: string, delays: readonly number[]) {
  for (const delay of [0, ...delays]) {
    if (delay) await sleep(delay);
    const repository = await readOnce(github, root);
    if (repository) return repository;
  }
  return null;
}

const withinGrace = (createdAt: string | null | undefined, now = Date.now()) => {
  const at = createdAt ? Date.parse(createdAt) : Number.NaN;
  return Number.isFinite(at) && now - at < REPOSITORY_READ_GRACE_MS;
};

/**
 * The repository `owner/name`, created with `create` when GitHub shows none. Returns null while a repository
 * Typeroll created moments ago is not readable yet (the caller waits and tries again, never creates twice).
 * Throws `repository_not_selected` when the name belongs to an existing repository this installation cannot
 * reach: with "Only select repositories" GitHub hides it, and refuses to create another with that name.
 */
export async function prepareGithubRepository(github: ProviderClient, input: {
  owner: string; name: string; create: () => Promise<unknown>;
  /** When Typeroll created this repository in an earlier attempt, if it recorded that. */
  createdAt?: string | null;
  /** Record the creation before the first read, so a later attempt waits instead of creating again. */
  onCreated?: (createdAt: string) => Promise<void>;
  delays?: readonly number[];
}): Promise<any | null> {
  const root = repositoryRoot(input.owner, input.name), delays = input.delays ?? githubRepositoryTiming.delays;
  const existing = await github(root, { missing: true });
  if (existing) return existing;
  if (withinGrace(input.createdAt)) return readWithin(github, root, delays);
  try {
    await input.create();
  } catch (error) {
    if (!nameTaken(error)) throw error;
    // An earlier attempt may have created it and GitHub does not show it yet. Otherwise it is outside the selection.
    const created = await readWithin(github, root, delays);
    if (created) return created;
    throw repositoryNotSelected(input.owner, [input.name]);
  }
  await input.onCreated?.(new Date().toISOString());
  return readWithin(github, root, delays);
}

/**
 * Read a repository a publication relies on. Null while Typeroll created it less than REPOSITORY_READ_GRACE_MS
 * ago and GitHub does not show it yet; afterwards a missing repository is `repository_not_selected`.
 */
export async function readGithubRepository(github: ProviderClient, owner: string, name: string, createdAt?: string | null) {
  const root = repositoryRoot(owner, name);
  const repository = await readOnce(github, root);
  if (repository) return repository;
  if (withinGrace(createdAt)) return null;
  throw repositoryNotSelected(owner, [name]);
}

/** The names of every repository a selected installation can reach (lower case). Uses an installation token. */
export async function selectedRepositoryNames(github: ProviderClient): Promise<Set<string>> {
  const names = new Set<string>();
  for (let page = 1; page <= 100; page++) {
    const result = await github(`/installation/repositories?per_page=100&page=${page}`);
    const repositories = Array.isArray(result?.repositories) ? result.repositories : null;
    if (!repositories) throw new ConnectionError('GitHub did not list the repositories Typeroll can access.', 502, 'github_unavailable');
    for (const repository of repositories) if (typeof repository?.name === 'string') names.add(repository.name.toLowerCase());
    if (repositories.length < 100) return names;
  }
  return names;
}

/**
 * Existing repositories in `account` that this organization depends on, by name: the repository of each
 * customer-publishing site that has published, a repository a transfer still has to delete, and the runner
 * repository of a build engine. Repositories Typeroll has yet to create are not listed: GitHub adds those to the
 * selection itself.
 */
export async function githubDependentRepositories(orgId: string, account: { login: string }): Promise<string[]> {
  const store = getStore(), login = account.login.toLowerCase(), names = new Set<string>();
  for (const site of await store.listDocs<Site>(paths.sites(orgId))) {
    if (!usesCustomerPublishing(site)) continue;
    // A site that published at least once has a repository. One that never did gets it created later.
    const published = await store.listDocs(paths.deploys(orgId, site.id), { filters: [{ field: 'status', op: '==', value: 'succeeded' }], limit: 1 });
    if (published.length) names.add(site.git_repository ?? generatedCloudflareNames(orgId, site.id).pages_project!);
  }
  const transfers = await store.listDocs<SiteTransfer>(siteTransferPaths.transfers(), { filters: [{ field: 'source_org_id', op: '==', value: orgId }] });
  for (const transfer of transfers) {
    const repository = transfer.cleanup?.plan?.git_repository;
    const item = transfer.cleanup?.items?.find(entry => entry.kind === 'git_repository');
    if (repository && item && ['pending', 'waiting', 'remaining'].includes(item.status) && repository.owner.toLowerCase() === login) names.add(repository.name);
  }
  for (const provider of ['cloudflare', 'github'] as const) {
    const engine = await store.getDoc<EngineConfiguration>(engineConfigurationPath(orgId, provider));
    for (const config of [engine, engine?.previous]) {
      if (!config || config.status === 'disabled' || config.owner?.toLowerCase() !== login) continue;
      const runner = provider === 'github' ? config.github?.repo : generatedCloudflareNames(orgId).build_worker;
      if (runner) names.add(runner);
    }
  }
  return [...names].sort();
}

/** The dependent repositories that a selected installation does not reach, or none for an all-repositories installation. */
export async function missingDependentRepositories(installation: { repository_selection?: string }, orgId: string, account: { login: string },
  client: () => Promise<ProviderClient>): Promise<string[]> {
  if (installation.repository_selection === 'all') return [];
  const needed = await githubDependentRepositories(orgId, account);
  if (!needed.length) return [];
  const selected = await selectedRepositoryNames(await client());
  return needed.filter(name => !selected.has(name.toLowerCase()));
}
