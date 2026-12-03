#!/usr/bin/env node
// Builds, signs and notarizes the macOS Build Agent on the Mac mini and adds it
// to the draft release build-agent-v<version> that
// .github/workflows/build-agent-release.yml created from main. macOS release
// builds are never made in GitHub Actions: the Developer ID identity stays in
// the Mac mini's signing keychain.
//
//   node packages/build-agent/scripts/release-macos.mjs --version <x.y.z> [--publish] [--dry-run]
//
// Run it through the signing wrapper, which unlocks the signing keychain and
// provides the notarization credential (APPLE_ID, APPLE_APP_SPECIFIC_PASSWORD,
// APPLE_TEAM_ID, or APPLE_API_KEY, APPLE_API_KEY_ID, APPLE_API_ISSUER). The
// script refuses to run unless: this is macOS; the checkout is clean and at
// the commit the draft release targets; the draft exists and is still a
// draft; the commit is on main; and none of the macOS files are on the
// release yet. It installs exactly the locked dependencies first, without
// running their install scripts and without credentials in the environment. It never replaces an asset. Every .app it built must verify as signed by Autopilot
// Sverige AB and notarized before anything is uploaded. With --publish it then
// publishes the draft (never marked latest), which makes the version
// available to every platform at once.
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { APPLE_TEAM_ID, PUBLISHER, macSignature } from '../src/core/signature.mjs';
import { releaseTag } from '../src/core/updates.mjs';
import { stableVersion } from '../src/core/versions.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const pkg = path.resolve(here, '..');
const repo = path.resolve(pkg, '../..');
export const REPOSITORY = 'Typeroll/typeroll';
export const SIGNING_IDENTITY = `${PUBLISHER} (${APPLE_TEAM_ID})`;

/** The files of a macOS build that go on the release: installers, their blockmaps and latest-mac.yml. */
export const macReleaseFile = name => /\.(dmg|zip)$/.test(name) || /\.(dmg|zip)\.blockmap$/.test(name) || name === 'latest-mac.yml';

/** Why the draft cannot take these files, or null: it must be a draft for this tag and commit, without any of them. */
export function releaseConflict(release, { tag, commit, files }) {
  if (!release) return `The draft release ${tag} does not exist; run the Build agent release workflow from main first.`;
  if (release.tagName !== tag) return `The release is ${release.tagName}, not ${tag}.`;
  if (release.isDraft !== true) return `${tag} is already published; its files are never replaced.`;
  if (release.targetCommitish !== commit) return `${tag} was built from ${release.targetCommitish}, not ${commit}; check out that commit.`;
  const existing = new Set((release.assets ?? []).map(asset => asset.name));
  const clashes = files.filter(name => existing.has(name));
  if (clashes.length) return `${tag} already has ${clashes.join(', ')}; assets are never overwritten.`;
  return null;
}

/** The notarization credential electron-builder uses, or what is missing. */
export function notarizationMissing(env) {
  if (env.APPLE_API_KEY && env.APPLE_API_KEY_ID && env.APPLE_API_ISSUER) return null;
  if (env.APPLE_ID && env.APPLE_APP_SPECIFIC_PASSWORD && env.APPLE_TEAM_ID === APPLE_TEAM_ID) return null;
  return `Notarization needs APPLE_ID, APPLE_APP_SPECIFIC_PASSWORD and APPLE_TEAM_ID=${APPLE_TEAM_ID} (or APPLE_API_KEY, APPLE_API_KEY_ID and APPLE_API_ISSUER); run this through the signing wrapper.`;
}

/** The environment for dependencies and the context build: no credential. Install scripts do not run at all. */
export const withoutCredentials = env => Object.fromEntries(Object.entries(env).filter(([name]) => !/^(APPLE_|CSC_|WIN_CSC_|OP_|GH_|GITHUB_|NPM_TOKEN|NODE_AUTH_TOKEN)|TOKEN|SECRET|PASSWORD|API_?KEY/i.test(name)));

/** Run a command; its trimmed output, or '' when the output goes to the terminal (execFileSync then returns null). */
export const run = (binary, args, options = {}) => (execFileSync(binary, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], ...options }) ?? '').trim();

/** The environment electron-builder packages in: of all credentials, only the ones that sign and notarize. */
export const signingEnvironment = env => ({ ...withoutCredentials(env), ...Object.fromEntries(Object.entries(env).filter(([name]) => /^(APPLE_|CSC_)/.test(name))), CSC_NAME: env.CSC_NAME ?? SIGNING_IDENTITY, CSC_IDENTITY_AUTO_DISCOVERY: 'true' });

async function main() {
  const { values } = parseArgs({ options: { version: { type: 'string' }, publish: { type: 'boolean' }, 'dry-run': { type: 'boolean' } } });
  const version = values.version, tag = releaseTag(version);
  if (process.platform !== 'darwin') throw Error('macOS releases are built on the Mac mini.');
  if (!stableVersion(version)) throw Error('--version must be MAJOR.MINOR.PATCH.');
  const actual = JSON.parse(await fs.readFile(path.join(pkg, 'package.json'), 'utf8')).version;
  if (actual !== version) throw Error(`packages/build-agent/package.json is ${actual}, not ${version}.`);
  if (run('git', ['-C', repo, 'status', '--porcelain'])) throw Error('The checkout has changes; release only a clean checkout.');
  const commit = run('git', ['-C', repo, 'rev-parse', 'HEAD']);
  const missing = notarizationMissing(process.env);
  if (missing) throw Error(missing);

  const view = spawnSync('gh', ['release', 'view', tag, '--repo', REPOSITORY, '--json', 'tagName,isDraft,targetCommitish,assets'], { encoding: 'utf8' });
  const release = view.status === 0 ? JSON.parse(view.stdout) : null;
  const precheck = releaseConflict(release, { tag, commit, files: [] });
  if (precheck) throw Error(precheck);

  // Only what main contains is signed, with exactly the locked dependencies.
  run('git', ['-C', repo, 'fetch', '--quiet', `https://github.com/${REPOSITORY}.git`, 'main']);
  if (spawnSync('git', ['-C', repo, 'merge-base', '--is-ancestor', commit, 'FETCH_HEAD']).status !== 0) throw Error(`${commit} is not on ${REPOSITORY} main.`);
  run('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: repo, stdio: 'inherit', env: withoutCredentials(process.env) });
  if (run('git', ['-C', repo, 'status', '--porcelain'])) throw Error('Installing the locked dependencies changed the checkout.');

  const dist = path.join(pkg, 'dist');
  await fs.rm(dist, { recursive: true, force: true });
  run(process.execPath, [path.join(pkg, 'scripts/build.mjs'), '--release'], { stdio: 'inherit', env: withoutCredentials(process.env) });
  run(process.execPath, [path.join(repo, 'node_modules/electron-builder/cli.js'), '--config', 'electron-builder.config.cjs', '--mac', '--publish', 'never'],
    { cwd: pkg, stdio: 'inherit', env: signingEnvironment(process.env) });

  // Every app electron-builder made (one per architecture) must be signed by the team and notarized.
  const apps = [];
  for (const entry of await fs.readdir(dist, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.startsWith('mac')) continue;
    for (const inner of await fs.readdir(path.join(dist, entry.name))) if (inner.endsWith('.app')) apps.push(path.join(dist, entry.name, inner));
  }
  if (!apps.length) throw Error('electron-builder made no macOS app.');
  for (const app of apps) {
    const signature = await macSignature(app);
    if (!signature.ok) throw Error(`${path.relative(pkg, app)}: ${signature.reason}`);
  }
  const files = (await fs.readdir(dist)).filter(macReleaseFile).sort();
  if (!files.includes('latest-mac.yml') || !files.some(name => name.endsWith('.zip'))) throw Error('The build has no latest-mac.yml or zip; automatic updates need both.');

  const latest = JSON.parse(run('gh', ['release', 'view', tag, '--repo', REPOSITORY, '--json', 'tagName,isDraft,targetCommitish,assets']));
  const conflict = releaseConflict(latest, { tag, commit, files });
  if (conflict) throw Error(conflict);
  console.log(`Verified ${apps.length} app(s) signed by ${SIGNING_IDENTITY} and notarized. Files for ${tag}: ${files.join(', ')}`);
  if (values['dry-run']) { console.log('Dry run: nothing uploaded.'); return; }
  // No --clobber: gh refuses an asset name that exists, and the check above already found none.
  run('gh', ['release', 'upload', tag, '--repo', REPOSITORY, ...files.map(name => path.join(dist, name))], { stdio: 'inherit' });
  if (values.publish) {
    run('gh', ['release', 'edit', tag, '--repo', REPOSITORY, '--draft=false', '--latest=false'], { stdio: 'inherit' });
    console.log(`Published ${tag} (not marked latest).`);
  } else console.log(`Uploaded to the draft ${tag}. Publish it with --publish once the release is approved.`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(`release-macos: ${error.message}`); process.exitCode = 1; });
}
