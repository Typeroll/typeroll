// Generate the container build context: the runner files the Cloudflare
// organization engine gets (cloudflareBuildFiles in packages/portal), the
// Dockerfile and image.json (Core version, context digest, claim capabilities).
//
// cloudflareBuildFiles is loaded from setup.ts itself through Vite, which
// resolves its `?raw` imports, so the agent image never forks executor source.
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { NODE_IMAGE, NODE_IMAGE_DIGEST, SECCOMP_PROFILE_FILE, bubblewrapSeccompProfile } from '../src/core/container.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const pkg = path.resolve(here, '..');
const repo = path.resolve(pkg, '../..');
const portal = path.join(repo, 'packages/portal');
export const CONTEXT_DIR = path.join(pkg, 'container/.context');

/** Files of the cloud engine the agent image does not need: its stdin mode takes origin, org and revision from the agent. */
const OMITTED = new Set(['engine.json', 'README.md', 'finalize.mjs']);

export async function runnerFiles() {
  process.env.TYPEROLL_SCHEDULER = 'off';
  const { createServer } = await import('vite');
  const { mcpServerSourceAlias } = await import(pathToFileURL(path.join(portal, 'mcp-server-source.mjs')).href);
  const server = await createServer({ root: portal, configFile: false, logLevel: 'error', appType: 'custom',
    server: { middlewareMode: true, hmr: false, watch: null }, resolve: { alias: [mcpServerSourceAlias] }, optimizeDeps: { noDiscovery: true, include: [] } });
  try {
    const { cloudflareBuildFiles } = await server.ssrLoadModule('/src/lib/builds/setup.ts');
    return Object.fromEntries(Object.entries(cloudflareBuildFiles('', '', '')).filter(([name]) => !OMITTED.has(name)));
  } finally { await server.close(); }
}

export const contextDigest = files => createHash('sha256').update(JSON.stringify(Object.entries(files).sort(([a], [b]) => a.localeCompare(b))
  .map(([name, content]) => [name, createHash('sha256').update(content).digest('hex')]))).digest('hex');

/**
 * A release image must start from the pinned Node index digest, and the
 * Dockerfile's own default must name the same one, so a hand build cannot
 * drift either.
 */
export function assertReleaseImage(image, dockerfile) {
  if (!/^sha256:[a-f0-9]{64}$/.test(image.node_image_digest ?? '')) throw Error('Release builds need the Node base image digest (TYPEROLL_NODE_IMAGE_DIGEST or the pinned default).');
  const fallback = /^ARG NODE_IMAGE=(\S+)$/m.exec(dockerfile)?.[1];
  if (fallback !== `${NODE_IMAGE}@${image.node_image_digest}`) throw Error(`The Dockerfile's NODE_IMAGE default (${fallback ?? 'missing'}) is not ${NODE_IMAGE}@${image.node_image_digest}.`);
}

export async function generateContext(target = CONTEXT_DIR, { release = false } = {}) {
  const files = await runnerFiles();
  const { CLAIM_CAPABILITIES } = await import(pathToFileURL(path.join(portal, 'src/lib/builds/executor.mjs')).href);
  const { BUILD_RUNTIME } = await import(pathToFileURL(path.join(portal, 'src/lib/builds/contract.mjs')).href);
  const releaseSource = await fs.readFile(path.join(repo, 'packages/shared/src/release.ts'), 'utf8');
  const coreVersion = releaseSource.match(/export const CORE_VERSION = '([^']+)'/)?.[1];
  if (!coreVersion || !CLAIM_CAPABILITIES || !files['executor.mjs']?.includes('--claimed-job-stdin')) throw Error('Core sources are missing what the agent image needs');
  const dockerfile = await fs.readFile(path.join(pkg, 'container/Dockerfile'), 'utf8');
  // The app version is part of the digest, so an updated app always builds its own image.
  const digest = contextDigest({ 'app-version': JSON.parse(await fs.readFile(path.join(pkg, 'package.json'), 'utf8')).version, ...Object.fromEntries(Object.entries(files).map(([name, content]) => [`runner/${name}`, content])), Dockerfile: dockerfile });
  await fs.rm(target, { recursive: true, force: true });
  await fs.mkdir(path.join(target, 'runner'), { recursive: true });
  for (const [name, content] of Object.entries(files)) await fs.writeFile(path.join(target, 'runner', name), content);
  await fs.writeFile(path.join(target, 'Dockerfile'), dockerfile);
  const appVersion = JSON.parse(await fs.readFile(path.join(pkg, 'package.json'), 'utf8')).version;
  const image = { app_version: appVersion, core_version: coreVersion, node_version: BUILD_RUNTIME, context_sha256: digest, capabilities: CLAIM_CAPABILITIES,
    node_image_digest: NODE_IMAGE_DIGEST };
  if (release) assertReleaseImage(image, dockerfile);
  await fs.writeFile(path.join(target, 'image.json'), JSON.stringify(image, null, 2) + '\n');
  // Read by the engine when a bubblewrap step starts; not part of the image.
  const seccomp = bubblewrapSeccompProfile(JSON.parse(await fs.readFile(path.join(pkg, 'container/seccomp-default.json'), 'utf8')));
  await fs.writeFile(path.join(target, SECCOMP_PROFILE_FILE), JSON.stringify(seccomp, null, 2) + '\n');
  return { target, image, files: Object.keys(files) };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { target, image, files } = await generateContext(CONTEXT_DIR, { release: process.argv.includes('--release') });
  console.log(`Container context for typeroll-build-agent:${image.app_version} (Core ${image.core_version}, ${image.context_sha256.slice(0, 12)}, ${NODE_IMAGE}@${image.node_image_digest}) in ${path.relative(process.cwd(), target) || '.'}: ${files.length} runner files`);
}
