import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { sourceCheckPlan, resolveSourceCheckPlan, resolvePrQualification, qualificationRecord, releaseTags, recordName, DECISION_FILES } from './source-check-plan.mjs';

const docs = ['packages/docs-site/src/content/docs/tools/deploy.md', 'docs/releasing.md'];
const qualified = { files: docs, baselineQualified: true, completeRange: true };
test('only a complete documentation delta on a qualified baseline uses the short lane', () => {
  assert.equal(sourceCheckPlan(qualified).docs_only, true);
  assert.equal(sourceCheckPlan(qualified).lane, 'docs');
  for (const change of [{ baselineQualified: false }, { completeRange: false }, { files: [] }]) {
    assert.equal(sourceCheckPlan({ ...qualified, ...change }).docs_only, false);
  }
  for (const file of ['package-lock.json', '.github/workflows/test.yml', 'scripts/source-check-plan.mjs',
    'packages/shared/src/pages.ts', 'packages/portal/src/styles/editor.css',
    'packages/docs-site/package.json', 'packages/docs-site/scripts/build.mjs', 'docs/../../package.json', 'unknown']) {
    assert.equal(sourceCheckPlan({ ...qualified, files: [...docs, file] }).docs_only, false, file);
  }
});
test('GitHub baseline proof is exact and transport or history failures run full checks', () => {
  const before = 'a'.repeat(40), sha = 'b'.repeat(40);
  const proof = { conclusion: 'success', status: 'completed', event: 'push', head_branch: 'main',
    head_sha: before, head_repository: { full_name: 'Typeroll/typeroll' }, path: '.github/workflows/test.yml' };
  const input = { event: { before, ref: 'refs/heads/main' }, eventName: 'push', sha, repository: 'Typeroll/typeroll' };
  // No pull request record exists, so anything but the docs lane is the full gate.
  const runner = item => (cmd, args) => cmd === 'gh' ? JSON.stringify(args[1].includes('/artifacts?') ? { artifacts: [] } : { workflow_runs: [item] })
    : args[0] === 'diff' ? docs.join('\0') : args[0] === 'rev-parse' ? 'c'.repeat(40) : '';
  assert.equal(resolveSourceCheckPlan({ ...input, run: runner(proof) }).docs_only, true);
  for (const item of [{ ...proof, conclusion: 'failure' }, { ...proof, head_sha: sha }, { ...proof, event: 'pull_request' }, { ...proof, head_repository: { full_name: 'fork/repo' } }]) {
    assert.equal(resolveSourceCheckPlan({ ...input, run: runner(item) }).lane, 'full');
  }
  assert.equal(resolveSourceCheckPlan({ ...input, run: () => { throw Error('unavailable'); } }).lane, 'full');
  for (const change of [{ eventName: 'pull_request' }, { event: { before, ref: 'refs/heads/other' } }, { repository: 'fork/typeroll' }]) {
    assert.equal(resolveSourceCheckPlan({ ...input, ...change, run: () => { throw Error('must not read'); } }).lane, 'full');
  }
});

// A main push whose tree a same-repository pull request run fully qualified.
const repository = 'Typeroll/typeroll';
const main = 'b'.repeat(40), tree = 'c'.repeat(40), merge = 'd'.repeat(40), head = 'e'.repeat(40), base = 'f'.repeat(40);
const tagRefs = 'refs/tags/core-v0.2.81 1111111111111111111111111111111111111111\n';
const prRun = { id: 7, conclusion: 'success', status: 'completed', event: 'pull_request', head_sha: head, head_branch: 'feature',
  pull_requests: [{ number: 12 }],
  repository: { full_name: repository }, head_repository: { full_name: repository }, path: '.github/workflows/test.yml' };
const pullRequest = { number: 12, head: { sha: head, ref: 'feature', repo: { full_name: repository } },
  base: { ref: 'main', repo: { full_name: repository } } };
const record = { version: 2, repository, lane: 'full', sha: merge, tree, pull_request: 12, base_sha: base, head_sha: head,
  release_tags: releaseTags(() => tagRefs) };
// Main, the recorded base and the PR head carry the same decision files unless a case changes one.
const decisionBlob = file => String(DECISION_FILES.indexOf(file) + 1).repeat(40);
function github({ run = prRun, runs = [run], artifact = { name: recordName(tree), expired: false, workflow_run: { id: 7 } },
  commit = { sha: merge, tree: { sha: tree }, parents: [{ sha: base }, { sha: head }] }, mainTree = tree, tags = tagRefs,
  pr = pullRequest, blobs = {}, ancestor = true, calls = [] } = {}) {
  let reads = 0;
  return {
    calls,
    run: (cmd, args) => {
      calls.push([cmd, ...args].join(' '));
      if (cmd === 'git' && args[0] === 'rev-parse' && args[1] === '--verify') {
        const [commitSha, file] = args[2].split(/:(.*)/s);
        assert.ok([main, base, head].includes(commitSha), `unexpected blob lookup ${args[2]}`);
        if (`${commitSha}:${file}` in blobs) {
          if (blobs[`${commitSha}:${file}`] === null) throw Error('fatal: path does not exist');
          return `${blobs[`${commitSha}:${file}`]}\n`;
        }
        return `${decisionBlob(file)}\n`;
      }
      if (cmd === 'git' && args[0] === 'rev-parse') { assert.equal(args[1], `${main}^{tree}`); return `${mainTree}\n`; }
      if (cmd === 'git' && args[0] === 'for-each-ref') return tags;
      if (cmd === 'git' && args[0] === 'merge-base') {
        assert.deepEqual(args, ['merge-base', '--is-ancestor', base, main]);
        if (!ancestor) throw Error('not an ancestor');
        return '';
      }
      if (cmd === 'git') throw Error('no docs-only history in this case');
      const endpoint = args[1];
      if (endpoint === `/repos/${repository}/actions/artifacts?name=${recordName(mainTree)}&per_page=100`) return JSON.stringify({ artifacts: [artifact] });
      if (endpoint === `/repos/${repository}/actions/runs/7`) return JSON.stringify(runs[Math.min(reads++, runs.length - 1)]);
      if (endpoint === `/repos/${repository}/git/commits/${merge}`) return JSON.stringify(commit);
      if (endpoint === `/repos/${repository}/pulls/12`) return JSON.stringify(pr);
      throw Error(`unexpected ${endpoint}`);
    },
  };
}
const resolve = (gh, read = () => JSON.stringify(record), extra = {}) =>
  resolveSourceCheckPlan({ event: { before: '0'.repeat(40), ref: 'refs/heads/main' }, eventName: 'push', sha: main, repository, run: gh.run, read, ...extra });

test('an identical tree fully qualified by a same-repository pull request run is not tested again', () => {
  const gh = github();
  const plan = resolve(gh);
  assert.equal(plan.lane, 'reuse');
  assert.equal(plan.docs_only, false);
  assert.match(plan.reason, new RegExp(`run 7 at ${merge}`));
  // Every decision file is compared on main, the recorded base and the PR head.
  for (const file of DECISION_FILES) {
    for (const commitSha of [main, base, head]) assert.ok(gh.calls.includes(`git rev-parse --verify ${commitSha}:${file}`), `${commitSha}:${file}`);
  }
});

test('every unproven pull request claim selects the full gate', () => {
  const cases = {
    'failed run': github({ run: { ...prRun, conclusion: 'failure' } }),
    'cancelled run': github({ run: { ...prRun, conclusion: 'cancelled' } }),
    'incomplete run': github({ run: { ...prRun, status: 'in_progress', conclusion: null } }),
    'fork pull request': github({ run: { ...prRun, head_repository: { full_name: 'fork/typeroll' } } }),
    'other repository': github({ run: { ...prRun, repository: { full_name: 'fork/typeroll' } } }),
    'push run': github({ run: { ...prRun, event: 'push' } }),
    'other workflow file': github({ run: { ...prRun, path: '.github/workflows/other.yml' } }),
    'run for another head': github({ run: { ...prRun, head_sha: main } }),
    'run listing another pull request': github({ run: { ...prRun, pull_requests: [{ number: 13 }] } }),
    'expired record': github({ artifact: { name: recordName(tree), expired: true, workflow_run: { id: 7 } } }),
    'other record name': github({ artifact: { name: 'pr-qualified-other', expired: false, workflow_run: { id: 7 } } }),
    'main moved after PR CI': github({ mainTree: '9'.repeat(40) }),
    'release tags changed after PR CI': github({ tags: `${tagRefs}refs/tags/core-v0.2.82 2222222222222222222222222222222222222222\n` }),
    'tested commit has another tree': github({ commit: { sha: merge, tree: { sha: '9'.repeat(40) }, parents: [{ sha: base }, { sha: head }] } }),
    'tested commit does not merge the PR head': github({ commit: { sha: merge, tree: { sha: tree }, parents: [{ sha: base }] } }),
    'tested commit merges another base': github({ commit: { sha: merge, tree: { sha: tree }, parents: [{ sha: main }, { sha: head }] } }),
    'tested commit has reversed parents': github({ commit: { sha: merge, tree: { sha: tree }, parents: [{ sha: head }, { sha: base }] } }),
    'tested commit has a third parent': github({ commit: { sha: merge, tree: { sha: tree }, parents: [{ sha: base }, { sha: head }, { sha: main }] } }),
    'pull request with another number': github({ pr: { ...pullRequest, number: 13 } }),
    'pull request at another head': github({ pr: { ...pullRequest, head: { ...pullRequest.head, sha: main } } }),
    'pull request from another branch': github({ pr: { ...pullRequest, head: { ...pullRequest.head, ref: 'other' } } }),
    'pull request from a fork': github({ pr: { ...pullRequest, head: { ...pullRequest.head, repo: { full_name: 'fork/typeroll' } } } }),
    'pull request into another branch': github({ pr: { ...pullRequest, base: { ...pullRequest.base, ref: 'staging' } } }),
    'recorded base outside main history': github({ ancestor: false }),
  };
  for (const file of DECISION_FILES) {
    cases[`${file} changed by the pull request`] = github({ blobs: { [`${head}:${file}`]: '9'.repeat(40) } });
    cases[`${file} differs on the tested base`] = github({ blobs: { [`${base}:${file}`]: '9'.repeat(40) } });
    cases[`${file} changed on main`] = github({ blobs: { [`${main}:${file}`]: '9'.repeat(40) } });
    cases[`${file} missing from the pull request`] = github({ blobs: { [`${head}:${file}`]: null } });
  }
  for (const [name, gh] of Object.entries(cases)) assert.equal(resolve(gh).lane, 'full', name);
  for (const [name, change] of Object.entries({ 'docs-only lane': { lane: 'docs' }, 'record for another tree': { tree: '9'.repeat(40) },
    'record from another repository': { repository: 'fork/typeroll' }, 'record without a commit': { sha: 'main' },
    'unknown record version': { version: 3 }, 'version 1 record without its pull request': { version: 1 },
    'record with other tags': { release_tags: '0'.repeat(64) },
    'record for another head': { head_sha: main }, 'record without a base': { base_sha: undefined },
    'record for another base': { base_sha: main }, 'record without a pull request': { pull_request: undefined },
    'record with an invalid pull request': { pull_request: '12' } })) {
    assert.equal(resolve(github(), () => JSON.stringify({ ...record, ...change })).lane, 'full', name);
  }
  assert.equal(resolve(github(), () => 'not json').lane, 'full', 'unreadable record');
  assert.equal(resolve(github(), () => { throw Error('artifact download failed'); }).lane, 'full', 'download failure');
  for (const path of ['/git/commits/', '/pulls/']) {
    const unavailable = github();
    const failing = { run: (cmd, args) => { if (cmd === 'gh' && args[1].includes(path)) throw Error('HTTP 404'); return unavailable.run(cmd, args); } };
    assert.equal(resolve(failing).lane, 'full', `${path} lookup failure`);
  }
});

test('the decision files are the workflow and every local module the plan imports', () => {
  assert.equal(DECISION_FILES[0], '.github/workflows/test.yml');
  const source = readFileSync(new URL('./source-check-plan.mjs', import.meta.url), 'utf8');
  const local = [...source.matchAll(/from '\.\/([^']+)'/g)].map(([, file]) => `scripts/${file}`);
  assert.deepEqual(DECISION_FILES.slice(1).sort(), ['scripts/source-check-plan.mjs', ...local].sort());
  const workflow = readFileSync(new URL('../.github/workflows/test.yml', import.meta.url), 'utf8');
  assert.match(workflow, /run: node scripts\/source-check-plan\.mjs\n/);
  assert.match(workflow, /run: node scripts\/source-check-plan\.mjs record temp\/pr-qualification\n/);
});

test('a pull request run that GitHub is still completing is awaited, but only briefly', () => {
  let waited = 0;
  const finishing = github({ runs: [{ ...prRun, status: 'in_progress', conclusion: null }, prRun] });
  assert.equal(resolve(finishing, undefined, { wait: () => waited++ }).lane, 'reuse');
  assert.equal(waited, 1);
  waited = 0;
  const running = github({ run: { ...prRun, status: 'in_progress', conclusion: null } });
  assert.equal(resolvePrQualification({ sha: main, repository, run: running.run, read: () => JSON.stringify(record), wait: () => waited++, maxWaits: 3 }), null);
  assert.equal(waited, 3);
});

test('pull request runs record the exact tested merge, its pull request, tree and release tags', () => {
  const event = { pull_request: structuredClone({ number: 12, base: { ref: 'main', sha: base, repo: { full_name: repository } },
    head: { sha: head, repo: { full_name: repository } } }) };
  const runner = (parents = `${merge} ${base} ${head}`) => (cmd, args) => args[0] === 'for-each-ref' ? tagRefs
    : args[0] === 'rev-list' ? `${parents}\n` : args[1] === 'HEAD' ? `${merge}\n` : `${tree}\n`;
  assert.deepEqual(qualificationRecord({ repository, sha: merge, event, run: runner() }), record);
  for (const input of [{ repository: 'fork/typeroll', sha: merge }, { repository, sha: head }, { repository, sha: undefined }]) {
    assert.throws(() => qualificationRecord({ ...input, event, run: runner() }), /Unexpected qualification identity/);
  }
  const changes = [
    pr => { delete pr.number; }, pr => { pr.number = '12'; }, pr => { pr.number = 0; },
    pr => { pr.base.ref = 'staging'; }, pr => { pr.base.repo.full_name = 'other/repo'; },
    pr => { pr.head.repo.full_name = 'fork/typeroll'; }, pr => { pr.head.sha = 'HEAD'; }, pr => { pr.base.sha = ''; },
  ];
  for (const change of changes) {
    const changed = structuredClone(event); change(changed.pull_request);
    assert.throws(() => qualificationRecord({ repository, sha: merge, event: changed, run: runner() }), /Unexpected qualification identity/);
  }
  assert.throws(() => qualificationRecord({ repository, sha: merge, event: {}, run: runner() }), /Unexpected qualification identity/);
  for (const parents of [`${merge} ${base}`, `${merge} ${head} ${base}`, `${merge} ${main} ${head}`, `${merge} ${base} ${head} ${main}`]) {
    assert.throws(() => qualificationRecord({ repository, sha: merge, event, run: runner(parents) }), /Unexpected qualification identity/, parents);
  }
});

test('real Git history: a pull request that changes its own workflow or decision script cannot be reused', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'typeroll-pr-reuse-'));
  const git = args => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    git(['init', '--initial-branch=main']);
    git(['config', 'user.name', 'Test']); git(['config', 'user.email', 'test@example.invalid']);
    for (const file of [...DECISION_FILES, 'packages/shared/src/runtime.ts']) {
      mkdirSync(path.join(dir, path.dirname(file)), { recursive: true });
      writeFileSync(path.join(dir, file), `// ${file}\n`);
    }
    git(['add', '.']); git(['commit', '-m', 'Baseline']);
    const baseline = git(['rev-parse', 'HEAD']).trim();
    const evaluate = (branch, change) => {
      git(['checkout', '-b', branch, baseline]);
      change();
      git(['add', '.']); git(['commit', '-m', `Change ${branch}`]);
      const prHead = git(['rev-parse', 'HEAD']).trim();
      // GitHub's test merge, recorded by the pull request run, then the same merge on main.
      git(['checkout', '-b', `${branch}-test-merge`, baseline]);
      git(['merge', '--no-ff', '-m', 'Test merge', branch]);
      const testMerge = git(['rev-parse', 'HEAD']).trim();
      const event = { pull_request: { number: 12, base: { ref: 'main', sha: baseline, repo: { full_name: repository } },
        head: { sha: prHead, repo: { full_name: repository } } } };
      const tags = (cmd, args) => args[0] === 'for-each-ref' ? '' : git(args);
      const prRecord = qualificationRecord({ repository, sha: testMerge, event, run: tags });
      git(['checkout', '-b', `${branch}-main`, baseline]);
      git(['merge', '--no-ff', '-m', 'Merge pull request', branch]);
      const mainSha = git(['rev-parse', 'HEAD']).trim();
      const run = (cmd, args) => {
        if (cmd === 'git') return args[0] === 'for-each-ref' ? '' : git(args);
        const endpoint = args[1];
        if (endpoint.includes('/actions/artifacts?')) return JSON.stringify({ artifacts: [{ name: recordName(prRecord.tree), expired: false, workflow_run: { id: 7 } }] });
        if (endpoint.endsWith('/actions/runs/7')) return JSON.stringify({ ...prRun, head_sha: prHead, head_branch: branch });
        if (endpoint.endsWith(`/git/commits/${testMerge}`)) return JSON.stringify({ sha: testMerge, tree: { sha: prRecord.tree },
          parents: [{ sha: baseline }, { sha: prHead }] });
        if (endpoint.endsWith('/pulls/12')) return JSON.stringify({ ...pullRequest, head: { ...pullRequest.head, sha: prHead, ref: branch } });
        throw Error(`unexpected ${endpoint}`);
      };
      return resolveSourceCheckPlan({ event: { before: '0'.repeat(40), ref: 'refs/heads/main' }, eventName: 'push', sha: mainSha,
        repository, run, read: () => JSON.stringify(prRecord) }).lane;
    };
    assert.equal(evaluate('runtime', () => writeFileSync(path.join(dir, 'packages/shared/src/runtime.ts'), 'export const value = 2;\n')), 'reuse');
    for (const [index, file] of DECISION_FILES.entries()) {
      assert.equal(evaluate(`decision-${index}`, () => writeFileSync(path.join(dir, file), '// changed\n')), 'full', file);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

function docsPullRequest({ files = docs, proof = {}, parents = [merge, base, head], checkout = merge, fail, calls = [] } = {}) {
  const input = { eventName: 'pull_request', sha: merge, repository,
    event: { pull_request: { base: { ref: 'main', sha: base, repo: { full_name: repository } },
      head: { sha: head, repo: { full_name: repository } } } } };
  const baseline = { conclusion: 'success', status: 'completed', event: 'push', head_branch: 'main',
    head_sha: base, head_repository: { full_name: repository }, path: '.github/workflows/test.yml', ...proof };
  return { ...input, run: (cmd, args) => {
    calls.push([cmd, ...args]);
    if (fail === args[0]) throw Error('Unavailable');
    if (cmd === 'git' && args[0] === 'rev-list') {
      assert.deepEqual(args, ['rev-list', '--parents', '-n', '1', merge]);
      return parents.join(' ') + '\n';
    }
    if (cmd === 'git' && args[0] === 'rev-parse') return checkout + '\n';
    if (cmd === 'git' && args[0] === 'diff') {
      assert.deepEqual(args, ['diff', '--name-only', '--no-renames', '-z', base, merge]);
      return files.join('\0');
    }
    assert.equal(cmd, 'gh');
    assert.deepEqual(args, ['api', `/repos/${repository}/actions/workflows/test.yml/runs?event=push&head_sha=${base}&per_page=100`]);
    return JSON.stringify({ workflow_runs: [baseline] });
  } };
}

test('a docs pull request qualifies its complete tested merge against exact successful main', () => {
  assert.equal(resolveSourceCheckPlan(docsPullRequest()).lane, 'docs');
});

test('mixed, renamed, deleted runtime and unknown paths keep pull requests on the full gate', () => {
  for (const file of ['packages/shared/src/pages.ts', '.github/workflows/test.yml',
    'scripts/source-check-plan.mjs', 'package-lock.json', 'packages/docs-site/astro.config.mjs',
    'packages/docs-site/src/components/Header.astro', 'packages/docs-site/src/styles/custom.css']) {
    const calls = [];
    assert.equal(resolveSourceCheckPlan(docsPullRequest({ files: [...docs, file], calls })).lane, 'full', file);
    assert.ok(calls.every(([cmd]) => cmd !== 'gh'), 'runtime changes need no baseline lookup');
  }
  assert.equal(resolveSourceCheckPlan(docsPullRequest({ files: [] })).lane, 'full');
});

test('pull requests require a matching checkout and both exact merge parents', () => {
  for (const change of [{ parents: [merge, base] }, { parents: [head, base, head] },
    { parents: [merge, main, head] }, { parents: [merge, base, main] },
    { parents: [merge, base, head, main] }, { checkout: head }]) {
    assert.equal(resolveSourceCheckPlan(docsPullRequest(change)).lane, 'full', JSON.stringify(change));
  }
});

test('forks, other targets and missing identities never use the pull request short lane', () => {
  const changes = [
    pr => { pr.base.ref = 'staging'; },
    pr => { pr.base.repo.full_name = 'other/repo'; },
    pr => { pr.head.repo.full_name = 'fork/repo'; },
    pr => { pr.head.repo = null; },
    pr => { pr.head.sha = 'HEAD'; },
    pr => { pr.base.sha = ''; },
  ];
  for (const change of changes) {
    const input = docsPullRequest(); change(input.event.pull_request);
    input.run = () => { assert.fail('untrusted metadata must not reach Git or GitHub'); };
    assert.equal(resolveSourceCheckPlan(input).lane, 'full');
  }
  assert.equal(resolveSourceCheckPlan({ ...docsPullRequest(), repository: 'other/repo' }).lane, 'full');
  assert.equal(resolveSourceCheckPlan({ ...docsPullRequest(), sha: undefined }).lane, 'full');
});

test('failed, pending or unrelated baseline runs and unavailable history fail closed for docs PRs', () => {
  for (const proof of [{ conclusion: 'failure' }, { status: 'in_progress' },
    { event: 'pull_request' }, { head_branch: 'staging' }, { head_sha: main },
    { head_repository: { full_name: 'fork/repo' } }, { path: '.github/workflows/other.yml' }]) {
    assert.equal(resolveSourceCheckPlan(docsPullRequest({ proof })).lane, 'full', JSON.stringify(proof));
  }
  for (const fail of ['rev-list', 'rev-parse', 'diff', 'api']) {
    assert.equal(resolveSourceCheckPlan(docsPullRequest({ fail })).lane, 'full', fail);
  }
});

test('real Git merge diffs include stale-branch code and both sides of a runtime-to-docs rename', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'typeroll-docs-pr-'));
  const git = args => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    git(['init', '--initial-branch=main']);
    git(['config', 'user.name', 'Test']); git(['config', 'user.email', 'test@example.invalid']);
    mkdirSync(path.join(dir, 'docs'));
    mkdirSync(path.join(dir, 'packages/shared/src'), { recursive: true });
    writeFileSync(path.join(dir, 'docs/guide.md'), '# Guide\n');
    writeFileSync(path.join(dir, 'packages/shared/src/runtime.ts'), 'export const value = 1;\n');
    git(['add', '.']); git(['commit', '-m', 'Baseline']);
    const baseline = git(['rev-parse', 'HEAD']).trim();
    const evaluate = () => {
      const testedMerge = git(['rev-parse', 'HEAD']).trim();
      const prHead = git(['rev-parse', 'HEAD^2']).trim();
      const input = docsPullRequest();
      input.sha = testedMerge;
      input.event.pull_request.base.sha = baseline;
      input.event.pull_request.head.sha = prHead;
      input.run = (cmd, args) => cmd === 'git' ? git(args) : JSON.stringify({ workflow_runs: [{
        conclusion: 'success', status: 'completed', event: 'push', head_branch: 'main',
        head_sha: baseline, head_repository: { full_name: repository }, path: '.github/workflows/test.yml',
      }] });
      return resolveSourceCheckPlan(input).lane;
    };
    git(['checkout', '-b', 'docs-only', baseline]);
    writeFileSync(path.join(dir, 'docs/guide.md'), '# Updated guide\n');
    git(['commit', '-am', 'Update guide']);
    git(['checkout', 'main']); git(['merge', '--no-ff', '-m', 'Test docs merge', 'docs-only']);
    assert.equal(evaluate(), 'docs');

    git(['checkout', '-b', 'runtime-rename', baseline]);
    renameSync(path.join(dir, 'packages/shared/src/runtime.ts'), path.join(dir, 'docs/runtime.md'));
    git(['add', '.']); git(['commit', '-m', 'Move runtime into docs']);
    git(['checkout', '-b', 'rename-merge', baseline]);
    git(['merge', '--no-ff', '-m', 'Test rename merge', 'runtime-rename']);
    assert.equal(evaluate(), 'full');

    git(['checkout', '-b', 'mixed-history', baseline]);
    writeFileSync(path.join(dir, 'packages/shared/src/runtime.ts'), 'export const value = 2;\n');
    git(['commit', '-am', 'Earlier runtime change']);
    writeFileSync(path.join(dir, 'docs/guide.md'), '# Latest commit is only docs\n');
    git(['commit', '-am', 'Update guide']);
    git(['checkout', '-b', 'mixed-merge', baseline]);
    git(['merge', '--no-ff', '-m', 'Test full branch merge', 'mixed-history']);
    assert.equal(evaluate(), 'full');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
