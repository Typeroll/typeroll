import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  digest, createProviderClient, assertInstallation, publishTree, pagesProjectBody,
  assertPagesProject, matchingDeployment, findPublicationDeployment, setPagesBuildMediaAccess, setPagesNodeVersion, assertSuccessfulStaticDeployment,
  clearPagesBuildMediaAccess, setPagesBuildCommand, isPagesBuildCommand, PAGES_BUILD_COMMAND, LEGACY_PAGES_BUILD_COMMAND,
} from './lib/customer-publishing.mjs';
import {
  buildPublishingProbePlan, probePublicationFiles, prepareProbeDirectory,
  observeProbeDeployment, ensureProbeResources, runPublishingProbe,
} from './lib/customer-publishing-probe.mjs';

const config = {
  github_owner: 'synthetic-agency', cloudflare_account_id: 'a'.repeat(32),
  github_app_id: '12', github_installation_id: '34', prefix: 'tr-probe-synthetic', media_bucket: 'synthetic-media',
};
const plan = buildPublishingProbePlan(config);

test('probe plans bind exact resources and reject credentials or unsafe identities', () => {
  assert.equal(plan.repositories.length, 3);
  assert.deepEqual(plan.repositories, ['tr-probe-synthetic-01', 'tr-probe-synthetic-02', 'tr-probe-synthetic-03']);
  assert.deepEqual(plan.branches, ['main', 'version-next']);
  assert.equal(buildPublishingProbePlan({ ...config }).fingerprint, plan.fingerprint);
  assert.notEqual(buildPublishingProbePlan({ ...config, media_bucket: 'different-media' }).fingerprint, plan.fingerprint);
  assert.throws(() => buildPublishingProbePlan({ ...config, token: 'never-export' }), /Unexpected/);
  for (const mutation of [{ prefix: 'customer-production' }, { github_owner: '../other' }, { media_bucket: 'bad/bucket' }, { cloudflare_account_id: '' }]) {
    assert.throws(() => buildPublishingProbePlan({ ...config, ...mutation }), /Invalid/);
  }
});

test('installation preflight requires reusable organization access, not a personal token', () => {
  const installation = {
    id: 34, app_id: 12, account: { login: 'synthetic-agency', type: 'Organization' },
    repository_selection: 'all', suspended_at: null, permissions: { administration: 'write', contents: 'write' },
  };
  const expected = { appId: '12', installationId: '34', owner: 'synthetic-agency' };
  assert.doesNotThrow(() => assertInstallation(installation, expected));
  // "Only select repositories" is usable: GitHub adds the repositories the App creates to the selection.
  assert.doesNotThrow(() => assertInstallation({ ...installation, repository_selection: 'selected' }, expected));
  for (const mutation of [
    { repository_selection: undefined }, { repository_selection: 'none' }, { suspended_at: '2026-01-01' }, { app_id: 99 },
    { account: { login: 'other-agency', type: 'Organization' } }, { permissions: { contents: 'read' } },
  ]) assert.throws(() => assertInstallation({ ...installation, ...mutation }, expected), /GitHub App/);
});

test('provider errors never surface reflected secrets and redirects cannot carry credentials elsewhere', async () => {
  const secret = 'synthetic-credential-must-not-escape';
  const github = createProviderClient('GitHub', secret, async (url, request) => {
    assert.equal(url, 'https://api.github.com/test');
    assert.equal(request.redirect, 'manual');
    assert.equal(request.headers.Authorization, `Bearer ${secret}`);
    assert.equal(request.headers['User-Agent'], 'Typeroll', 'GitHub refuses requests without a User-Agent');
    return new Response(JSON.stringify({ message: secret }), { status: 403 });
  });
  // A redirect is refused, never followed with the credential.
  const redirected = createProviderClient('GitHub', secret, async () => new Response(null, { status: 307, headers: { Location: 'https://elsewhere.example/' } }));
  await assert.rejects(redirected('/test'), (error) => !error.message.includes(secret) && !error.message.includes('elsewhere'));
  await assert.rejects(github('/test'), (error) => !error.message.includes(secret) && error.status === 403);
  await assert.rejects(github('//elsewhere'), /Invalid provider route/);
  const cloudflare = createProviderClient('Cloudflare', secret, async () => new Response(JSON.stringify({ success: false, errors: [{ message: secret }] })));
  await assert.rejects(cloudflare('/test'), (error) => !error.message.includes(secret));
});

async function localGitApi(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tr-git-publication-test-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const git = (args, input) => execFileSync('git', args, {
    cwd: dir, encoding: 'utf8', input,
    env: { ...process.env, GIT_AUTHOR_NAME: 'Synthetic Test', GIT_AUTHOR_EMAIL: 'test@example.invalid', GIT_COMMITTER_NAME: 'Synthetic Test', GIT_COMMITTER_EMAIL: 'test@example.invalid' },
    stdio: ['pipe', 'pipe', 'pipe'],
  }).trim();
  git(['init', '-b', 'main']);
  git(['commit', '--allow-empty', '-m', 'Initialize synthetic repository']);
  const requests = [];
  const api = async (route, options = {}) => {
    requests.push({ route, ...options });
    const endpoint = route.replace(/^\/repos\/synthetic-agency\/generated-site/, '');
    if (endpoint.startsWith('/branches/')) {
      const name = endpoint.slice('/branches/'.length);
      let sha;
      try { sha = git(['rev-parse', '--verify', `refs/heads/${name}`]); }
      catch { if (options.missing) return null; throw new Error('Missing ref'); }
      return { name, commit: { sha, commit: { tree: { sha: git(['rev-parse', `${sha}^{tree}`]) } } } };
    }
    const listTree = (sha, recursive) => git(['ls-tree', ...(recursive ? ['-r', '-t'] : []), sha]).split('\n').filter(Boolean).map(line => {
      const [meta, name] = line.split('\t');
      const [mode, type, blob] = meta.split(' ');
      return { path: name, mode, type, sha: blob };
    });
    if (endpoint.startsWith('/git/trees/')) {
      const [sha, query] = endpoint.slice(11).split('?');
      return { sha, truncated: false, tree: listTree(sha, query === 'recursive=1') };
    }
    if (endpoint === '/git/blobs') return { sha: git(['hash-object', '-w', '--stdin'], options.body.content) };
    if (endpoint === '/git/trees') {
      // Construct real Git objects, independently of the publisher's tree hashing,
      // with GitHub's create-tree semantics: base_tree entries, overridden by name, null ids deleted.
      const entries = new Map(options.body.base_tree ? listTree(options.body.base_tree).map(entry => [entry.path, entry]) : []);
      for (const entry of options.body.tree) {
        assert.ok(!entry.path.includes('/'), 'one directory per tree request');
        if (entry.sha === null) { entries.delete(entry.path); continue; }
        entries.set(entry.path, { ...entry, sha: entry.sha ?? git(['hash-object', '-w', '--stdin'], entry.content) });
      }
      return { sha: git(['mktree'], [...entries.values()].map(entry => `${entry.mode} ${entry.type} ${entry.sha}\t${entry.path}\n`).join('')) };
    }
    if (endpoint === '/git/commits') return { sha: git(['commit-tree', options.body.tree, '-p', options.body.parents[0], '-m', options.body.message]) };
    if (endpoint === '/git/refs') { git(['update-ref', options.body.ref, options.body.sha]); return {}; }
    if (endpoint.startsWith('/git/refs/heads/')) {
      assert.equal(options.body.force, false);
      const ref = `refs/heads/${endpoint.slice(16)}`;
      git(['merge-base', '--is-ancestor', ref, options.body.sha]);
      git(['update-ref', ref, options.body.sha]);
      return {};
    }
    throw new Error(`Unexpected endpoint: ${endpoint}`);
  };
  return { git, api, requests };
}

test('real Git trees remove stray files, preserve history, skip no-ops and isolate version branches', async (t) => {
  const { git, api, requests } = await localGitApi(t);
  const args = { owner: 'synthetic-agency', repo: 'generated-site', message: 'Publish synthetic content' };
  const first = await publishTree(api, { ...args, files: { 'page.json': '{"title":"First"}', 'stale.txt': 'removed later' } });
  const second = await publishTree(api, { ...args, files: { 'page.json': '{"title":"Second"}', 'nested/source.astro': '<h1>Source</h1>' } });
  assert.equal(second.changed, true);
  assert.equal(git(['rev-parse', `${second.commit}^`]), first.commit);
  assert.deepEqual(git(['ls-tree', '-r', '--name-only', 'main']).split('\n'), ['nested/source.astro', 'page.json']);
  const writes = requests.filter(request => request.method === 'POST').length;
  const again = await publishTree(api, { ...args, files: { 'nested/source.astro': '<h1>Source</h1>', 'page.json': '{"title":"Second"}' } });
  assert.equal(again.commit, second.commit);
  assert.equal(again.changed, false);
  // The same files have the same tree id: nothing is listed or written again.
  assert.equal(requests.filter(request => request.method === 'POST').length, writes);
  const preview = await publishTree(api, { ...args, branch: 'version-next', files: { 'page.json': '{"title":"Preview"}' } });
  assert.equal(git(['rev-parse', 'main']), second.commit);
  assert.equal(git(['rev-parse', `${preview.commit}^`]), second.commit);
  assert.equal(git(['show', 'version-next:page.json']), '{"title":"Preview"}');
  assert.equal(requests.filter(request => request.route.includes('/branches/')).length, 5);
  assert.ok(requests.every(request => !request.route.includes('/git/ref/') && !request.route.includes('/git/commits/')));
  await assert.rejects(publishTree(api, { ...args, branch: '../main', files: { 'file': 'value' } }), /branch/);
  await assert.rejects(publishTree(api, { ...args, files: { '../outside': 'value' } }), /file/);
});

test('each publication commits exactly the tree a full replacement listing produced before Core 0.3.134', async (t) => {
  const { git, api, requests } = await localGitApi(t);
  const args = { owner: 'synthetic-agency', repo: 'generated-site', message: 'Publish synthetic content', retryDelays: [0, 0] };
  // The tree earlier releases wrote: every file listed in one request without base_tree.
  const fullListing = files => {
    git(['read-tree', '--empty']);
    for (const [name, content] of Object.entries(files)) git(['update-index', '--add', '--cacheinfo', '100644', git(['hash-object', '-w', '--stdin'], content), name]);
    return git(['write-tree']);
  };
  const site = { 'package.json': '{"name":"site"}', 'src/pages/[...slug].astro': '<h1>Page</h1>', 'src/lib/a.mjs': 'export {}', 'content/pages/home.json': '{"id":"home"}',
    'content/pages/about.json': '{"id":"about"}', 'publication.json': '{"v":1}', 'large.json': 'x'.repeat(300 * 1024), 'Ünïcode-name.txt': 'u', 'a-b': 'c', 'a/b': 'd' };
  const publications = [
    site,
    { ...site, 'content/pages/about.json': '{"id":"about","title":"About"}', 'publication.json': '{"v":2}' },
    { ...Object.fromEntries(Object.entries(site).filter(([name]) => !name.startsWith('src/lib/'))), 'content/pages/new.json': '{"id":"new"}', 'large.json': 'y'.repeat(300 * 1024) },
    { 'content': 'a directory became a file', 'package.json': '{"name":"site"}' },
    site,
  ];
  for (const files of publications) {
    const result = await publishTree(api, { ...args, files });
    assert.equal(git(['rev-parse', `${result.commit}^{tree}`]), fullListing(files));
  }
  // An unchanged small site keeps its commit and tree and writes nothing.
  const writes = requests.filter(request => request.method === 'POST').length;
  const head = git(['rev-parse', 'main']);
  assert.deepEqual(await publishTree(api, { ...args, files: site }), { commit: head, changed: false, branch: 'main' });
  assert.equal(requests.filter(request => request.method === 'POST').length, writes);
});

test('probe output is complete synthetic source, pinned and distinct per version', async (t) => {
  const files = await probePublicationFiles(plan, plan.repositories[0]);
  const next = await probePublicationFiles(plan, plan.repositories[0], 'next');
  assert.equal(JSON.parse(files['publication.json']).pages.length, 50);
  assert.equal(JSON.parse(files['package.json']).dependencies.astro, '7.4.12');
  assert.equal(JSON.parse(files['package-lock.json']).lockfileVersion, 3);
  assert.notEqual(files['publication.json'], next['publication.json']);
  assert.notEqual(files['publication-manifest.json'], next['publication-manifest.json']);
  assert.ok(!Object.keys(files).some((file) => /worker|functions|\.env|^dist\//.test(file)));
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'tr-probe-prepare-test-'));
  t.after(() => fs.rm(tmp, { recursive: true, force: true }));
  const target = path.join(tmp, 'prepared');
  await prepareProbeDirectory(plan, target);
  assert.equal(await fs.readFile(path.join(target, plan.repositories[2], 'publication.json'), 'utf8'), (await probePublicationFiles(plan, plan.repositories[2]))['publication.json']);
  await assert.rejects(prepareProbeDirectory(plan, target), { code: 'EEXIST' });
});

test('Pages validation rejects another repo, dynamic execution, custom domains and wrong build settings', () => {
  const expected = pagesProjectBody({ owner: config.github_owner, repo: plan.repositories[0], project: plan.repositories[0], repository: { id: 17, owner: { id: 18 } } });
  assert.doesNotThrow(() => assertPagesProject(expected, expected));
  for (const actual of [
    { ...expected, uses_functions: true }, { ...expected, domains: ['customer.example'] },
    { ...expected, deployment_configs: {} },
    { ...expected, build_config: { ...expected.build_config, destination_dir: 'other' } },
    { ...expected, build_config: { ...expected.build_config, build_command: 'npm install && npm run build' } },
    { ...expected, source: { type: 'github', config: { ...expected.source.config, repo_id: '99' } } },
    { ...expected, source: { type: 'github', config: { ...expected.source.config, preview_deployment_setting: 'all' } } },
  ]) assert.throws(() => assertPagesProject(actual, expected), /does not match/);
});

test('existing unrelated repositories are never adopted or changed', async () => {
  const calls = [];
  await assert.rejects(ensureProbeResources(plan, plan.repositories[0], {
    github: async (route, options = {}) => { calls.push(options.method ?? 'GET'); return { name: plan.repositories[0], private: true, owner: { login: config.github_owner }, description: 'Unrelated customer data' }; },
    cloudflare: async () => { throw new Error('Must not reach Cloudflare'); },
  }), /does not belong/);
  assert.deepEqual(calls, ['GET']);
});

function deployment(overrides = {}) {
  return {
    id: 'deployment-one', project_name: plan.repositories[0],
    deployment_trigger: { metadata: { commit_hash: 'commit-one', branch: 'main' } },
    environment: 'production', uses_functions: false,
    latest_stage: { name: 'deploy', status: 'success' },
    url: `https://12345678.${plan.repositories[0]}.pages.dev`,
    ...overrides,
  };
}

test('deployment success requires the exact commit, project, branch and completed static deploy', () => {
  const expected = { project: plan.repositories[0], commit: 'commit-one', branch: 'main' };
  assert.equal(matchingDeployment([deployment({ project_name: 'wrong' }), deployment()], expected).id, 'deployment-one');
  assert.equal(matchingDeployment([deployment({ environment: 'preview' })], expected), null);
  const skipped = deployment({ id: 'skipped-git-trigger', is_skipped: true });
  assert.equal(matchingDeployment([skipped, deployment()], { ...expected, ignoreSkipped: true }).id, 'deployment-one');
  assert.equal(matchingDeployment([skipped], { ...expected, ignoreSkipped: true }), null);
  assert.equal(matchingDeployment([skipped], expected).id, 'skipped-git-trigger');
  assert.doesNotThrow(() => assertSuccessfulStaticDeployment(deployment()));
  for (const variant of [{ uses_functions: true }, { uses_functions: undefined }, { is_skipped: true }, { latest_stage: { name: 'build', status: 'success' } }]) {
    assert.throws(() => assertSuccessfulStaticDeployment(deployment(variant)), /completed static/);
  }
});

test('an omitted deployment static flag requires explicit project proof for the same deployment', () => {
  const actual = deployment({ uses_functions: undefined });
  assert.doesNotThrow(() => assertSuccessfulStaticDeployment(actual, { uses_functions: false, canonical_deployment: actual }));
  for (const project of [undefined, { uses_functions: null, canonical_deployment: actual },
    { uses_functions: true, canonical_deployment: actual }, { uses_functions: false, canonical_deployment: { ...actual, id: 'other' } },
    { uses_functions: false, canonical_deployment: { ...actual, deployment_trigger: { metadata: { commit_hash: 'different', branch: 'main' } } } }]) {
    assert.throws(() => assertSuccessfulStaticDeployment(actual, project), /completed static/);
  }
  assert.throws(() => assertSuccessfulStaticDeployment(deployment({ uses_functions: true }), { uses_functions: false, canonical_deployment: actual }), /completed static/);
});

test('observation checks the immutable artifact and live main rather than trusting build success', async () => {
  const fetched = [];
  const publication = { commit: 'commit-one', branch: 'main' };
  const options = {
    cloudflare: async (route) => route.includes('/deployments?') ? [deployment()] : { canonical_deployment: { id: 'deployment-one' } },
    fetchImpl: async (url) => { fetched.push(url); return new Response(`<body data-probe-site="${plan.repositories[0]}" data-probe-revision="published">ok</body>`); },
  };
  assert.equal((await observeProbeDeployment(plan, plan.repositories[0], publication, options)).state, 'verified');
  assert.equal(fetched.length, 4);
  const notLive = { ...options, cloudflare: async (route) => route.includes('/deployments?') ? [deployment()] : { canonical_deployment: { id: 'different' } } };
  assert.equal((await observeProbeDeployment(plan, plan.repositories[0], publication, notLive)).state, 'waiting');
  await assert.rejects(observeProbeDeployment(plan, plan.repositories[0], publication, { ...options, fetchImpl: async () => new Response('Wrong site') }), /does not match/);
});

test('three-site onboarding resumes pending builds and verifies a version without republishing main', async () => {
  const repositories = new Map();
  const projects = new Map();
  // A content-addressed in-memory Git database; the fixture above
  // independently constructs and verifies the real Git objects.
  const objectId = value => createHash('sha1').update(value).digest('hex');
  const blobs = new Map(), trees = new Map();
  const putBlob = content => { const sha = objectId(`blob ${Buffer.byteLength(content)}\0${content}`); blobs.set(sha, content); return sha; };
  const putTree = entries => {
    const body = Buffer.concat([...entries].sort(([a, x], [b, y]) => Buffer.compare(Buffer.from(x.type === 'tree' ? `${a}/` : a), Buffer.from(y.type === 'tree' ? `${b}/` : b)))
      .flatMap(([name, entry]) => [Buffer.from(`${entry.mode.replace(/^0/, '')} ${name}\0`), Buffer.from(entry.sha, 'hex')]));
    const sha = createHash('sha1').update(`tree ${body.length}\0`).update(body).digest('hex');
    trees.set(sha, new Map(entries));
    return sha;
  };
  const rootFile = (tree, name) => blobs.get(trees.get(tree).get(name).sha);
  const initial = objectId('initial'), empty = putTree(new Map());
  const commits = new Map([[initial, { tree: { sha: empty } }]]);
  const refs = new Map();
  const deployments = new Map();
  let counter = 0;
  let published = 0;
  const github = async (route, { body } = {}) => {
    if (route === `/orgs/${config.github_owner}/repos`) {
      const repository = { ...body, default_branch: 'main', id: ++counter, owner: { id: 42, login: config.github_owner } };
      repositories.set(body.name, repository);
      refs.set(`${body.name}/main`, initial);
      return repository;
    }
    const [, name, endpoint = ''] = route.match(/^\/repos\/synthetic-agency\/([^/]+)(.*)$/) ?? [];
    if (!endpoint) return repositories.get(name) ?? null;
    if (endpoint.startsWith('/branches/')) {
      const branch = endpoint.slice('/branches/'.length), sha = refs.get(`${name}/${branch}`);
      if (!sha) return null;
      const head = commits.get(sha);
      assert.ok(head, 'Branch must identify an existing commit');
      return { name: branch, commit: { sha, commit: { tree: { sha: head.tree.sha } } } };
    }
    if (endpoint.startsWith('/git/trees/')) {
      const list = (sha, prefix) => [...trees.get(sha)].flatMap(([path, entry]) => [{ ...entry, path: prefix + path }, ...(entry.type === 'tree' && endpoint.endsWith('?recursive=1') ? list(entry.sha, `${prefix}${path}/`) : [])]);
      return { truncated: false, tree: list(endpoint.slice(11).split('?')[0], '') };
    }
    if (endpoint === '/git/blobs') return { sha: putBlob(body.content) };
    if (endpoint === '/git/trees') {
      const entries = new Map(body.base_tree ? trees.get(body.base_tree) : []);
      for (const entry of body.tree) {
        if (entry.sha === null) entries.delete(entry.path);
        else entries.set(entry.path, { mode: entry.mode, type: entry.type, sha: entry.sha ?? putBlob(entry.content) });
      }
      return { sha: putTree(entries) };
    }
    if (endpoint === '/git/commits') {
      const sha = objectId(JSON.stringify({ ...body, sequence: ++counter }));
      commits.set(sha, { tree: { sha: body.tree } });
      return { sha };
    }
    if (endpoint === '/git/refs') { refs.set(`${name}/${body.ref.replace('refs/heads/', '')}`, body.sha); return {}; }
    if (endpoint.startsWith('/git/refs/heads/')) {
      const branch = endpoint.slice(16);
      assert.equal(body.force, false);
      refs.set(`${name}/${branch}`, body.sha);
      published++;
      if (projects.has(name)) {
        const item = deployment({
          id: `deploy-${++counter}`, project_name: name,
          deployment_trigger: { metadata: { commit_hash: body.sha, branch } },
          environment: branch === 'main' ? 'production' : 'preview',
          latest_stage: { name: 'build', status: 'active' },
          url: `https://build-${counter}.${name}.pages.dev`,
        });
        deployments.set(item.id, item);
      }
      return {};
    }
    throw new Error('Unexpected GitHub operation');
  };
  const cloudflare = async (route, { body } = {}) => {
    const root = `/accounts/${config.cloudflare_account_id}`;
    if (route === root) return { id: config.cloudflare_account_id };
    if (route === `${root}/pages/projects`) { projects.set(body.name, structuredClone(body)); return projects.get(body.name); }
    const [name, remainder] = route.slice(`${root}/pages/projects/`.length).split('/');
    if (remainder?.startsWith('deployments?')) return [...deployments.values()].filter((entry) => entry.project_name === name);
    return projects.get(name) ?? null;
  };
  const completeBuilds = () => {
    for (const item of deployments.values()) {
      item.latest_stage = { name: 'deploy', status: 'success' };
      if (item.environment === 'production') projects.get(item.project_name).canonical_deployment = { id: item.id };
    }
  };
  const fetchImpl = async (url) => {
    const hostname = new URL(url).hostname;
    const item = [...deployments.values()].find((entry) => new URL(entry.url).hostname === hostname) ??
      deployments.get(projects.get(hostname.replace('.pages.dev', ''))?.canonical_deployment?.id);
    const content = JSON.parse(rootFile(commits.get(item.deployment_trigger.metadata.commit_hash).tree.sha, 'publication.json'));
    return new Response(`<body data-probe-site="${content.site}" data-probe-revision="${content.revision}">Synthetic</body>`);
  };
  const clients = { github, cloudflare, fetchImpl, probeMedia: async () => ({ state: 'verified' }) };
  const first = await runPublishingProbe(plan, clients);
  assert.equal(first.state, 'pending');
  assert.equal(repositories.size, 3);
  assert.equal(projects.size, 3);
  completeBuilds();
  const second = await runPublishingProbe(plan, clients);
  assert.equal(second.state, 'pending');
  assert.equal(second.sites.length, 4);
  const mainRefs = plan.repositories.map((name) => refs.get(`${name}/main`));
  completeBuilds();
  const third = await runPublishingProbe(plan, clients);
  assert.equal(third.state, 'verified');
  assert.equal(published, 7); // Three bootstrap, three main publications, one version.
  assert.deepEqual(plan.repositories.map((name) => refs.get(`${name}/main`)), mainRefs);
  assert.equal((await runPublishingProbe(plan, clients)).state, 'verified');
  assert.equal(published, 7);
});


test('Pages lookup uses valid pagination and finds the exact commit beyond the first batch', async () => {
  const target = { project: 'synthetic', commit: 'target', branch: 'main' };
  const wanted = { id: 'wanted', project_name: target.project, environment: 'production', deployment_trigger: { metadata: { commit_hash: target.commit, branch: target.branch } } };
  const calls = [];
  const provider = async route => {
    const url = new URL(route, 'https://example.test');
    assert.equal(url.searchParams.get('per_page'), '25');
    calls.push(Number(url.searchParams.get('page')));
    return calls.length === 1 ? Array.from({ length: 25 }, () => ({ ...wanted, project_name: 'unrelated' })) : [wanted];
  };
  assert.equal((await findPublicationDeployment(provider, '/projects/synthetic', target)).id, 'wanted');
  assert.deepEqual(calls, [1, 2]);
  let count = 0;
  assert.equal(await findPublicationDeployment(async () => { count++; return []; }, '/projects/synthetic', target), null);
  assert.equal(count, 1);
});


test('Pages media access updates only the selected secret and leaves paired runtime configuration untouched', async () => {
  const calls = [];
  const provider = async (route, options) => {
    // Actual Pages API rejects one-sided fail_open even when copied from its own GET response.
    for (const config of Object.values(options.body.deployment_configs)) {
      assert.equal(Object.hasOwn(config, 'fail_open'), false);
      assert.deepEqual(Object.keys(config), ['env_vars']);
      assert.deepEqual(Object.keys(config.env_vars), ['TYPEROLL_BUILD_MEDIA_ACCESS']);
    }
    calls.push(options);
  };
  for (const environment of ['production', 'preview']) {
    await setPagesBuildMediaAccess(provider, '/projects/synthetic', environment, { synthetic: true });
    assert.deepEqual(Object.keys(calls.at(-1).body.deployment_configs), [environment]);
    assert.equal(calls.at(-1).body.deployment_configs[environment].env_vars.TYPEROLL_BUILD_MEDIA_ACCESS.type, 'secret_text');
  }
  await assert.rejects(setPagesBuildMediaAccess(provider, '/projects/synthetic', 'other', {}), /Invalid/);
});

test('a Pages project builds with the current build runtime, also one created by an earlier release', async () => {
  const { BUILD_RUNTIME } = await import('../packages/portal/src/lib/builds/contract.mjs');
  const body = pagesProjectBody({ owner: 'owner', repo: 'site', project: 'site', repository: { id: 17, owner: { id: 18 } } });
  for (const environment of ['production', 'preview']) assert.equal(body.deployment_configs[environment].env_vars.NODE_VERSION.value, BUILD_RUNTIME);
  const calls = [];
  await setPagesNodeVersion(async (route, options) => { calls.push({ route, options }); }, '/projects/site');
  assert.deepEqual(calls, [{ route: '/projects/site', options: { method: 'PATCH', body: { deployment_configs: {
    production: { env_vars: { NODE_VERSION: { type: 'plain_text', value: BUILD_RUNTIME } } },
    preview: { env_vars: { NODE_VERSION: { type: 'plain_text', value: BUILD_RUNTIME } } },
  } } } }]);
});

test('a new Pages project installs dependencies without their install scripts; an earlier project is switched in place', async () => {
  assert.equal(PAGES_BUILD_COMMAND, 'npm ci --ignore-scripts && npm run build');
  assert.equal(LEGACY_PAGES_BUILD_COMMAND, 'npm ci && npm run build');
  const expected = pagesProjectBody({ owner: 'owner', repo: 'site', project: 'site', repository: { id: 17, owner: { id: 18 } } });
  assert.deepEqual(expected.build_config, { build_command: PAGES_BUILD_COMMAND, destination_dir: 'dist', root_dir: '/' });
  // A project created by an earlier release still matches until its next publication switches it.
  assert.doesNotThrow(() => assertPagesProject({ ...expected, build_config: { ...expected.build_config, build_command: LEGACY_PAGES_BUILD_COMMAND } }, expected));
  for (const command of [PAGES_BUILD_COMMAND, LEGACY_PAGES_BUILD_COMMAND]) assert.equal(isPagesBuildCommand(command), true);
  for (const command of ['npm install && npm run build', 'npm ci --ignore-scripts && npm run build && curl x', undefined, '']) assert.equal(isPagesBuildCommand(command), false);
  const calls = [];
  await setPagesBuildCommand(async (route, options) => { calls.push({ route, options }); }, '/projects/site');
  // Only the build settings Typeroll manages: environment variables and the source stay untouched.
  assert.deepEqual(calls, [{ route: '/projects/site', options: { method: 'PATCH', body: { build_config: { build_command: PAGES_BUILD_COMMAND, destination_dir: 'dist', root_dir: '/' } } } }]);
});

test('Pages media access is removed from one environment only, by setting the variable to null', async () => {
  const calls = [];
  const provider = async (route, options) => { calls.push({ route, options }); };
  for (const environment of ['production', 'preview']) {
    await clearPagesBuildMediaAccess(provider, '/projects/synthetic', environment);
    assert.deepEqual(calls.at(-1), { route: '/projects/synthetic', options: { method: 'PATCH', body: { deployment_configs: { [environment]: { env_vars: { TYPEROLL_BUILD_MEDIA_ACCESS: null } } } } } });
  }
  await assert.rejects(clearPagesBuildMediaAccess(provider, '/projects/synthetic', 'other'), /Invalid/);
  assert.equal(calls.length, 2);
});
