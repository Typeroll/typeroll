import { createHash } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { publishTree, ProviderError } from '../../lib/publishing/providers.mjs';

// AT-18: GitHub answered 422 validation_failed for a tree that reused blobs; a retry passed.
const PARENT = 'a'.repeat(40), OLD_TREE = 'b'.repeat(40), NEW_TREE = 'c'.repeat(40), COMMIT = 'd'.repeat(40);
const branchHead = (name = 'main') => ({ name, commit: { sha: PARENT, commit: { tree: { sha: OLD_TREE } } } });
const blob = (content: string) => createHash('sha1').update(`blob ${Buffer.byteLength(content)}\0`).update(content).digest('hex');
function fakeGithub(failures: number) {
  const trees: any[] = [];
  const github = vi.fn(async (route: string, options: any = {}): Promise<any> => {
    if (route.endsWith('/branches/main')) return branchHead();
    if (route.includes('/git/trees/' + OLD_TREE)) return { truncated: false, tree: [{ path: 'same.txt', mode: '100644', type: 'blob', sha: blob('same') }] };
    if (route.endsWith('/git/trees') && options.method === 'POST') {
      trees.push(options.body.tree);
      if (trees.length <= failures) throw new ProviderError('GitHub', 422, [], { reason: 'validation_failed', operation: 'POST /repos/:id/:id/git/trees' });
      return { sha: NEW_TREE };
    }
    if (route.endsWith('/git/commits') && options.method === 'POST') return { sha: COMMIT };
    if (route.endsWith('/git/refs/heads/main')) return {};
    throw new Error(`unexpected ${route}`);
  });
  return { github, trees };
}
const input = { owner: 'synthetic', repo: 'site', files: { 'same.txt': 'same', 'new.txt': 'new' }, message: 'Publish', retryDelays: [0, 0] };

it('retries a 422 tree creation and finally sends every file as content', async () => {
  const { github, trees } = fakeGithub(2);
  expect(await publishTree(github as any, input)).toEqual({ commit: COMMIT, changed: true, branch: 'main' });
  expect(trees).toHaveLength(3);
  expect(trees[0].find((entry: any) => entry.path === 'same.txt')).toMatchObject({ sha: blob('same') });
  expect(trees[2].every((entry: any) => 'content' in entry && !('sha' in entry))).toBe(true);
  // The ref is updated once and never forced.
  expect(github.mock.calls.filter(([route, options]) => route.endsWith('/git/refs/heads/main') && options?.method === 'PATCH')).toEqual([[expect.any(String), { method: 'PATCH', body: { sha: COMMIT, force: false } }]]);
});

it('stops after the bounded retries and keeps the provider error for the job', async () => {
  const { github, trees } = fakeGithub(5);
  await expect(publishTree(github as any, input)).rejects.toMatchObject({ status: 422, reason: 'validation_failed' });
  expect(trees).toHaveLength(3);
});

it('does not retry other refusals', async () => {
  const github = vi.fn(async (route: string, options: any = {}) => {
    if (route.endsWith('/branches/main')) return branchHead();
    if (route.includes('/git/trees/' + OLD_TREE)) return { truncated: false, tree: [] };
    if (route.endsWith('/git/trees') && options.method === 'POST') throw new ProviderError('GitHub', 403, []);
    throw new Error(`unexpected ${route}`);
  });
  await expect(publishTree(github as any, input)).rejects.toMatchObject({ status: 403 });
  expect(github.mock.calls.filter(([route]) => route.endsWith('/git/trees'))).toHaveLength(1);
});

it('stores large new files as blobs first, so the tree request carries only object ids for them', async () => {
  const big = 'x'.repeat(300 * 1024), same = 'y'.repeat(300 * 1024);
  const created: string[] = [], trees: any[] = [];
  const github = vi.fn(async (route: string, options: any = {}) => {
    if (route.endsWith('/branches/main')) return branchHead();
    if (route.includes('/git/trees/' + OLD_TREE)) return { truncated: false, tree: [{ path: 'unchanged.json', mode: '100644', type: 'blob', sha: blob(same) }] };
    if (route.endsWith('/git/blobs') && options.method === 'POST') { created.push(options.body.content); return { sha: blob(options.body.content) }; }
    if (route.endsWith('/git/trees') && options.method === 'POST') { trees.push(options.body.tree); return { sha: NEW_TREE }; }
    if (route.endsWith('/git/commits') && options.method === 'POST') return { sha: COMMIT };
    if (route.endsWith('/git/refs/heads/main')) return {};
    throw new Error(`unexpected ${route}`);
  });
  await publishTree(github as any, { owner: 'synthetic', repo: 'site', files: { 'publication.json': big, 'unchanged.json': same, 'small.json': '{}' }, message: 'Publish' });
  // Only the changed large file is uploaded; the unchanged one keeps its blob.
  expect(created).toEqual([big]);
  expect(trees[0]).toEqual([
    { path: 'publication.json', mode: '100644', type: 'blob', sha: blob(big) },
    { path: 'small.json', mode: '100644', type: 'blob', content: '{}' },
    { path: 'unchanged.json', mode: '100644', type: 'blob', sha: blob(same) },
  ]);
  expect(JSON.stringify(trees[0]).length).toBeLessThan(1000);
});

it('refuses a blob GitHub stored with different bytes', async () => {
  const github = vi.fn(async (route: string, options: any = {}) => {
    if (route.endsWith('/branches/main')) return branchHead();
    if (route.includes('/git/trees/' + OLD_TREE)) return { truncated: false, tree: [] };
    if (route.endsWith('/git/blobs')) return { sha: 'f'.repeat(40) };
    throw new Error(`unexpected ${route} ${options.method}`);
  });
  await expect(publishTree(github as any, { owner: 'synthetic', repo: 'site', files: { 'publication.json': 'z'.repeat(300 * 1024) }, message: 'Publish' })).rejects.toThrow('different blob');
});


it('loads the exact branch head and parent tree in one read without a ref or commit lookup', async () => {
  const { github } = fakeGithub(0), base = github.getMockImplementation()!;
  github.mockImplementation(async (route, options = {}) => {
    if (route.includes('/git/trees/' + OLD_TREE)) return { truncated: false, tree: [
      { path: 'same.txt', mode: '100644', type: 'blob', sha: blob('same') },
      { path: 'stale.txt', mode: '100644', type: 'blob', sha: blob('removed') },
    ] };
    return base(route, options);
  });
  await publishTree(github as any, input);
  expect(github.mock.calls).toHaveLength(5);
  expect(github.mock.calls[0]).toEqual(['/repos/synthetic/site/branches/main', { missing: true }]);
  expect(github.mock.calls[1][0]).toBe(`/repos/synthetic/site/git/trees/${OLD_TREE}?recursive=1`);
  expect(github.mock.calls.some(([route]) => route.includes('/git/ref/') || route.includes('/git/commits/'))).toBe(false);
  expect(github).toHaveBeenCalledWith('/repos/synthetic/site/git/commits', {
    method: 'POST', body: { message: 'Publish', tree: NEW_TREE, parents: [PARENT] },
  });
  const tree = github.mock.calls.find(([route]) => route.endsWith('/git/trees'))![1].body;
  expect(tree).not.toHaveProperty('base_tree');
  expect(tree.tree.map((entry: any) => entry.path)).toEqual(['new.txt', 'same.txt']);
});

it('does not create a commit or update the branch when the complete replacement tree is unchanged', async () => {
  const { github } = fakeGithub(0);
  const base = github.getMockImplementation()!;
  github.mockImplementation(async (route, options = {}) =>
    route.endsWith('/git/trees') && options.method === 'POST' ? { sha: OLD_TREE } : base(route, options));
  expect(await publishTree(github as any, { ...input, files: { 'same.txt': 'same' } })).toEqual({ commit: PARENT, changed: false, branch: 'main' });
  expect(github.mock.calls).toHaveLength(3);
  expect(github.mock.calls.filter(([route]) => route.endsWith('/branches/main'))).toHaveLength(1);
  expect(github.mock.calls.some(([route]) => route.endsWith('/git/commits') || route.includes('/git/refs'))).toBe(false);
});

it.each([
  undefined,
  {},
  { ...branchHead(), name: 'version-other' },
  { ...branchHead(), commit: { sha: 'parent', commit: { tree: { sha: OLD_TREE } } } },
  { ...branchHead(), commit: { sha: 'a'.repeat(39), commit: { tree: { sha: OLD_TREE } } } },
  { ...branchHead(), commit: { sha: 'g'.repeat(40), commit: { tree: { sha: OLD_TREE } } } },
  { ...branchHead(), commit: { sha: [PARENT], commit: { tree: { sha: OLD_TREE } } } },
  { ...branchHead(), commit: { sha: PARENT, tree: { sha: OLD_TREE } } },
  { ...branchHead(), commit: { sha: PARENT, commit: { tree: { sha: 'old-tree' } } } },
  { ...branchHead(), commit: { sha: PARENT, commit: { tree: { sha: [OLD_TREE] } } } },
])('rejects malformed or wrong-branch identity before any mutation or fallback: %#', async response => {
  const github = vi.fn(async () => response);
  await expect(publishTree(github as any, input)).rejects.toThrow('invalid publication branch identity');
  expect(github.mock.calls).toEqual([['/repos/synthetic/site/branches/main', { missing: true }]]);
});

it('refuses an absent main branch without creating any publication objects', async () => {
  const github = vi.fn(async () => null);
  await expect(publishTree(github as any, input)).rejects.toThrow('main branch must be initialized');
  expect(github.mock.calls).toEqual([['/repos/synthetic/site/branches/main', { missing: true }]]);
});

it('creates an absent version branch from the validated main head and keeps that exact parent', async () => {
  const { github } = fakeGithub(0), base = github.getMockImplementation()!;
  github.mockImplementation(async (route, options = {}) => {
    if (route.endsWith('/branches/version-blue')) return null;
    if (route.endsWith('/git/refs')) return {};
    if (route.endsWith('/git/refs/heads/version-blue')) return {};
    return base(route, options);
  });
  expect(await publishTree(github as any, { ...input, branch: 'version-blue' })).toEqual({ commit: COMMIT, changed: true, branch: 'version-blue' });
  expect(github.mock.calls.slice(0, 3)).toEqual([
    ['/repos/synthetic/site/branches/version-blue', { missing: true }],
    ['/repos/synthetic/site/branches/main', { missing: true }],
    ['/repos/synthetic/site/git/refs', { method: 'POST', body: { ref: 'refs/heads/version-blue', sha: PARENT } }],
  ]);
  expect(github).toHaveBeenCalledWith('/repos/synthetic/site/git/commits', { method: 'POST', body: { message: 'Publish', tree: NEW_TREE, parents: [PARENT] } });
  expect(github).toHaveBeenCalledWith('/repos/synthetic/site/git/refs/heads/version-blue', { method: 'PATCH', body: { sha: COMMIT, force: false } });
});

it.each([null, { ...branchHead(), name: 'version-blue' }, { ...branchHead(), commit: { sha: 'bad' } }])(
  'refuses a missing or unbound main fallback before version creation: %#', async response => {
    const github = vi.fn(async (route: string) => route.endsWith('/branches/version-blue') ? null : response);
    await expect(publishTree(github as any, { ...input, branch: 'version-blue' })).rejects.toThrow();
    expect(github.mock.calls).toEqual([
      ['/repos/synthetic/site/branches/version-blue', { missing: true }],
      ['/repos/synthetic/site/branches/main', { missing: true }],
    ]);
  },
);

it('fails closed when another writer creates a missing version branch first', async () => {
  const conflict = new ProviderError('GitHub', 422, [], { reason: 'reference_exists' });
  const github = vi.fn(async (route: string) => {
    if (route.endsWith('/branches/version-blue')) return null;
    if (route.endsWith('/branches/main')) return branchHead();
    if (route.endsWith('/git/refs')) throw conflict;
    throw Error('unexpected later operation');
  });
  await expect(publishTree(github as any, { ...input, branch: 'version-blue' })).rejects.toBe(conflict);
  expect(github.mock.calls).toHaveLength(3);
});

it('binds the commit to the observed head and never forces or retries a concurrent branch update', async () => {
  const { github } = fakeGithub(0), base = github.getMockImplementation()!;
  const conflict = new ProviderError('GitHub', 422, [], { reason: 'non_fast_forward' });
  let advanced = false;
  github.mockImplementation(async (route, options = {}) => {
    if (route.endsWith('/git/commits') && options.method === 'POST') {
      expect(options.body.parents).toEqual([PARENT]);
      advanced = true;
    }
    if (route.endsWith('/git/refs/heads/main') && options.method === 'PATCH') {
      expect(advanced).toBe(true);
      expect(options.body).toEqual({ sha: COMMIT, force: false });
      throw conflict;
    }
    return base(route, options);
  });
  await expect(publishTree(github as any, input)).rejects.toBe(conflict);
  expect(github.mock.calls).toHaveLength(5);
  expect(github.mock.calls.filter(([route]) => route.endsWith('/branches/main'))).toHaveLength(1);
  expect(github.mock.calls.filter(([route, options]) => options?.method === 'PATCH')).toHaveLength(1);
});
