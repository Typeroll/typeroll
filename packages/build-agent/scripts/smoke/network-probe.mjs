// Runs inside the agent image as a bubblewrap-mode step container on an agent
// network with internet access. As the root supervisor it first records what
// the container can reach (positive controls), then installs the executor's
// network rules exactly as a build does, and runs a probe in bubblewrap with
// the network shared, as the dependency and media steps run. It also starts
// the static uploader as the build user, as the executor does.
import dns from 'node:dns/promises';
import fs from 'node:fs/promises';
import https from 'node:https';
import net from 'node:net';
import { CONTAINER_BUILD_USER, defaultGateways, installAgentNetworkRules, runStep } from '/opt/typeroll-runner/executor.mjs';

const signal = new AbortController().signal;
const run = (binary, args, options = {}) => runStep(binary, args, { cwd: '/tmp', env: { PATH: process.env.PATH }, timeout: 60000, signal, ...options })
  .catch(error => { console.error(`SMOKE_STEP_FAILED ${binary} ${args.slice(0, 2).join(' ')}: ${error.message}\n${error.output ?? ''}`); throw error; });
const gateway = defaultGateways(await fs.readFile('/proc/net/route', 'utf8'))[0];
// The engine's host address, looked up once: a slow resolver must not look like a blocked connection. Linux engines may name none.
const hostAddress = (await Promise.all(['host.docker.internal', 'host.containers.internal'].map(name => dns.lookup(name, { family: 4 }).catch(() => null)))).find(Boolean)?.address;
const targets = { ...(hostAddress ? { host: [hostAddress, Number(process.env.SMOKE_HOST_PORT)] } : {}), gateway: [gateway, 22], private_10: ['10.0.0.1', 443], private_172: ['172.16.0.1', 443],
  private_192: ['192.168.1.1', 443], cgnat: ['100.64.0.1', 443], link_local: ['169.254.169.254', 80] };
const probe = `import dns from 'node:dns/promises'; import https from 'node:https'; import net from 'node:net'; import fs from 'node:fs';
const connect = (host, port) => new Promise(resolve => { const socket = net.connect(port, host); socket.setTimeout(4000);
  socket.on('connect', () => { socket.destroy(); resolve('connected'); }); socket.on('error', error => resolve('connect:' + error.code)); socket.on('timeout', () => { socket.destroy(); resolve('timeout'); }); });
const result = { uid: process.getuid() };
try { result.public_dns = (await dns.lookup('example.com')).address ? 'resolved' : 'empty'; } catch (error) { result.public_dns = 'dns:' + error.code; }
result.public_https = await new Promise(resolve => https.get('https://example.com/', { timeout: 8000 }, response => { response.resume(); resolve('status:' + response.statusCode); }).on('error', error => resolve('https:' + error.code)));
for (const [name, [host, port]] of Object.entries(${JSON.stringify(targets)})) result[name] = await connect(host, port);
fs.writeFileSync('/tmp/net/out.json', JSON.stringify(result));`;

const connect = (host, port) => new Promise(resolve => { const socket = net.connect(port, host); socket.setTimeout(4000);
  socket.on('connect', () => { socket.destroy(); resolve('connected'); }); socket.on('error', error => resolve('connect:' + error.code)); socket.on('timeout', () => { socket.destroy(); resolve('timeout'); }); });
const before = { public_dns: await dns.lookup('example.com').then(() => 'resolved', error => 'dns:' + error.code),
  public_https: await new Promise(resolve => https.get('https://example.com/', { timeout: 8000 }, response => { response.resume(); resolve('status:' + response.statusCode); }).on('error', error => resolve('https:' + error.code))) };
for (const [name, [host, port]] of Object.entries(targets)) before[name] = await connect(host, port);

const installed = await installAgentNetworkRules((binary, args) => run(binary, args), '/tmp/network-rules.nft');
await fs.mkdir('/tmp/net'); await fs.writeFile('/tmp/net/probe.mjs', probe);
await run('/usr/bin/bwrap', ['--unshare-all', '--unshare-user', '--share-net', '--die-with-parent', '--new-session', '--uid', '1000', '--gid', '1000', '--cap-drop', 'ALL',
  '--ro-bind', '/', '/', '--dir', '/proc', '--dev', '/dev', '--tmpfs', '/tmp', '--bind', '/tmp/net', '/tmp/net', '/usr/local/bin/node', '/tmp/net/probe.mjs']);
const after = JSON.parse(await fs.readFile('/tmp/net/out.json', 'utf8'));

// The uploader as the build user, in a sticky home, in this read-only container.
await fs.mkdir('/tmp/uploader'); await fs.chmod('/tmp/uploader', 0o1777);
await run(process.execPath, ['-e', "require('fs').writeFileSync('/tmp/uploader/uid', String(process.getuid()))"], { user: CONTAINER_BUILD_USER, cwd: '/tmp/uploader', env: { PATH: process.env.PATH, HOME: '/tmp/uploader' } });
await run(process.execPath, ['/opt/typeroll-runner/node_modules/wrangler/bin/wrangler.js', '--version'], { user: CONTAINER_BUILD_USER, cwd: '/tmp/uploader',
  env: { PATH: process.env.PATH, HOME: '/tmp/uploader', CI: 'true', WRANGLER_SEND_METRICS: 'false', WRANGLER_LOG_PATH: '/dev/null' } });
const uploader = { uid: Number(await fs.readFile('/tmp/uploader/uid', 'utf8')), wrangler: 'started' };
console.log('SMOKE_NETWORK_PROBE ' + JSON.stringify({ gateway, installed, before, after, uploader }));
