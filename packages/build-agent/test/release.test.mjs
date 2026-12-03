// Packaging and release: Electron fuses and entitlements, the publisher the
// updater checks, the release workflow and the macOS release script.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import YAML from 'yaml';
import { macReleaseFile, notarizationMissing, releaseConflict, run, signingEnvironment, withoutCredentials } from '../scripts/release-macos.mjs';

const require = createRequire(import.meta.url);
const read = name => fs.readFile(new URL(name, import.meta.url), 'utf8');

test('the packaged app flips the six fuses in afterPack', async () => {
  const { FuseV1Options, FuseVersion } = require('@electron/fuses');
  const hook = require('../scripts/fuses.cjs');
  assert.deepEqual({ ...hook.FUSES }, { RunAsNode: false, EnableNodeOptionsEnvironmentVariable: false, EnableNodeCliInspectArguments: false, OnlyLoadAppFromAsar: true, EnableEmbeddedAsarIntegrityValidation: true, EnableCookieEncryption: true });
  const config = hook.fuseConfig();
  assert.equal(config.version, FuseVersion.V1);
  assert.equal(config[FuseV1Options.RunAsNode], false);
  assert.equal(config[FuseV1Options.EnableNodeOptionsEnvironmentVariable], false);
  assert.equal(config[FuseV1Options.EnableNodeCliInspectArguments], false);
  assert.equal(config[FuseV1Options.OnlyLoadAppFromAsar], true);
  assert.equal(config[FuseV1Options.EnableEmbeddedAsarIntegrityValidation], true);
  assert.equal(config[FuseV1Options.EnableCookieEncryption], true);
  const flipped = [];
  await hook({ appOutDir: '/out', electronPlatformName: 'darwin', packager: { addElectronFuses: async (context, fuses) => { flipped.push(fuses); } } });
  assert.deepEqual(flipped, [config]);
  const builder = require('../electron-builder.config.cjs');
  assert.equal(builder.afterPack, './scripts/fuses.cjs');
  assert.equal(builder.asar, true, 'OnlyLoadAppFromAsar needs the app in app.asar');
});

test('macOS entitlements are minimal: JIT only, never disable-library-validation', async () => {
  const builder = require('../electron-builder.config.cjs');
  assert.equal(builder.mac.hardenedRuntime, true);
  assert.equal(builder.mac.entitlements, 'build/entitlements.mac.plist');
  assert.equal(builder.mac.entitlementsInherit, 'build/entitlements.mac.plist');
  const plist = await read('../build/entitlements.mac.plist');
  assert.deepEqual([...plist.matchAll(/<key>([^<]+)<\/key>/g)].map(match => match[1]), ['com.apple.security.cs.allow-jit']);
  assert.doesNotMatch(plist.replace(/<!--[\s\S]*?-->/g, ''), /disable-library-validation|allow-unsigned-executable-memory|allow-dyld-environment-variables/);
  // The repository ignores build/ folders; this one is source and must be committed.
  const { spawnSync } = await import('node:child_process');
  const ignored = spawnSync('git', ['check-ignore', '-q', 'build/entitlements.mac.plist'], { cwd: new URL('..', import.meta.url) });
  assert.equal(ignored.status, 1, 'build/entitlements.mac.plist is not git-ignored');
});

test('release files have no spaces, which GitHub would rename behind latest*.yml', () => {
  const builder = require('../electron-builder.config.cjs');
  for (const name of [builder.artifactName, builder.nsis.artifactName]) assert.match(name, /^[\w.${}-]+$/);
  for (const target of ['mac', 'dmg', 'win', 'linux', 'deb']) assert.equal(builder[target].artifactName, undefined, target);
  assert.match(builder.artifactName, /\$\{arch\}/, 'one file per architecture');
});

test('the Linux packages have a safe executable name and declare the libraries they need', () => {
  const builder = require('../electron-builder.config.cjs');
  assert.match(builder.linux.executableName, /^[a-z-]+$/, 'the scoped package name cannot be packaged');
  assert.equal(builder.deb.packageName, 'typeroll-build-agent');
  for (const name of ['libgtk-3-0', 'libnss3', 'libsecret-1-0', 'libasound2t64 | libasound2', 'libgbm1']) assert.ok(builder.deb.depends.includes(name), name);
});

test('electron-updater checks every Windows installer against the publisher', () => {
  const builder = require('../electron-builder.config.cjs');
  assert.deepEqual(builder.publish.publisherName, ['Autopilot Sverige AB'], 'written to app-update.yml whatever signs the build');
  assert.deepEqual(builder.win.signtoolOptions.publisherName, ['Autopilot Sverige AB']);
  assert.notEqual(builder.win.verifyUpdateCodeSignature, false);
});

test('a clean npm ci can build the image context: vite is a declared dependency', async () => {
  const pkg = JSON.parse(await read('../package.json'));
  assert.match(await read('../scripts/build.mjs'), /import\('vite'\)/);
  assert.equal(pkg.devDependencies.vite, '8.3.8');
  assert.equal(pkg.devDependencies['@electron/fuses'], '1.8.0');
  const lock = JSON.parse(await read('../../../package-lock.json'));
  assert.equal(lock.packages['packages/build-agent'].devDependencies.vite, '8.3.8');
  assert.equal(lock.packages['node_modules/vite'].version, '8.3.8');
  assert.match(pkg.scripts.package, /scripts\/build\.mjs --release/, 'packages are release builds: the pinned base image is required');
});

test('the release workflow runs only from main, keeps secrets per job in a protected environment, never replaces a release and builds no macOS', async () => {
  const text = await read('../../../.github/workflows/build-agent-release.yml');
  const workflow = YAML.parse(text);
  assert.deepEqual(workflow.permissions, {});
  assert.deepEqual(Object.keys(workflow.jobs).sort(), ['linux', 'preflight', 'publish', 'windows']);
  for (const [name, job] of Object.entries(workflow.jobs)) {
    assert.match(job.if.replace(/^!cancelled\(\) && /, ''), /^github\.ref == 'refs\/heads\/main'(?: && inputs\.windows$| && needs\.|$)/, name);
    assert.doesNotMatch(String(job['runs-on']), /macos/, name);
  }
  assert.doesNotMatch(text, /--clobber/);
  assert.doesNotMatch(text, /APPLE_|BUILD_AGENT_MAC_|CSC_LINK: \$\{\{ secrets\.BUILD_AGENT_MAC/);
  // Secrets only in the Windows job, which runs in the protected environment and fails without them.
  const secretJobs = Object.entries(workflow.jobs).filter(([, job]) => JSON.stringify(job).includes('secrets.')).map(([name]) => name);
  assert.deepEqual(secretJobs, ['windows']);
  assert.equal(workflow.jobs.windows.environment, 'build-agent-release');
  assert.equal(workflow.jobs.publish.environment, 'build-agent-release');
  const required = workflow.jobs.windows.steps.find(step => step.name === 'Require the Windows signing secrets');
  assert.match(required.run, /exit 1/);
  assert.ok(workflow.jobs.windows.steps.indexOf(required) < workflow.jobs.windows.steps.findIndex(step => step.name === 'Package and sign'));
  assert.ok(workflow.jobs.windows.steps.some(step => /Get-AuthenticodeSignature/.test(step.run ?? '')), 'the installer signature is checked');
  // Linux: installers only, never latest-linux.yml.
  const linuxUpload = workflow.jobs.linux.steps.find(step => String(step.uses).startsWith('actions/upload-artifact'));
  assert.deepEqual(linuxUpload.with.path.trim().split('\n').map(line => line.trim()), ['packages/build-agent/dist/*.AppImage', 'packages/build-agent/dist/*.deb', 'packages/build-agent/dist/*.tar.gz']);
  assert.equal(workflow.jobs.linux.environment, undefined);
  // Existing releases and tags are refused before anything is built, and again before publishing.
  for (const job of ['preflight', 'publish']) {
    const run = workflow.jobs[job].steps.map(step => step.run ?? '').join('\n');
    assert.match(run, /gh release view "\$tag"[^\n]*&& *echo|if gh release view "\$tag"/, job);
    assert.match(run, /git\/ref\/tags\/\$tag/, job);
  }
  const publish = workflow.jobs.publish.steps.at(-1).run;
  assert.match(publish, /gh release create "\$tag" artifacts\/\* [^\n]*--draft/);
  assert.match(publish, /--latest=false/);
  assert.match(publish, /latest-linux\*\.yml/);
  assert.deepEqual(workflow.jobs.publish.needs, ['preflight', 'windows', 'linux']);
  // Windows is left out only by choice: a failed Windows build publishes nothing, and no unsigned Windows file slips in.
  assert.equal(workflow.on.workflow_dispatch.inputs.windows.default, true);
  assert.match(workflow.jobs.publish.if, /needs\.preflight\.result == 'success' && needs\.linux\.result == 'success'\s+&& \(needs\.windows\.result == 'success' \|\| \(!inputs\.windows && needs\.windows\.result == 'skipped'\)\)$/);
  assert.match(publish, /if \[ "\$WINDOWS" != true \]; then for file in artifacts\/\*\.exe artifacts\/latest\.yml/);
  assert.ok(workflow.jobs.linux.steps.some(step => /package-headless\.mjs/.test(step.run ?? '')), 'the headless agent is packaged');
});

test('the macOS release script never overwrites a release asset and publishes only a verified draft', () => {
  const draft = { tagName: 'build-agent-v0.2.0', isDraft: true, targetCommitish: 'a'.repeat(40), assets: [{ name: 'Typeroll-Build-Agent-0.2.0.exe' }, { name: 'latest.yml' }] };
  const files = ['Typeroll Build Agent-0.2.0-arm64-mac.zip', 'latest-mac.yml'];
  assert.equal(releaseConflict(draft, { tag: 'build-agent-v0.2.0', commit: 'a'.repeat(40), files }), null);
  assert.match(releaseConflict({ ...draft, assets: [...draft.assets, { name: 'latest-mac.yml' }] }, { tag: 'build-agent-v0.2.0', commit: 'a'.repeat(40), files }), /never overwritten/);
  assert.match(releaseConflict({ ...draft, isDraft: false }, { tag: 'build-agent-v0.2.0', commit: 'a'.repeat(40), files }), /already published/);
  assert.match(releaseConflict(draft, { tag: 'build-agent-v0.2.0', commit: 'b'.repeat(40), files }), /check out that commit/);
  assert.match(releaseConflict(null, { tag: 'build-agent-v0.2.0', commit: 'a', files }), /does not exist/);
  assert.deepEqual(['a.dmg', 'a.dmg.blockmap', 'a.zip', 'a.zip.blockmap', 'latest-mac.yml', 'builder-debug.yml', 'latest-linux.yml', 'mac-arm64'].filter(macReleaseFile), ['a.dmg', 'a.dmg.blockmap', 'a.zip', 'a.zip.blockmap', 'latest-mac.yml']);
  assert.equal(notarizationMissing({ APPLE_ID: 'a', APPLE_APP_SPECIFIC_PASSWORD: 'b', APPLE_TEAM_ID: '3P6C9JLJ62' }), null);
  assert.match(notarizationMissing({ APPLE_ID: 'a', APPLE_APP_SPECIFIC_PASSWORD: 'b', APPLE_TEAM_ID: 'OTHER' }), /APPLE_TEAM_ID=3P6C9JLJ62/);
  assert.match(notarizationMissing({}), /signing wrapper/);
  assert.deepEqual(withoutCredentials({ PATH: '/bin', HOME: '/h', APPLE_ID: 'a', APPLE_APP_SPECIFIC_PASSWORD: 'b', CSC_NAME: 'c', GH_TOKEN: 'd', OP_SERVICE_ACCOUNT_TOKEN: 'e', NPM_TOKEN: 'f' }), { PATH: '/bin', HOME: '/h' }, 'dependency install scripts never see a credential');
});

test('the macOS release script runs commands whose output goes to the terminal, installs without scripts and packages without other credentials', async () => {
  assert.equal(run(process.execPath, ['-e', ''], { stdio: 'inherit' }), '', 'execFileSync returns null there');
  assert.equal(run(process.execPath, ['-e', 'console.log(" out ")']), 'out');
  assert.deepEqual(signingEnvironment({ PATH: '/bin', APPLE_ID: 'a', APPLE_APP_SPECIFIC_PASSWORD: 'p', CSC_NAME: 'identity', CLOUDFLARE_API_TOKEN: 'x', SOME_API_KEY: 'y', GH_TOKEN: 'b', OP_SERVICE_ACCOUNT_TOKEN: 'c', NPM_TOKEN: 'd' }),
    { PATH: '/bin', APPLE_ID: 'a', APPLE_APP_SPECIFIC_PASSWORD: 'p', CSC_NAME: 'identity', CSC_IDENTITY_AUTO_DISCOVERY: 'true' });
  const source = await read('../scripts/release-macos.mjs');
  assert.match(source, /run\('npm', \['ci', '--ignore-scripts'/);
  assert.match(source, /'scripts\/build\.mjs'\), '--release'\], \{ stdio: 'inherit', env: withoutCredentials\(process\.env\) \}/);
});
