#!/usr/bin/env node
// Packages the headless agent for Linux servers: one archive per architecture
// with the command line agent, the build image context and the official Node
// runtime (pinned by SHA-256). No Electron and no desktop libraries.
//
//   node packages/build-agent/scripts/package-headless.mjs [--arch x64|arm64]
//
// Run `node scripts/build.mjs --release` first: it generates container/.context.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { NODE_IMAGE } from '../src/core/container.mjs';
import { downloadVerified } from '../src/core/setup/runtimes.mjs';

const pkg = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NODE = '22.23.5';
const node = (arch, size, sha256) => ({ name: `Node ${NODE} (linux-${arch})`, version: NODE, size, sha256, url: `https://nodejs.org/dist/v${NODE}/node-v${NODE}-linux-${arch}.tar.gz` });
/** Node's own builds, from https://nodejs.org/dist/v22.23.5/SHASUMS256.txt. The same version as the agent image. */
export const NODE_RUNTIMES = {
  x64: node('x64', 56_856_114, 'c54118104acc524633b5abe106bbf44a53126ec8b4e5fa105cb92b5d7de8a1a1'),
  arm64: node('arm64', 56_713_682, '8bd3dc69eee8f3f226315a80d7d1d4faccf217a4c8fae500168ac2e38f3bdba3'),
};

export const headlessName = (version, arch) => `typeroll-build-agent-${version}-linux-${arch}`;

/** Starts the bundled Node whatever the directory is called or linked from. */
export const LAUNCHER = `#!/bin/sh
set -eu
self=$(readlink -f -- "$0")
root=$(dirname -- "$(dirname -- "$self")")
exec "$root/runtime/node" "$root/app/bin/typeroll-build-agent.mjs" "$@"
`;

/** Write the archive's directory: launcher, runtime and the agent without Electron. */
export async function assemble(target, { source = pkg, runtime }) {
  await fs.rm(target, { recursive: true, force: true });
  await fs.mkdir(path.join(target, 'bin'), { recursive: true });
  await fs.writeFile(path.join(target, 'bin/typeroll-build-agent'), LAUNCHER, { mode: 0o755 });
  const app = path.join(target, 'app');
  const { name, version, license, type } = JSON.parse(await fs.readFile(path.join(source, 'package.json'), 'utf8'));
  await fs.mkdir(path.join(app, 'container'), { recursive: true });
  await fs.writeFile(path.join(app, 'package.json'), JSON.stringify({ name, version, private: true, license, type }, null, 2) + '\n');
  await fs.cp(path.join(source, 'bin'), path.join(app, 'bin'), { recursive: true });
  await fs.cp(path.join(source, 'src/core'), path.join(app, 'src/core'), { recursive: true });
  await fs.cp(path.join(source, 'container/.context'), path.join(app, 'container/.context'), { recursive: true });
  await fs.copyFile(path.resolve(pkg, '../../LICENSE'), path.join(target, 'LICENSE'));
  await fs.mkdir(path.join(target, 'runtime'));
  if (runtime) {
    await fs.copyFile(path.join(runtime, 'bin/node'), path.join(target, 'runtime/node'));
    await fs.chmod(path.join(target, 'runtime/node'), 0o755);
    await fs.copyFile(path.join(runtime, 'LICENSE'), path.join(target, 'runtime/LICENSE'));
  }
}

/** The archive's owner, for GNU tar and the bsdtar of macOS. */
export const archiveOwner = (platform = process.platform) => platform === 'darwin' ? ['--uid', '0', '--gid', '0', '--uname', 'root', '--gname', 'root'] : ['--owner=0', '--group=0', '--numeric-owner'];

async function main() {
  const { values } = parseArgs({ options: { arch: { type: 'string' } } });
  const archs = values.arch ? [values.arch] : Object.keys(NODE_RUNTIMES);
  if (!NODE_IMAGE.includes(`node:${NODE}-`)) throw Error(`The headless runtime is Node ${NODE}, but the agent image is ${NODE_IMAGE}.`);
  const { version } = JSON.parse(await fs.readFile(path.join(pkg, 'package.json'), 'utf8'));
  const image = JSON.parse(await fs.readFile(path.join(pkg, 'container/.context/image.json'), 'utf8').catch(() => '{}'));
  if (image.app_version !== version) throw Error('Run `node scripts/build.mjs --release` first.');
  const dist = path.join(pkg, 'dist'), work = path.join(dist, 'headless');
  await fs.mkdir(work, { recursive: true });
  for (const arch of archs) {
    const pin = NODE_RUNTIMES[arch];
    if (!pin) throw Error('--arch must be x64 or arm64');
    const archive = path.join(work, `node-${arch}.tar.gz`), runtime = path.join(work, `node-${arch}`), name = headlessName(version, arch);
    await downloadVerified(pin, archive);
    await fs.rm(runtime, { recursive: true, force: true });
    await fs.mkdir(runtime);
    const inside = `node-v${NODE}-linux-${arch}`;
    execFileSync('tar', ['-xzf', archive, '-C', runtime, '--strip-components=1', `${inside}/bin/node`, `${inside}/LICENSE`]);
    await assemble(path.join(work, name), { runtime });
    // Owned by root in the archive: unpacked with sudo, no other user of that computer owns a file.
    execFileSync('tar', [...archiveOwner(), '-czf', path.join(dist, `${name}.tar.gz`), '-C', work, name], { env: { ...process.env, COPYFILE_DISABLE: '1' } });
    console.log(`Packaged dist/${name}.tar.gz`);
  }
  await fs.rm(work, { recursive: true, force: true });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(`package-headless: ${error.message}`); process.exitCode = 1; });
}
