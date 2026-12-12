// GitHub App installations with "Only select repositories": Typeroll's own new repositories join the selection
// by themselves; existing repositories Typeroll relies on must be selected, and a repository created moments ago
// may not be visible yet.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { getStore } from '../../lib/datastore';
import { paths } from '@typeroll/shared';
import { ProviderError } from '../../lib/publishing/providers.mjs';
import {
  githubDependentRepositories, githubRepositoryTiming, missingDependentRepositories, prepareGithubRepository, readGithubRepository,
  REPOSITORY_READ_GRACE_MS, selectedRepositoryNames,
} from '../../lib/publishing/github-repositories';
import { githubRepositoryAccessOptions, placeholderRepositoryUrl } from '../../lib/publishing/github-access-guide';
import { generatedCloudflareNames } from '../../lib/publishing/cloudflare-account-claims';

const repository = { id: 789, name: 'typeroll-shop', private: true, owner: { id: 123 }, default_branch: 'main' };
const nameTaken = () => new ProviderError('GitHub', 422, [], { reason: 'validation_failed', errorTypes: [{ resource: 'Repository', code: 'custom', field: 'name' }] });
const delays = githubRepositoryTiming.delays;

beforeEach(async () => { makeTmpFixtures(); await resetDatastore(); githubRepositoryTiming.delays = [1, 1, 1]; });
afterEach(() => { githubRepositoryTiming.delays = delays; vi.restoreAllMocks(); });

/** A GitHub client whose repository reads answer from `reads` in turn; the last answer repeats. */
function client(reads: Array<'missing' | 403 | 404 | 'found'>, create: () => Promise<unknown> = async () => repository) {
  let read = 0;
  const calls: string[] = [];
  const github = vi.fn(async (route: string, options: { method?: string; missing?: boolean } = {}) => {
    calls.push(`${options.method ?? 'GET'} ${route}`);
    if (options.method === 'POST') return create();
    const answer = reads[Math.min(read++, reads.length - 1)];
    if (answer === 'found') return repository;
    if (answer === 'missing') { if (options.missing) return null; throw new ProviderError('GitHub', 404); }
    throw new ProviderError('GitHub', answer);
  });
  return { github, calls };
}

describe('prepareGithubRepository', () => {
  it('uses an existing repository without creating one', async () => {
    const { github, calls } = client(['found']);
    const create = vi.fn();
    expect(await prepareGithubRepository(github, { owner: 'Synthetic', name: 'typeroll-shop', create })).toBe(repository);
    expect(create).not.toHaveBeenCalled();
    expect(calls).toEqual(['GET /repos/Synthetic/typeroll-shop']);
  });

  it('creates once and reads the new repository through 404 and 403 answers while it joins the selection', async () => {
    const { github } = client(['missing', 404, 403, 'found']);
    const create = vi.fn(async () => repository);
    const onCreated = vi.fn(async () => {});
    expect(await prepareGithubRepository(github, { owner: 'Synthetic', name: 'typeroll-shop', create, onCreated })).toBe(repository);
    expect(create).toHaveBeenCalledTimes(1);
    expect(onCreated).toHaveBeenCalledTimes(1);
  });

  it('waits instead of creating again while a repository it created is not visible yet', async () => {
    const { github } = client(['missing']);
    const create = vi.fn(async () => repository);
    let createdAt: string | undefined;
    expect(await prepareGithubRepository(github, { owner: 'Synthetic', name: 'typeroll-shop', create, onCreated: async at => { createdAt = at; } })).toBeNull();
    expect(create).toHaveBeenCalledTimes(1);
    // The next attempt knows it was created: it reads again, and never creates a second time.
    expect(await prepareGithubRepository(github, { owner: 'Synthetic', name: 'typeroll-shop', create, createdAt })).toBeNull();
    expect(create).toHaveBeenCalledTimes(1);
    // After the grace period a missing repository is created again (deleted meanwhile) or named.
    const old = new Date(Date.now() - REPOSITORY_READ_GRACE_MS - 1000).toISOString();
    await prepareGithubRepository(github, { owner: 'Synthetic', name: 'typeroll-shop', create, createdAt: old });
    expect(create).toHaveBeenCalledTimes(2);
  });

  it('names an existing repository outside the selection instead of asking for all repositories', async () => {
    const { github } = client(['missing'], async () => { throw nameTaken(); });
    await expect(prepareGithubRepository(github, { owner: 'Synthetic', name: 'typeroll-shop', create: async () => github('/orgs/Synthetic/repos', { method: 'POST' }) }))
      .rejects.toMatchObject({ code: 'repository_not_selected', status: 409, details: { owner: 'Synthetic', repositories: ['typeroll-shop'] },
        message: 'Typeroll cannot reach Synthetic/typeroll-shop. Add it to the repositories Typeroll can access on GitHub, then try again.' });
  });

  it('finds a repository an earlier attempt created when GitHub reports the name as taken', async () => {
    const { github } = client(['missing', 'missing', 'found'], async () => { throw nameTaken(); });
    expect(await prepareGithubRepository(github, { owner: 'Synthetic', name: 'typeroll-shop', create: async () => github('/orgs/Synthetic/repos', { method: 'POST' }) })).toBe(repository);
  });

  it('passes other creation failures through unchanged', async () => {
    const { github } = client(['missing'], async () => { throw new ProviderError('GitHub', 403); });
    await expect(prepareGithubRepository(github, { owner: 'Synthetic', name: 'typeroll-shop', create: async () => github('/orgs/Synthetic/repos', { method: 'POST' }) }))
      .rejects.toMatchObject({ status: 403 });
  });
});

describe('readGithubRepository', () => {
  it('waits during the grace period after creation and names the repository afterwards', async () => {
    const { github } = client([404]);
    expect(await readGithubRepository(github, 'Synthetic', 'typeroll-shop', new Date().toISOString())).toBeNull();
    await expect(readGithubRepository(github, 'Synthetic', 'typeroll-shop', null)).rejects.toMatchObject({ code: 'repository_not_selected' });
    const { github: found } = client(['found']);
    expect(await readGithubRepository(found, 'Synthetic', 'typeroll-shop')).toBe(repository);
  });
});

describe('selected repositories', () => {
  it('reads every page of the installation listing', async () => {
    const first = Array.from({ length: 100 }, (_, index) => ({ name: `Repo-${index}` }));
    const github = vi.fn(async (route: string) => route.endsWith('page=1') ? { repositories: first } : { repositories: [{ name: 'typeroll-shop' }] });
    const names = await selectedRepositoryNames(github);
    expect(names.size).toBe(101);
    expect(names.has('repo-0') && names.has('typeroll-shop')).toBe(true);
    expect(github.mock.calls.map(([route]) => route)).toEqual(['/installation/repositories?per_page=100&page=1', '/installation/repositories?per_page=100&page=2']);
  });

  it('lists the existing repositories an organization depends on in one account', async () => {
    const store = getStore();
    await store.setDoc(paths.site('org', 'shop'), { name: 'Shop', git_repository: 'typeroll-shop' });
    await store.setDoc(`${paths.deploys('org', 'shop')}/d1`, { status: 'succeeded' });
    // Published before repository naming: its repository has the generated hash name.
    await store.setDoc(paths.site('org', 'legacy'), { name: 'Legacy' });
    await store.setDoc(`${paths.deploys('org', 'legacy')}/d1`, { status: 'succeeded' });
    // Never published: GitHub adds its repository when Typeroll creates it.
    await store.setDoc(paths.site('org', 'draft'), { name: 'Draft', git_repository: 'typeroll-draft' });
    await store.setDoc(`${paths.deploys('org', 'draft')}/d1`, { status: 'failed' });
    // Hosted by Typeroll: no repository in the customer's account.
    await store.setDoc(paths.site('org', 'hosted'), { name: 'Hosted', publishing_mode: 'hosted', git_repository: 'not-ours' });
    await store.setDoc(`${paths.deploys('org', 'hosted')}/d1`, { status: 'succeeded' });
    await store.setDoc('site_transfers/t1', { source_org_id: 'org', cleanup: { plan: { git_repository: { owner: 'Owned-Org', name: 'typeroll-left', installation_id: '34' } }, items: [{ kind: 'git_repository', status: 'waiting' }] } });
    await store.setDoc('site_transfers/t2', { source_org_id: 'org', cleanup: { plan: { git_repository: { owner: 'other-org', name: 'typeroll-elsewhere', installation_id: '9' } }, items: [{ kind: 'git_repository', status: 'pending' }] } });
    await store.setDoc('site_transfers/t3', { source_org_id: 'org', cleanup: { plan: { git_repository: { owner: 'owned-org', name: 'typeroll-gone', installation_id: '34' } }, items: [{ kind: 'git_repository', status: 'removed' }] } });
    await store.setDoc('organizations/org/publishing_private/github_build_engine', { status: 'ready', owner: 'owned-org', github: { repo: 'typeroll-github-builder-abc' } });
    await store.setDoc('organizations/org/publishing_private/build_engine', { status: 'disabled', owner: 'owned-org',
      previous: { status: 'ready', owner: 'owned-org' } });
    const legacy = generatedCloudflareNames('org', 'legacy').pages_project!;
    const runner = generatedCloudflareNames('org').build_worker;
    expect(await githubDependentRepositories('org', { login: 'owned-org' })).toEqual([legacy, runner, 'typeroll-github-builder-abc', 'typeroll-left', 'typeroll-shop'].sort());
    // Transfers and engines are matched by account; sites always publish with the connected account.
    const other = await githubDependentRepositories('org', { login: 'other-org' });
    expect(other).toContain('typeroll-elsewhere');
    expect(other).not.toContain('typeroll-github-builder-abc');
  });

  it('asks GitHub only for a selected installation with dependent repositories', async () => {
    const store = getStore();
    const listing = vi.fn(async () => ({ repositories: [{ name: 'TYPEROLL-SHOP' }, { name: 'typeroll' }] }));
    const github = async () => listing;
    expect(await missingDependentRepositories({ repository_selection: 'selected' }, 'org', { login: 'owned-org' }, github)).toEqual([]);
    expect(listing).not.toHaveBeenCalled();
    await store.setDoc(paths.site('org', 'shop'), { name: 'Shop', git_repository: 'typeroll-shop' });
    await store.setDoc(`${paths.deploys('org', 'shop')}/d1`, { status: 'succeeded' });
    await store.setDoc(paths.site('org', 'blog'), { name: 'Blog', git_repository: 'typeroll-blog' });
    await store.setDoc(`${paths.deploys('org', 'blog')}/d1`, { status: 'succeeded' });
    expect(await missingDependentRepositories({ repository_selection: 'all' }, 'org', { login: 'owned-org' }, github)).toEqual([]);
    expect(listing).not.toHaveBeenCalled();
    expect(await missingDependentRepositories({ repository_selection: 'selected' }, 'org', { login: 'owned-org' }, github)).toEqual(['typeroll-blog']);
  });
});

describe('repository access guidance', () => {
  it('offers three modes, each with one line and the instruction for GitHub’s page', () => {
    const options = githubRepositoryAccessOptions();
    expect(options.map(option => option.mode)).toEqual(['placeholder', 'existing', 'all']);
    expect(options[0]).toMatchObject({ recommended: true, label: 'Create a placeholder repository', instruction: 'On GitHub, choose Only select repositories and select only typeroll.' });
    for (const option of options) {
      expect(option.summary.split(/(?<=\.)\s+/).length).toBeLessThanOrEqual(2);
      expect(option.instruction).toMatch(/^On GitHub, choose /);
    }
    // The account is not known before the installation: the person picks the owner on GitHub.
    const url = new URL(options[0].create_url!);
    expect(url.origin + url.pathname).toBe('https://github.com/new');
    expect(Object.fromEntries(url.searchParams)).toEqual({ name: 'typeroll', visibility: 'private', description: expect.any(String) });
    expect(options[0].create_instruction).toContain('Choose the account that will store your sites as owner');
  });

  it('fills in a known account, and only a valid login', () => {
    expect(new URL(placeholderRepositoryUrl('Owned-Org')).searchParams.get('owner')).toBe('Owned-Org');
    expect(new URL(placeholderRepositoryUrl('../evil')).searchParams.has('owner')).toBe(false);
    expect(githubRepositoryAccessOptions('Owned-Org')[0].create_instruction).toContain('Owned-Org as owner');
  });
});
