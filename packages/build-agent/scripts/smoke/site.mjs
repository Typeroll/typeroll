// A minimal frozen publication source for the smoke test: no registry
// dependencies (npm ci runs offline), no media, a renderer that records
// whether it can reach the network, and a passing validation report.
const probe = `import net from 'node:net';
import dns from 'node:dns/promises';
export const connect = address => new Promise(resolve => {
  const socket = net.connect(443, address); socket.setTimeout(3000);
  socket.on('connect', () => { socket.destroy(); resolve('connected'); });
  socket.on('error', error => resolve('connect:' + error.code));
  socket.on('timeout', () => { socket.destroy(); resolve('timeout'); });
});
export async function networkProbe(host = 'coordinator.typeroll.test') {
  try { await dns.lookup(host); } catch (error) { return 'dns:' + (error.code ?? error.message); }
  return new Promise(resolve => {
    const socket = net.connect(443, host); socket.setTimeout(3000);
    socket.on('connect', () => { socket.destroy(); resolve('connected'); });
    socket.on('error', error => resolve('connect:' + error.code));
    socket.on('timeout', () => { socket.destroy(); resolve('timeout'); });
  });
}
`;

const media = `import fs from 'node:fs/promises';
import dns from 'node:dns/promises';
import { networkProbe } from './probe.mjs';
// Runs in the media step, which has network access by design.
export async function prepareMedia(publication, root) {
  const { address } = await dns.lookup('coordinator.typeroll.test');
  await fs.writeFile(root + '/.network-media.json', JSON.stringify({ result: await networkProbe(), address }));
  return [];
}
`;

const build = `import fs from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { connect, networkProbe } from './probe.mjs';
// Runs in the render step, which must have no network access.
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const publication = JSON.parse(await fs.readFile('/work/publication.json', 'utf8'));
const media = JSON.parse(await fs.readFile('/work/.network-media.json', 'utf8'));
// By name and by the address the media step resolved, so a missing resolver alone cannot pass.
const network = { media: media.result, render: await networkProbe(), render_by_address: await connect(media.address), uid: process.getuid() };
await fs.mkdir('/work/dist', { recursive: true });
await fs.writeFile('/work/dist/index.html', '<!doctype html><title>smoke</title>');
await fs.writeFile('/work/dist/network.json', 'SMOKE_NETWORK' + JSON.stringify(network) + 'END');
const tree = {};
for (const name of await fs.readdir('/work/dist')) { const bytes = await fs.readFile('/work/dist/' + name); tree[name] = { sha256: sha(bytes), size: bytes.length }; }
const digest = sha(JSON.stringify(Object.entries(tree).sort(([a], [b]) => a.localeCompare(b)).map(([name, f]) => [name, f.sha256, f.size])));
await fs.mkdir('/work/.publication-work', { recursive: true });
await fs.writeFile('/work/.publication-work/seo-report.json', JSON.stringify({ version: 1, publication_id: publication.publication_id,
  source_sha256: 'a'.repeat(64), configuration_sha256: 'b'.repeat(64), artifact_tree_sha256: digest, checked_pages: 1, passed: true,
  error_count: 0, warning_count: 0, errors: [], warnings: [] }));
console.log('rendered with network ' + JSON.stringify(network));
`;

export function smokeSite(publicationId) {
  return {
    'package.json': JSON.stringify({ name: 'smoke-site', version: '1.0.0', private: true, type: 'module', dependencies: { esbuild: 'file:vendor/esbuild' } }),
    'package-lock.json': JSON.stringify({ name: 'smoke-site', version: '1.0.0', lockfileVersion: 3, requires: true, packages: {
      '': { name: 'smoke-site', version: '1.0.0', dependencies: { esbuild: 'file:vendor/esbuild' } },
      'node_modules/esbuild': { resolved: 'vendor/esbuild', link: true },
      'vendor/esbuild': { name: 'esbuild', version: '0.0.0-smoke' } } }),
    // assets.mjs imports esbuild from the site's dependencies; this stand-in is never called without extensions.
    'vendor/esbuild/package.json': JSON.stringify({ name: 'esbuild', version: '0.0.0-smoke', type: 'module', main: 'index.js' }),
    'vendor/esbuild/index.js': "export async function build() { throw Error('not used in the smoke test'); }\n",
    'publication.json': JSON.stringify({ publication_id: publicationId, media: [], settings: {} }),
    'scripts/probe.mjs': probe, 'scripts/media.mjs': media, 'scripts/build.mjs': build,
  };
}
