import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const workflow = readFileSync(new URL('../.github/workflows/publish-mcp.yml', import.meta.url), 'utf8');
const testWorkflow = readFileSync(new URL('../.github/workflows/test.yml', import.meta.url), 'utf8');
// One top-level job, up to the next job key.
function jobSource(source, name) {
  const start = source.indexOf(`\n  ${name}:\n`);
  assert.ok(start >= 0, `job ${name} is missing`);
  const rest = source.slice(start + 1);
  const end = rest.search(/\n  [a-z][a-z-]*:\n/);
  return end < 0 ? rest : rest.slice(0, end + 1);
}

test('MCP publication waits for successful main Tests', () => {
  assert.match(workflow, /workflow_run:\s*\n\s+workflows:\s*\n\s+- Tests/);
  assert.doesNotMatch(workflow, /\n\s+push:\s*\n/);
  assert.match(workflow, /workflow_run\.conclusion == 'success'/);
  assert.match(workflow, /workflow_run\.event == 'push'/);
  assert.match(workflow, /workflow_run\.head_branch == 'main'/);
  assert.match(workflow, /workflow_run\.head_repository\.full_name == github\.repository/);
  assert.match(workflow, /workflow_run\.head_sha/);
});

test('main Tests run the repository release-candidate check with complete history', () => {
  assert.match(testWorkflow, /fetch-depth: 0/);
  assert.match(testWorkflow, /name: Validate release candidate[\s\S]*node scripts\/oss-release-check\.mjs/);
});

test('documentation-only skips are bound to the conservative source plan and still seal the docs artifact', () => {
  assert.match(testWorkflow, /run: node scripts\/source-check-plan.mjs/);
  assert.match(testWorkflow, /Validate documentation candidate[\s\S]*npm run release:plan[\s\S]*npm run security:audit[\s\S]*--docs-only --release-artifacts/);
  for (const name of ['dependencies', 'e2e-shard']) {
    assert.match(jobSource(testWorkflow, name), /needs: plan\n    if: needs.plan.outputs.lane != 'docs'/);
  }
});

test('the required Playwright e2e check passes only when every shard passed or the lane skipped them', () => {
  const shards = jobSource(testWorkflow, 'e2e-shard');
  assert.match(shards, /fail-fast: false/);
  assert.match(shards, /shard: \[1, 2, 3, 4\]/);
  assert.match(shards, /--shard=\$\{\{ matrix\.shard \}\}\/4/);
  const check = jobSource(testWorkflow, 'e2e');
  assert.match(check, /name: Playwright e2e\n/);
  assert.match(check, /needs: \[plan, e2e-shard\]\n    if: always\(\)/);
  assert.match(check, /\[ "\$PLAN" = success \] && \{ \[ "\$SHARDS" = success \] \|\| \[ "\$SHARDS" = skipped \]; \}/);
});

test('the required release candidate check joins the candidate build and its parallel source tests', () => {
  assert.match(jobSource(testWorkflow, 'unit'), /oss-release-check\.mjs --release-artifacts --skip-tests/);
  const tests = jobSource(testWorkflow, 'source-tests');
  assert.match(tests, /needs: plan\n    if: needs.plan.outputs.lane != 'docs' && needs.plan.outputs.lane != 'reuse'/);
  assert.match(tests, /suite: \[infra, workspaces\]/);
  assert.match(tests, /npm run test:infra/);
  assert.match(tests, /npm run test --workspaces --if-present/);
  const check = jobSource(testWorkflow, 'candidate');
  assert.match(check, /name: Release candidate check\n/);
  assert.match(check, /needs: \[plan, unit, source-tests\]\n    if: always\(\)/);
  assert.match(check, /\[ "\$BUILD" = success \]/);
});

test('main reuses only a recorded pull request qualification and still probes dependencies and seals docs', () => {
  const job = name => jobSource(testWorkflow, name);
  // Unknown or missing lanes fall back to the complete gate.
  assert.match(job('unit'), /Validate release candidate\n        if: needs.plan.outputs.lane != 'docs' && needs.plan.outputs.lane != 'reuse'/);
  assert.match(job('unit'), /Validate documentation candidate\n        if: needs.plan.outputs.lane == 'docs' \|\| needs.plan.outputs.lane == 'reuse'/);
  assert.match(job('e2e-shard'), /if: needs.plan.outputs.lane != 'docs' && needs.plan.outputs.lane != 'reuse'/);
  assert.match(job('dependencies'), /if: needs.plan.outputs.lane != 'docs'\n/);
  assert.match(job('unit'), /name: docs-\$\{\{ github\.sha \}\}/);
  // Only same-repository full-lane pull request runs record a tree, and never fail on it.
  const plan = job('plan');
  assert.match(plan, /fetch-depth: 0/);
  assert.match(plan, /github\.event_name == 'pull_request' &&\s+steps\.plan\.outputs\.lane == 'full' &&\s+github\.event\.pull_request\.head\.repo\.full_name == github\.repository/);
  assert.match(plan, /source-check-plan\.mjs record temp\/pr-qualification/);
  assert.match(plan, /name: \$\{\{ steps\.record\.outputs\.name \}\}/);
  assert.equal(plan.match(/continue-on-error: true/g)?.length, 2);
});

test('the OSS release train is serialized and uses pinned Trusted Publishing tooling', () => {
  assert.match(workflow, /concurrency:\s*\n\s+group: release-oss\s*\n\s+cancel-in-progress: false/);
  assert.match(workflow, /id-token: write/);
  assert.match(jobSource(workflow, 'mcp'), /NPM_CLIENT_VERSION: \d+\.\d+\.\d+\n/);
  assert.match(workflow, /npm publish --access public --provenance/);
  assert.match(workflow, /Validate manual publication confirmation[\s\S]*test "\$CONFIRM_RELEASE" = 'RELEASE_TYPEROLL_OSS'/);
});

test('the publishing npm client is installed offline from an archive with a recorded SHA-512', () => {
  const steps = stepsOf('mcp');
  const install = steps.find(step => step.startsWith('name: Install Trusted Publishing client\n'));
  assert.ok(install, 'client install step is missing');
  assert.match(install, /\n          NPM_CLIENT_SHA512: [a-f0-9]{128}\n/);
  assert.match(install, /curl --fail [^\n]*--proto '=https' [^\n]*"https:\/\/registry\.npmjs\.org\/npm\/-\/\$archive"\n/);
  assert.doesNotMatch(install, /--location|-L /);
  const check = install.indexOf('echo "$NPM_CLIENT_SHA512  $archive" | sha512sum --check --strict\n');
  const use = install.indexOf('npm install --global "./$archive" --ignore-scripts --offline');
  assert.ok(check > 0 && use > check, 'the archive is checked before it is installed');
  assert.match(install, /test "\$\(npm --version\)" = "\$NPM_CLIENT_VERSION"/);
  // No client is resolved by name or range, in this job or any other.
  assert.doesNotMatch(workflow, /npm install[^\n]* npm@|npx /);
  // The client is in place before any other step of the job runs npm.
  const firstNpm = steps.findIndex(step => /\bnpm (ci|view|publish|run)\b/.test(step));
  assert.ok(steps.indexOf(install) < firstNpm);
});

test('no release job restores or saves a dependency cache', () => {
  const setups = JOBS.flatMap(job => stepsOf(job).filter(step => step.startsWith('uses: actions/setup-node@')));
  assert.equal(setups.length, workflow.match(/uses: actions\/setup-node@/g).length);
  assert.ok(setups.length >= 6);
  for (const setup of setups) {
    assert.doesNotMatch(setup, /\n\s+cache(-dependency-path)?:/);
    assert.match(setup, /\n          package-manager-cache: false(?:\n|$)/);
  }
  assert.doesNotMatch(workflow, /uses: actions\/cache/);
  // The source gate still caches: it holds no publishing identity.
  assert.match(testWorkflow, /cache: 'npm'/);
  assert.doesNotMatch(testWorkflow, /id-token/);
});

test('MCP publication verifies npm before creating the release tag', () => {
  const publish = workflow.indexOf('- name: Publish MCP through npm OIDC');
  const verify = workflow.indexOf('- name: Verify MCP release');
  const tag = workflow.indexOf('- name: Create verified MCP tag');

  assert.ok(publish >= 0, 'publish step is missing');
  assert.ok(verify > publish, 'npm verification must follow publication');
  assert.ok(tag > verify, 'release tag must follow npm verification');
  assert.match(workflow, /dry_run:[\s\S]*?default: true/);
  assert.match(workflow, /PUBLISHED_SHA.*!=.*SOURCE_SHA/);
});

test('the release manifest waits for Core, MCP, docs and verified plugin assets', () => {
  const core = workflow.indexOf('\n  core:');
  const mcp = workflow.indexOf('\n  mcp:');
  const docs = workflow.indexOf('\n  docs:');
  const manifest = workflow.indexOf('\n  manifest:');
  assert.ok(core > 0 && mcp > core && docs > mcp && manifest > docs);
  assert.match(workflow, /mcp:[\s\S]*needs: plan/);
  assert.match(workflow, /docs:[\s\S]*needs: plan/);
  assert.match(jobSource(workflow, 'manifest'), /needs: \[plan, core, mcp, docs, plugins\]/);
  const plugins = jobSource(workflow, 'plugins');
  assert.match(plugins, /needs: \[plan, core, mcp\]/);
  assert.match(plugins, /ref: \$\{\{ needs\.plan\.outputs\.source_sha \}\}/);
  assert.match(plugins, /Publish and verify immutable plugin assets\n        if: github\.event_name != 'workflow_dispatch' \|\| inputs\.dry_run != true/);
  assert.match(plugins, /node scripts\/publish-plugin-assets\.mjs temp\/agent-plugins/);
  assert.match(workflow, /RELEASE_TYPEROLL_OSS/);
});

test('publication trusts the exact successful release-candidate source gate', () => {
  assert.doesNotMatch(workflow, /- name: Verify Core source/);
  assert.doesNotMatch(workflow, /npm run typecheck --workspace=@typeroll\/mcp-server/);
  assert.doesNotMatch(workflow, /npm test --workspace=@typeroll\/mcp-server/);
  assert.match(workflow, /Build and inspect MCP package[\s\S]*npm run build --workspace=@typeroll\/mcp-server/);
  assert.match(workflow, /Verify the bundle serves its release identity/);
});

test('docs reuse requires exact successful source proof before any publication', () => {
  assert.match(workflow, /qualified-docs\.mjs/);
  assert.match(workflow, /Verify qualified documentation before publication[\s\S]*release-artifact\.mjs verify/);
  assert.match(workflow, /run-id: \$\{\{ needs\.plan\.outputs\.tests_run_id \}\}/);
  assert.doesNotMatch(workflow, /--docs-only|prepare:migration|build:docs/);
  assert.match(testWorkflow, /--release-artifacts/);
  assert.match(testWorkflow, /name: docs-\$\{\{ github\.sha \}\}/);
  assert.doesNotMatch(testWorkflow, /needs: unit/);
  assert.match(testWorkflow, /release-dependencies\.mjs/);
});

test('an interrupted Core publication reuses the published bundle and never rebuilds over it', () => {
  const core = jobSource(workflow, 'core');
  const steps = ['Verify Core release version', 'Inspect published Worker bundle', 'Install build dependencies', 'Build the Worker bundle',
    'Verify the Worker bundle and its release contract', 'Verify the bundle serves its release identity', 'Attest Worker bundle build provenance',
    'Verify Worker bundle provenance', 'Create verified Core tag', 'Publish the Worker bundle on the Core release']
    .map(name => core.indexOf(`- name: ${name}\n`));
  assert.ok(steps.every((index, position) => index > 0 && (position === 0 || index > steps[position - 1])), String(steps));
  // The bundle is built from the commit the Core tag names.
  assert.match(core, /ref: \$\{\{ needs\.plan\.outputs\.core_source_sha \}\}/);
  for (const step of ['Install build dependencies', 'Build the Worker bundle', 'Verify the bundle serves its release identity']) {
    assert.match(core, new RegExp(`${step}\\n        if: steps\\.published\\.outputs\\.exists != 'true'\\n`));
  }
  // A release in an unknown state stops the run instead of publishing again.
  assert.match(core, /Could not safely determine whether release \$CORE_TAG exists/);
  assert.match(core, /carries only one of \$TARBALL and \$DESCRIPTOR/);
  // Every bundle, reused or new, is verified against the exact Core source.
  assert.match(core, /release-worker-bundle\.mjs verify --dir temp\/core-workers --source-sha "\$CORE_SOURCE_SHA" --core-tag "\$CORE_TAG"/);
  assert.match(core, /test "\$\(jq -r '\.bundle_digest' <<<"\$RELEASE"\)" = "\$BUNDLE_DIGEST"/);
  // The published asset must be the verified bytes.
  assert.match(core, /test "sha256:\$\(sha256sum "\$CHECK\/\$TARBALL" \| cut -d' ' -f1\)" = "\$BUNDLE_DIGEST"/);
  assert.doesNotMatch(core, /--clobber|gh release delete/);
});

test('Core provenance is attested before the tag and verified exactly as Cloud verifies it', () => {
  const core = jobSource(workflow, 'core');
  assert.match(core, /Attest Worker bundle build provenance\n        if: steps\.published\.outputs\.exists != 'true' && env\.PUBLISH == 'true'\n        uses: actions\/attest-build-provenance@[a-f0-9]{40}/);
  assert.match(core, /subject-path: temp\/core-workers\/\$\{\{ steps\.bundle\.outputs\.tarball \}\}/);
  assert.match(core, /gh attestation verify "temp\/core-workers\/\$TARBALL"\n\s+--repo "\$GITHUB_REPOSITORY"\n\s+--signer-workflow "\$GITHUB_REPOSITORY\/\.github\/workflows\/publish-mcp\.yml"\n\s+--source-ref refs\/heads\/main\n\s+--predicate-type https:\/\/slsa\.dev\/provenance\/v1\n\s+--deny-self-hosted-runners/);
  assert.match(core, /PUBLISH: \$\{\{ github\.event_name != 'workflow_dispatch' \|\| inputs\.dry_run != true \}\}/);
  assert.match(core, /Create verified Core tag\n        if: needs\.plan\.outputs\.publish_core == 'true' && env\.PUBLISH == 'true'/);
  // No container image is published any more.
  assert.doesNotMatch(workflow, /ghcr\.io|crane|docker\/|core-image/);
  assert.match(jobSource(workflow, 'manifest'), /--bundle "temp\/core-workers\/typeroll-core-\$\{\{ needs\.plan\.outputs\.core_version \}\}-workers\.json"/);
  assert.match(core, /name: core-workers-\$\{\{ needs\.plan\.outputs\.source_sha \}\}/);
});

test('documentation publication verifies its source without redeploying the retired host', () => {
  const deploy = workflow.indexOf('- name: Publish static documentation at typeroll.com/docs');
  const verify = workflow.indexOf('- name: Verify published documentation');
  assert.ok(deploy > 0 && verify > deploy);
  assert.match(workflow.slice(verify), /verify-live-docs\.mjs --source-sha/);
  assert.doesNotMatch(workflow, /pages deploy|old-docs-host|--redirects/);
});

test('unchanged packages do not reinstall build dependencies during publication', () => {
  const core = jobSource(workflow, 'core');
  assert.match(core, /Install build dependencies\n        if: steps\.published\.outputs\.exists != 'true'\n        run: \|\n          npm ci --ignore-scripts\n/);
  assert.match(workflow, /Install MCP build dependencies\n        if: needs\.plan\.outputs\.publish_mcp == 'true'/);
});

const JOBS = ['plan', 'core', 'mcp', 'plugins', 'registry', 'docs', 'manifest'];
// The steps of one job, each from its `- ` line up to the next step.
const stepsOf = job => jobSource(workflow, job).split(/\n      - /).slice(1);
const stepEnv = step => step.match(/\n        env:\n((?:          .+\n)+)/)?.[1] ?? '';

test('release checkouts keep no credentials and only tag pushes receive the token', () => {
  for (const job of JOBS) {
    const checkouts = stepsOf(job).filter(step => step.startsWith('uses: actions/checkout@'));
    assert.equal(checkouts.length, 1, job);
    assert.match(checkouts[0], /\n          persist-credentials: false(?:\n|$)/, job);
  }
  assert.equal(workflow.match(/uses: actions\/checkout@/g).length, JOBS.length);
  // No job-wide token: dependency code in build steps must not see it.
  for (const job of JOBS) assert.doesNotMatch(jobSource(workflow, job).split('\n    steps:\n')[0], /GH_TOKEN/, job);
  for (const [job, name] of [['core', 'Create verified Core tag'], ['mcp', 'Create verified MCP tag']]) {
    const pushes = stepsOf(job).filter(step => /git push/.test(step));
    assert.equal(pushes.length, 1, job);
    assert.ok(pushes[0].startsWith(`name: ${name}\n`), job);
    assert.match(stepEnv(pushes[0]), /GH_TOKEN: \$\{\{ github\.token \}\}/);
    assert.match(pushes[0], /echo "::add-mask::\$AUTH"/);
    // The credential lives only in this git process's environment.
    assert.match(pushes[0], /GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0='http\.https:\/\/github\.com\/\.extraheader' \\\n\s+GIT_CONFIG_VALUE_0="AUTHORIZATION: basic \$AUTH" git push origin "\$(CORE|MCP)_TAG"(?:\n|$)/);
  }
  assert.doesNotMatch(workflow, /git config (--global )?http|extraheader [^']|gh auth setup-git/);
  for (const job of JOBS) {
    for (const step of stepsOf(job).filter(step => /npm (ci|rebuild|run build)|build-plugins|release-worker-bundle\.mjs build|wrangler\.js dev/.test(step))) {
      assert.doesNotMatch(step, /GH_TOKEN|NODE_AUTH_TOKEN|secrets\./, `${job}: ${step.split('\n')[0]}`);
    }
  }
});

test('release installs run no dependency lifecycle scripts beyond the native binaries Core needs', () => {
  const installs = [...workflow.matchAll(/npm (?:ci|install)\b[^\n]*/g)].map(([line]) => line);
  assert.ok(installs.length >= 4);
  for (const line of installs) assert.match(line, /--ignore-scripts/, line);
  assert.deepEqual([...workflow.matchAll(/npm rebuild[^\n]*/g)].map(([line]) => line), ['npm rebuild esbuild workerd']);
  assert.match(jobSource(workflow, 'core'), /npm ci --ignore-scripts\n          npm rebuild esbuild workerd\n/);
  assert.match(jobSource(workflow, 'mcp'), /run: npm ci --ignore-scripts\n/);
  assert.match(jobSource(workflow, 'plugins'), /run: npm ci --ignore-scripts\n/);
});

test('the attested provenance commit contains the Core source the bundle records', () => {
  const core = jobSource(workflow, 'core');
  const check = core.indexOf('- name: Check the Core source is in the attested main history\n');
  const attest = core.indexOf('- name: Attest Worker bundle build provenance\n');
  assert.ok(check > core.indexOf('- name: Verify the Worker bundle and its release contract\n') && attest > check);
  assert.match(core.slice(check, attest), /if: steps\.published\.outputs\.exists != 'true' && env\.PUBLISH == 'true'\n        run: git merge-base --is-ancestor "\$CORE_SOURCE_SHA" "\$GITHUB_SHA"\n/);
  assert.match(core, /ref: \$\{\{ needs\.plan\.outputs\.core_source_sha \}\}\n          fetch-depth: 0\n/);
});

test('only the source plan reads pull requests, to bind a recorded qualification', () => {
  assert.match(jobSource(testWorkflow, 'plan'), /\n    permissions:\n      contents: read\n      actions: read\n      pull-requests: read\n/);
  assert.equal(testWorkflow.match(/pull-requests:/g).length, 1);
  assert.doesNotMatch(testWorkflow, /: write/);
});

test('main Tests no longer prebuild or push a Core container image', () => {
  assert.doesNotMatch(testWorkflow, /\n  image:|packages: write|core-image|Plan Core publication/);
  assert.match(testWorkflow, /^permissions:\n  contents: read\n  actions: read\n\njobs:/m);
});

test('the release train has no default token grant and each job requests only its own permissions', () => {
  assert.match(workflow, /^permissions: \{\}\n/m);
  const permissions = name => {
    const block = jobSource(workflow, name).match(/\n    permissions:\n((?:      [a-z-]+: (?:read|write)\n)+)/);
    assert.ok(block, `job ${name} must declare permissions`);
    return Object.fromEntries(block[1].trim().split('\n').map(line => line.trim().split(': ')));
  };
  assert.deepEqual(permissions('plan'), { contents: 'read', actions: 'read' });
  assert.deepEqual(permissions('core'), { contents: 'write', 'id-token': 'write', attestations: 'write', actions: 'read' });
  assert.deepEqual(permissions('mcp'), { contents: 'write', 'id-token': 'write' });
  assert.deepEqual(permissions('registry'), { contents: 'read', 'id-token': 'write' });
  assert.deepEqual(permissions('docs'), { contents: 'read', actions: 'read' });
  assert.deepEqual(permissions('manifest'), { contents: 'read' });
  // OIDC only for the Core bundle provenance, npm Trusted Publishing and the
  // MCP Registry namespace proof; only Core writes attestations.
  assert.equal(workflow.match(/id-token: write/g).length, 3);
  assert.equal(workflow.match(/attestations: write/g).length, 1);
});

test('every external action is pinned to a full commit SHA', () => {
  for (const source of [workflow, testWorkflow]) {
    for (const [, reference] of source.matchAll(/uses: ([^\s]+)/g)) {
      if (reference.startsWith('./')) continue;
      assert.match(reference, /^[\w.-]+\/[\w.-]+@[a-f0-9]{40}$/, reference);
    }
  }
});

test('documentation deploys with the locked uploader dependencies and no install scripts', () => {
  const docs = jobSource(workflow, 'docs');
  assert.doesNotMatch(workflow, /npx wrangler/);
  assert.match(docs, /cp packages\/portal\/src\/lib\/builds\/uploader-lock\.json "\$DEPLOYER\/package-lock\.json"/);
  assert.match(docs, /npm ci --prefix "\$DEPLOYER" --ignore-scripts/);
  assert.match(docs, /"\$WRANGLER" deploy --config packages\/docs-site\/wrangler\.jsonc/);
});

test('the MCP Registry listing follows npm, uses a verified pinned publisher and is idempotent', () => {
  const job = jobSource(workflow, 'registry');
  assert.match(job, /continue-on-error: true/);
  assert.match(job, /needs: \[plan, mcp\]/);
  assert.match(job, /needs\.plan\.outputs\.publish_mcp == 'true'/);
  assert.match(job, /inputs\.dry_run != true/);
  assert.match(job, /MCP_PUBLISHER_VERSION: v\d+\.\d+\.\d+\n/);
  assert.doesNotMatch(job, /releases\/latest/);
  assert.match(job, /cosign verify-blob/);
  assert.match(job, /--certificate-identity "https:\/\/github\.com\/modelcontextprotocol\/registry\/\.github\/workflows\/release\.yml@refs\/tags\/\$\{MCP_PUBLISHER_VERSION\}"/);
  assert.match(job, /test "\$NAME" = "\$\(jq -r \.mcpName package\.json\)"/);
  assert.match(job, /versions\/\$MCP_VERSION/);
  assert.match(job, /mcp-publisher" login github-oidc/);
  assert.ok(job.indexOf('listed=true') < job.indexOf('mcp-publisher" publish'));
});

test('all browser shards use the locked preinstalled runtime with bounded fail-closed validation', () => {
  const shards = jobSource(testWorkflow, 'e2e-shard');
  const lock = JSON.parse(readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8'));
  const version = lock.packages['node_modules/playwright'].version;
  assert(shards.includes(`mcr.microsoft.com/playwright:v${version}-noble@sha256:dcc5531e97840b9b5e794f2814476b21571c5124a3fca2267d73041f56e7580e`));
  assert(shards.includes(`PLAYWRIGHT_RUNTIME_VERSION: '${version}'`));
  assert.match(shards, /options: --init --ipc=host/);
  assert.match(shards, /timeout-minutes: 30/);
  assert.match(shards, /Verify the pinned browser runtime\n        timeout-minutes: 3/);
  assert(shards.includes("require('node:fs').chownSync(require('node:os').homedir(), process.getuid(), process.getgid())"));
  assert.match(shards, /actual !== process\.env\.PLAYWRIGHT_RUNTIME_VERSION/);
  assert.match(shards, /throw new Error/);
  assert.match(shards, /for \(const browserType of \[chromium, firefox, webkit\]\)/);
  assert.match(shards, /await browserType\.launch\(\)/);
  assert.match(shards, /node-version: '22\.23\.5'/);
  assert.match(shards, /run: npm ci/);
  assert.doesNotMatch(shards, /test:e2e:install|playwright install|continue-on-error|catch\s*\(/);
});
