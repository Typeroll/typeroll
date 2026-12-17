import { createHash } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { publishTree, ProviderError, PublicationFileTooLargeError, MAX_GITHUB_FILE_BYTES } from '../../lib/publishing/providers.mjs';
import { MAX_LARGE_SOURCE_FILES } from '../../lib/builds/contract.mjs';

type Entry = { mode: string; type: string; sha: string };
const sha1 = (...parts: (string | Buffer)[]) => parts.reduce((hash, part) => hash.update(part), createHash('sha1')).digest('hex');
const blob = (content: string) => sha1(`blob ${Buffer.byteLength(content)}\0`, content);

/**
 * A content-addressed GitHub Git database, written independently of the
 * publisher: trees are hashed here, base_tree and null ids follow GitHub's
 * documented create-tree semantics, and an id it does not hold is refused (422).
 * `treeOf(files)` is the tree a full listing without base_tree (the publisher
 * before Core 0.3.134) produced for the same files.
 */
function gitHub({ files = { 'README.md': '# Site\n' } as Record<string, string>, branch = 'main', truncateRecursive = false, truncate = new Set<string>(),
  treeFailures = 0, failure = () => new ProviderError('GitHub', 422, [], { reason: 'validation_failed', operation: 'POST /repos/:id/:id/git/trees' }) as Error,
  deletesTrees = true } = {}) {
  const objects = new Map<string, { kind: 'blob'; content: string } | { kind: 'tree'; entries: Map<string, Entry> }>();
  const putBlob = (content: string) => { const sha = blob(content); objects.set(sha, { kind: 'blob', content }); return sha; };
  const putTree = (entries: Map<string, Entry>) => {
    const sorted = [...entries].map(([name, entry]) => ({ key: Buffer.from(entry.type === 'tree' ? `${name}/` : name), name, entry }))
      .sort((a, b) => Buffer.compare(a.key, b.key));
    const body = Buffer.concat(sorted.flatMap(({ name, entry }) => [Buffer.from(`${entry.mode.replace(/^0/, '')} ${name}\0`), Buffer.from(entry.sha, 'hex')]));
    const sha = sha1(`tree ${body.length}\0`, body);
    objects.set(sha, { kind: 'tree', entries: new Map(entries) });
    return sha;
  };
  const treeOf = (source: Record<string, string>): string => {
    const here = new Map<string, Entry>(), nested = new Map<string, Record<string, string>>();
    for (const [path, content] of Object.entries(source)) {
      const [head, ...rest] = path.split('/');
      if (rest.length) { if (!nested.has(head)) nested.set(head, {}); nested.get(head)![rest.join('/')] = content; }
      else here.set(head, { mode: '100644', type: 'blob', sha: putBlob(content) });
    }
    for (const [name, inner] of nested) here.set(name, { mode: '040000', type: 'tree', sha: treeOf(inner) });
    return putTree(here);
  };
  const tree = (sha: string) => { const object = objects.get(sha); if (object?.kind !== 'tree') throw new ProviderError('GitHub', 404, []); return object.entries; };
  const list = (sha: string, prefix = ''): any[] => [...tree(sha)].flatMap(([name, entry]) => [
    { path: prefix + name, ...entry, url: `https://api.github.invalid/${entry.sha}` },
    ...(entry.type === 'tree' ? list(entry.sha, `${prefix}${name}/`) : []),
  ]);
  const commits = new Map<string, string>();
  const refs = new Map<string, string>();
  const initialTree = treeOf(files), initial = sha1('commit', initialTree);
  commits.set(initial, initialTree); refs.set(branch, initial);
  const requests: { route: string; method: string; body?: any; bytes: number }[] = [];
  let inFlight = 0, maxInFlight = 0, treeCreations = 0;
  const api = vi.fn(async (route: string, options: any = {}): Promise<any> => {
    const method = options.method ?? 'GET';
    requests.push({ route, method, body: options.body, bytes: options.body === undefined ? 0 : JSON.stringify(options.body).length });
    inFlight++; maxInFlight = Math.max(maxInFlight, inFlight);
    try {
      await new Promise(resolve => setTimeout(resolve, 0));
      const endpoint = route.replace(/^\/repos\/synthetic\/site/, '');
      if (endpoint.startsWith('/branches/')) {
        const name = endpoint.slice(10), head = refs.get(name);
        return head ? { name, commit: { sha: head, commit: { tree: { sha: commits.get(head) } } } } : options.missing ? null : Promise.reject(new ProviderError('GitHub', 404, []));
      }
      if (endpoint.startsWith('/git/trees/') && method === 'GET') {
        const [sha, query] = endpoint.slice(11).split('?');
        if (query === 'recursive=1') return truncateRecursive ? { sha, truncated: true, tree: list(sha).slice(0, 2) } : { sha, truncated: false, tree: list(sha) };
        const entries = [...tree(sha)].map(([name, entry]) => ({ path: name, ...entry }));
        return truncate.has(sha) ? { sha, truncated: true, tree: entries.slice(0, 1) } : { sha, truncated: false, tree: entries };
      }
      if (endpoint === '/git/blobs' && method === 'POST') return { sha: putBlob(options.body.content) };
      if (endpoint === '/git/trees' && method === 'POST') {
        if (++treeCreations <= treeFailures) throw failure();
        const { base_tree: base, tree: items } = options.body;
        if (base !== undefined && !objects.has(base)) throw new ProviderError('GitHub', 422, [], { reason: 'invalid_reference' });
        const entries = new Map(base === undefined ? [] : tree(base));
        for (const item of items) {
          // This publisher writes one directory per request.
          if (item.path.includes('/')) throw new Error('nested tree path');
          if (item.sha === null) { if (item.type === 'tree' && !deletesTrees) continue; entries.delete(item.path); continue; }
          const sha = 'content' in item ? putBlob(item.content) : item.sha;
          if (!objects.has(sha)) throw new ProviderError('GitHub', 422, [], { reason: 'invalid_reference' });
          entries.set(item.path, { mode: item.mode, type: item.type, sha });
        }
        return { sha: putTree(entries) };
      }
      if (endpoint === '/git/commits' && method === 'POST') {
        const sha = sha1('commit', options.body.tree, options.body.parents.join(), options.body.message);
        commits.set(sha, options.body.tree);
        return { sha };
      }
      if (endpoint === '/git/refs' && method === 'POST') { refs.set(options.body.ref.replace('refs/heads/', ''), options.body.sha); return {}; }
      if (endpoint.startsWith('/git/refs/heads/') && method === 'PATCH') {
        expect(options.body.force).toBe(false);
        refs.set(endpoint.slice(16), options.body.sha); return {};
      }
      throw new Error(`unexpected ${method} ${route}`);
    } finally { inFlight--; }
  });
  const headTree = (name = 'main') => commits.get(refs.get(name)!)!;
  const setHead = (treeSha: string) => { const sha = sha1('commit', treeSha, 'manual'); commits.set(sha, treeSha); refs.set('main', sha); };
  const writes = () => requests.filter(request => request.method !== 'GET');
  const treeWrites = () => requests.filter(request => request.method === 'POST' && request.route.endsWith('/git/trees'));
  return { api, requests, treeOf, headTree, setHead, refs, writes, treeWrites, maxInFlight: () => maxInFlight, putTree, tree };
}

const options = { owner: 'synthetic', repo: 'site', message: 'Publish', retryDelays: [0, 0], writeIntervalMs: 0 };
const template = Object.fromEntries(Array.from({ length: 40 }, (_, index) => [`src/${['lib', 'pages', 'components', 'styles'][index % 4]}/file-${index}.mjs`, `export const value = ${index};\n`]));
const largeSite = (pages: number, edit = -1) => ({
  ...template, 'package.json': '{"name":"site"}\n',
  ...Object.fromEntries(Array.from({ length: pages }, (_, index) => [`content/pages/page-${String(index).padStart(5, '0')}.json`, `{"id":"page-${index}","title":"Page ${index}${index === edit ? ' edited' : ''}"}\n`])),
  'publication.json': `{"pages":${pages},"edit":${edit}}\n`,
});

it('publishes an unchanged small site without a single write and the same tree as before', async () => {
  const files = { 'index.html': '<h1>Site</h1>', 'nested/page.json': '{}' };
  const github = gitHub({ files });
  expect(await publishTree(github.api as any, { ...options, files })).toEqual({ commit: github.refs.get('main'), changed: false, branch: 'main' });
  expect(github.requests).toEqual([{ route: '/repos/synthetic/site/branches/main', method: 'GET', body: undefined, bytes: 0 }]);
});

it('produces exactly the tree the full replacement listing produced for an existing small site', async () => {
  const github = gitHub({ files: { 'index.html': 'old', 'stale.txt': 'removed', 'gone/deep/file.txt': 'removed', 'keep/a.txt': 'a' } });
  const files = { 'index.html': '<h1>New</h1>', 'keep/a.txt': 'a', 'keep/b.txt': 'b', 'new/dir/file.json': '{}' };
  const result = await publishTree(github.api as any, { ...options, files });
  expect(result.changed).toBe(true);
  expect(github.headTree()).toBe(github.treeOf(files));
  // The unchanged blob and the unchanged-content directory entries are not resent.
  expect(JSON.stringify(github.treeWrites().map(request => request.body))).not.toContain('"a"');
  // Publishing the same files again is a no-op that reuses the commit.
  expect(await publishTree(github.api as any, { ...options, files })).toEqual({ commit: result.commit, changed: false, branch: 'main' });
});

it('removes files of other modes and a directory replaced by a file, and keeps the exact tree', async () => {
  const github = gitHub({ files: { 'a/b.txt': 'b', 'x.txt': 'x' } });
  // A file someone added by hand, executable, beside the generated ones.
  const root = new Map(github.tree(github.headTree()));
  root.set('tool.sh', { mode: '100755', type: 'blob', sha: blob('x') });
  github.setHead(github.putTree(root));
  const files = { 'a': 'now a file', 'x.txt': 'x' };
  await publishTree(github.api as any, { ...options, files });
  expect(github.headTree()).toBe(github.treeOf(files));
  expect(github.treeWrites()).toHaveLength(1);
});

it('falls back to a full listing when GitHub keeps a directory the update deleted, and verifies the tree id', async () => {
  const github = gitHub({ files: { 'keep.txt': 'k', 'old/file.txt': 'o' }, deletesTrees: false });
  const files = { 'keep.txt': 'k', 'new.txt': 'n' };
  await publishTree(github.api as any, { ...options, files });
  expect(github.headTree()).toBe(github.treeOf(files));
  const [update, full] = github.treeWrites();
  expect(update.body.base_tree).toBeDefined();
  expect(full.body).not.toHaveProperty('base_tree');
  expect(full.body.tree.map((entry: any) => entry.path)).toEqual(['keep.txt', 'new.txt']);
});

it('updates one page of a 20,000-page site with a handful of small requests', async () => {
  const github = gitHub({ files: largeSite(20_000) });
  const files = largeSite(20_000, 1234);
  await publishTree(github.api as any, { ...options, files });
  expect(github.headTree()).toBe(github.treeOf(files));
  // branch, recursive listing, three directory updates (content/pages, content, root), commit, ref.
  expect(github.requests.map(request => `${request.method} ${request.route.replace('/repos/synthetic/site', '').replace(/[a-f0-9]{40}/, ':sha')}`)).toEqual([
    'GET /branches/main', 'GET /git/trees/:sha?recursive=1', 'POST /git/trees', 'POST /git/trees', 'POST /git/trees', 'POST /git/commits', 'PATCH /git/refs/heads/main',
  ]);
  for (const request of github.writes()) expect(request.bytes).toBeLessThan(1000);
  expect(github.treeWrites()[0].body.tree).toEqual([{ path: 'page-01234.json', mode: '100644', type: 'blob', content: (files as Record<string, string>)['content/pages/page-01234.json'] }]);
});

it('reads only the changed directories when GitHub truncates the recursive listing', async () => {
  const github = gitHub({ files: largeSite(3_000), truncateRecursive: true });
  const files = largeSite(3_000, 7);
  await publishTree(github.api as any, { ...options, files });
  expect(github.headTree()).toBe(github.treeOf(files));
  const reads = github.requests.filter(request => request.method === 'GET' && request.route.includes('/git/trees/'));
  // The truncated recursive read, then root, content and content/pages: never src/ or its subdirectories.
  expect(reads).toHaveLength(4);
  expect(github.treeWrites()).toHaveLength(3);
});

it('lists a directory in full when even its own listing is truncated', async () => {
  const before = largeSite(50);
  const seed = gitHub({ files: before });
  const pages = seed.tree(seed.tree(seed.tree(seed.headTree()).get('content')!.sha).get('pages')!.sha);
  const pagesSha = seed.putTree(pages);
  const github = gitHub({ files: before, truncateRecursive: true, truncate: new Set([pagesSha]) });
  const files = largeSite(50, 3);
  await publishTree(github.api as any, { ...options, files });
  expect(github.headTree()).toBe(github.treeOf(files));
  const listed = github.treeWrites().find(request => request.body.tree.length === 50)!;
  expect(listed.body).not.toHaveProperty('base_tree');
});

it('pushes a first publication of 20,000 files in bounded requests', async () => {
  const github = gitHub();
  const files = largeSite(20_000);
  await publishTree(github.api as any, { ...options, files });
  expect(github.headTree()).toBe(github.treeOf(files));
  const trees = github.treeWrites();
  // content/pages takes ten chained requests of 2,000 entries; each other directory one.
  expect(trees.filter(request => request.body.tree.some((entry: any) => entry.path.startsWith('page-')))).toHaveLength(10);
  for (const request of trees) { expect(request.body.tree.length).toBeLessThanOrEqual(2000); expect(request.bytes).toBeLessThan(5 * 1024 * 1024); }
  expect(github.requests.length).toBeLessThan(25);
  expect(github.maxInFlight()).toBeLessThanOrEqual(4);
});

it('bounds a tree request by inline content size and stores large files as blobs in bounded parallel batches', async () => {
  const github = gitHub();
  const big = (index: number) => `${index}`.padEnd(300 * 1024, 'x');
  const files = {
    ...Object.fromEntries(Array.from({ length: 12 }, (_, index) => [`media/large-${index}.json`, big(index)])),
    ...Object.fromEntries(Array.from({ length: 100 }, (_, index) => [`pages/page-${index}.html`, `${index}`.padEnd(200 * 1024, 'y')])),
  };
  await publishTree(github.api as any, { ...options, files });
  expect(github.headTree()).toBe(github.treeOf(files));
  const blobs = github.requests.filter(request => request.route.endsWith('/git/blobs'));
  expect(blobs).toHaveLength(12);
  expect(github.maxInFlight()).toBeLessThanOrEqual(4);
  const pages = github.treeWrites().filter(request => request.body.tree.some((entry: any) => entry.path.startsWith('page-')));
  expect(pages.length).toBeGreaterThanOrEqual(5);
  for (const request of pages) expect(request.bytes).toBeLessThan(4.5 * 1024 * 1024);
  expect(pages.slice(1).every(request => request.body.base_tree)).toBe(true);
  const media = github.treeWrites().find(request => request.body.tree.some((entry: any) => entry.path.startsWith('large-')))!;
  expect(media.body.tree.every((entry: any) => entry.sha && !('content' in entry))).toBe(true);
});

it('uploads only changed large files and keeps the blob of an unchanged one', async () => {
  const same = 'y'.repeat(300 * 1024), big = 'x'.repeat(300 * 1024);
  const github = gitHub({ files: { 'unchanged.json': same, 'publication.json': 'old' } });
  await publishTree(github.api as any, { ...options, files: { 'publication.json': big, 'unchanged.json': same, 'small.json': '{}' } });
  expect(github.requests.filter(request => request.route.endsWith('/git/blobs')).map(request => request.body.content)).toEqual([big]);
  expect(github.treeWrites()[0].body.tree).toEqual([
    { path: 'publication.json', mode: '100644', type: 'blob', sha: blob(big) },
    { path: 'small.json', mode: '100644', type: 'blob', content: '{}' },
  ]);
});

it('refuses a blob GitHub stored with different bytes', async () => {
  const github = gitHub();
  const base = github.api.getMockImplementation()!;
  github.api.mockImplementation(async (route, init = {}) => route.endsWith('/git/blobs') ? { sha: 'f'.repeat(40) } : base(route, init));
  await expect(publishTree(github.api as any, { ...options, files: { 'publication.json': 'z'.repeat(300 * 1024) } })).rejects.toThrow('different blob');
  expect(github.requests.some(request => request.route.endsWith('/git/trees') && request.method === 'POST')).toBe(false);
});

it('refuses a tree GitHub stored with different entries before any commit', async () => {
  const github = gitHub();
  const base = github.api.getMockImplementation()!;
  github.api.mockImplementation(async (route, init: any = {}) => route.endsWith('/git/trees') && init.method === 'POST' ? { sha: 'f'.repeat(40) } : base(route, init));
  await expect(publishTree(github.api as any, { ...options, files: { 'index.html': 'new' } })).rejects.toThrow('different tree');
  expect(github.requests.some(request => request.route.endsWith('/git/commits'))).toBe(false);
});

it('names a file GitHub cannot store before reading or writing anything', async () => {
  const github = gitHub();
  const error = await publishTree(github.api as any, { ...options, files: { 'small.json': '{}', 'content/huge.json': 'x'.repeat(MAX_GITHUB_FILE_BYTES + 1) } }).catch(error => error);
  expect(error).toBeInstanceOf(PublicationFileTooLargeError);
  expect(error).toMatchObject({ code: 'build_source_file_too_large', status: 409, file: 'content/huge.json', bytes: MAX_GITHUB_FILE_BYTES + 1, details: { file: 'content/huge.json' } });
  expect(error.message).toContain('content/huge.json');
  expect(github.requests).toHaveLength(0);
});

it('accepts sources up to the current-engine file limit and honours a lower limit', async () => {
  const github = gitHub();
  const tooMany = Object.fromEntries(Array.from({ length: MAX_LARGE_SOURCE_FILES + 1 }, (_, index) => [`f/${index}`, '']));
  await expect(publishTree(github.api as any, { ...options, files: tooMany })).rejects.toThrow('Invalid publication file count');
  await expect(publishTree(github.api as any, { ...options, files: tooMany, maxFiles: Infinity })).rejects.toThrow('Invalid publication file count');
  const legacy = Object.fromEntries(Array.from({ length: 10_001 }, (_, index) => [`f/${index}`, '']));
  await expect(publishTree(github.api as any, { ...options, files: legacy, maxFiles: 10_000 })).rejects.toThrow('Invalid publication file count');
  expect(github.requests).toHaveLength(0);
  await publishTree(github.api as any, { ...options, files: legacy });
  expect(github.headTree()).toBe(github.treeOf(legacy));
});

it('refuses a path that is both a file and a directory before any request', async () => {
  const github = gitHub();
  await expect(publishTree(github.api as any, { ...options, files: { 'a': 'file', 'a/b': 'nested' } })).rejects.toThrow('Invalid publication file');
  expect(github.requests).toHaveLength(0);
});

it('spaces writes only when a push is large enough to reach GitHub\'s per-minute limit', async () => {
  vi.useFakeTimers();
  try {
    const github = gitHub();
    const files = Object.fromEntries(Array.from({ length: 70 }, (_, index) => [`dir-${index}/file.txt`, `${index}`]));
    const pending = publishTree(github.api as any, { ...options, files, writeIntervalMs: 1000 });
    await vi.advanceTimersByTimeAsync(30_000);
    // 70 directories, the root, the commit: one write a second.
    expect(github.writes().length).toBeLessThanOrEqual(31);
    await vi.advanceTimersByTimeAsync(60_000);
    expect((await pending).changed).toBe(true);
    expect(github.headTree()).toBe(github.treeOf(files));
  } finally { vi.useRealTimers(); }
});

// AT-18: GitHub answered 422 validation_failed for a tree that reused blobs; a retry passed.
it('retries a 422 tree update and finally lists the directory with every file as content', async () => {
  const github = gitHub({ files: { 'same.txt': 'same' }, treeFailures: 2 });
  const files = { 'same.txt': 'same', 'new.txt': 'new' };
  expect((await publishTree(github.api as any, { ...options, files })).changed).toBe(true);
  const trees = github.treeWrites();
  expect(trees).toHaveLength(3);
  expect(trees[0].body).toEqual({ base_tree: expect.any(String), tree: [{ path: 'new.txt', mode: '100644', type: 'blob', content: 'new' }] });
  expect(trees[2].body).not.toHaveProperty('base_tree');
  expect(trees[2].body.tree.every((entry: any) => 'content' in entry && !('sha' in entry))).toBe(true);
  expect(github.headTree()).toBe(github.treeOf(files));
  // The ref is updated once and never forced.
  expect(github.requests.filter(request => request.method === 'PATCH')).toHaveLength(1);
});

it('stops after the bounded retries and keeps the provider error for the job', async () => {
  const github = gitHub({ files: { 'same.txt': 'same' }, treeFailures: 5 });
  await expect(publishTree(github.api as any, { ...options, files: { 'same.txt': 'same', 'new.txt': 'new' } })).rejects.toMatchObject({ status: 422, reason: 'validation_failed' });
  expect(github.treeWrites()).toHaveLength(3);
  expect(github.requests.some(request => request.route.endsWith('/git/commits'))).toBe(false);
});

it('retries a temporary GitHub failure of a content-addressed write', async () => {
  const github = gitHub({ treeFailures: 1, failure: () => new ProviderError('GitHub', 502, []) });
  await publishTree(github.api as any, { ...options, files: { 'dir/new.txt': 'new' } });
  expect(github.treeWrites()).toHaveLength(3);
  expect(github.headTree()).toBe(github.treeOf({ 'dir/new.txt': 'new' }));
});

it('does not retry other refusals', async () => {
  const github = gitHub({ treeFailures: 9, failure: () => new ProviderError('GitHub', 403, []) });
  await expect(publishTree(github.api as any, { ...options, files: { 'new.txt': 'new' } })).rejects.toMatchObject({ status: 403 });
  expect(github.treeWrites()).toHaveLength(1);
});

it('does not retry a rate-limited write; the publication retries it later', async () => {
  const github = gitHub({ treeFailures: 9, failure: () => new ProviderError('GitHub', 403, [], { rateLimited: true, retryAfter: 60 }) });
  await expect(publishTree(github.api as any, { ...options, files: { 'new.txt': 'new' } })).rejects.toMatchObject({ status: 403, rateLimited: true });
  expect(github.treeWrites()).toHaveLength(1);
});

it('loads the exact branch head and parent tree in one read without a ref or commit lookup', async () => {
  const github = gitHub({ files: { 'same.txt': 'same', 'stale.txt': 'removed' } });
  const parent = github.refs.get('main');
  await publishTree(github.api as any, { ...options, files: { 'same.txt': 'same', 'new.txt': 'new' } });
  expect(github.requests).toHaveLength(5);
  expect(github.api.mock.calls[0]).toEqual(['/repos/synthetic/site/branches/main', { missing: true }]);
  expect(github.api.mock.calls[1][0]).toMatch(/^\/repos\/synthetic\/site\/git\/trees\/[a-f0-9]{40}\?recursive=1$/);
  expect(github.requests.some(request => request.route.includes('/git/ref/') || request.route.includes('/git/commits/'))).toBe(false);
  expect(github.api).toHaveBeenCalledWith('/repos/synthetic/site/git/commits', {
    method: 'POST', body: { message: 'Publish', tree: github.treeOf({ 'same.txt': 'same', 'new.txt': 'new' }), parents: [parent] },
  });
  expect(github.treeWrites()[0].body.tree).toEqual([
    { path: 'new.txt', mode: '100644', type: 'blob', content: 'new' },
    { path: 'stale.txt', mode: '100644', type: 'blob', sha: null },
  ]);
});

const PARENT = 'a'.repeat(40), OLD_TREE = 'b'.repeat(40);
const branchHead = (name = 'main') => ({ name, commit: { sha: PARENT, commit: { tree: { sha: OLD_TREE } } } });
const input = { ...options, files: { 'same.txt': 'same', 'new.txt': 'new' } };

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
  const github = gitHub({ files: { 'same.txt': 'same' } });
  const parent = github.refs.get('main');
  const result = await publishTree(github.api as any, { ...input, branch: 'version-blue' });
  expect(result).toEqual({ commit: github.refs.get('version-blue'), changed: true, branch: 'version-blue' });
  expect(github.api.mock.calls.slice(0, 3)).toEqual([
    ['/repos/synthetic/site/branches/version-blue', { missing: true }],
    ['/repos/synthetic/site/branches/main', { missing: true }],
    ['/repos/synthetic/site/git/refs', { method: 'POST', body: { ref: 'refs/heads/version-blue', sha: parent } }],
  ]);
  expect(github.api).toHaveBeenCalledWith('/repos/synthetic/site/git/commits', { method: 'POST', body: { message: 'Publish', tree: github.treeOf(input.files), parents: [parent] } });
  expect(github.api).toHaveBeenCalledWith('/repos/synthetic/site/git/refs/heads/version-blue', { method: 'PATCH', body: { sha: result.commit, force: false } });
  expect(github.refs.get('main')).toBe(parent);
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
  const github = gitHub({ files: { 'same.txt': 'same' } });
  const parent = github.refs.get('main'), base = github.api.getMockImplementation()!;
  const conflict = new ProviderError('GitHub', 422, [], { reason: 'non_fast_forward' });
  let advanced = false;
  github.api.mockImplementation(async (route, init: any = {}) => {
    if (route.endsWith('/git/commits') && init.method === 'POST') {
      expect(init.body.parents).toEqual([parent]);
      advanced = true;
    }
    if (route.endsWith('/git/refs/heads/main') && init.method === 'PATCH') {
      expect(advanced).toBe(true);
      expect(init.body).toEqual({ sha: expect.stringMatching(/^[a-f0-9]{40}$/), force: false });
      throw conflict;
    }
    return base(route, init);
  });
  await expect(publishTree(github.api as any, input)).rejects.toBe(conflict);
  expect(github.api.mock.calls).toHaveLength(5);
  expect(github.api.mock.calls.filter(([route]) => route.endsWith('/branches/main'))).toHaveLength(1);
  expect(github.api.mock.calls.filter(([, init]) => init?.method === 'PATCH')).toHaveLength(1);
});
