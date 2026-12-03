import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { CAPABILITIES_LABEL, CONTEXT_LABEL, NETWORK_LABEL, PINNED_NODE_IMAGE_DIGEST, PLATFORM_LABEL, SANDBOX_PROBE, agentClaimCapabilities, agentNetworkName, bubblewrapSeccompProfile, bubblewrapSecurityArgs, clampConcurrency, defaultConcurrency, detectEngine, engineMissingMessage, ensureImage, ensureNetwork, hostPlatform, imageBuildArgs, networkCreateArgs, nodeImageReference, probeSandbox, runContainerStep, stepResources, stepRunArgs, hostAddresses, BLOCKED_RANGES } from '../src/core/container.mjs';
import { KNOWN_SANDBOXES } from '../src/core/agent.mjs';
import { contextArchive } from '../src/core/tar.mjs';
import { containerStepRunner } from '../src/core/runner.mjs';
import { job } from './helpers.mjs';

const imageId = 'sha256:' + 'a'.repeat(64);
const step = { sandbox: 'bubblewrap', platform: 'linux/arm64', image: imageId, name: 'typeroll-step-abc', network: 'typeroll-agent-ba123', seccompProfile: '/ctx/seccomp-bubblewrap.json',
  origin: 'https://app.typeroll.com', orgId: 'org_1', revision: 'rev-1', task: 'k'.repeat(64), cpus: 2, memoryBytes: 4 * 1024 ** 3 };

test('each step runs in a throwaway, limited container with no host mounts', () => {
  const args = stepRunArgs(step);
  assert.deepEqual(args.slice(0, 4), ['run', '--rm', '-i', '--init']);
  assert.equal(args.at(-1), imageId, 'nothing after the image: the entrypoint runs the executor in stdin mode');
  const value = flag => args[args.indexOf(flag) + 1];
  const all = flag => args.flatMap((arg, index) => arg === flag ? [args[index + 1]] : []);
  assert.equal(value('--platform'), 'linux/arm64', 'the host architecture, never emulated');
  assert.equal(value('--pull'), 'never');
  assert.equal(value('--cpus'), '2');
  assert.equal(value('--memory'), String(4 * 1024 ** 3));
  assert.equal(value('--memory-swap'), String(4 * 1024 ** 3));
  assert.equal(value('--pids-limit'), '4096');
  assert.ok(args.includes('--read-only'));
  // Bubblewrap mode: only what bubblewrap and its supervisor need; the default seccomp rules plus pivot_root; /proc stays masked.
  assert.deepEqual(all('--cap-drop'), ['ALL']);
  assert.deepEqual(all('--cap-add'), ['SYS_ADMIN', 'NET_ADMIN', 'SETFCAP', 'SETUID', 'SETGID', 'DAC_OVERRIDE']);
  assert.deepEqual(all('--security-opt'), ['seccomp=/ctx/seccomp-bubblewrap.json', 'apparmor=unconfined', 'no-new-privileges']);
  assert.ok(!args.some(arg => /seccomp=unconfined|systempaths=unconfined|unmask=/.test(arg)));
  assert.equal(value('--network'), 'typeroll-agent-ba123', 'the agent\'s own network, never the default bridge');
  // No volume at all: /tmp is a size-limited tmpfs that --rm discards.
  const volumes = args.flatMap((arg, index) => ['-v', '--volume', '--mount'].includes(arg) ? [args[index + 1]] : []);
  assert.deepEqual(volumes, []);
  assert.deepEqual(all('--tmpfs'), [`/tmp:rw,exec,nosuid,nodev,mode=1777,size=${4 * 1024 ** 3}`]);
  assert.ok(!args.some(arg => /^--(privileged|network=host|pid(=|$)|ipc|device)/.test(arg)));
  const env = args.flatMap((arg, index) => arg === '-e' ? [args[index + 1]] : []);
  assert.deepEqual(env, ['TYPEROLL_BUILD_AGENT_CONTAINER=1', 'TYPEROLL_ORIGIN=https://app.typeroll.com', 'TYPEROLL_ORG_ID=org_1', 'TYPEROLL_REVISION=rev-1'], 'never the container sandbox mode');
});

test('a step runs in bubblewrap or not at all', () => {
  assert.deepEqual([...KNOWN_SANDBOXES], ['bubblewrap']);
  for (const sandbox of ['container', 'unavailable', undefined]) assert.throws(() => stepRunArgs({ ...step, sandbox }), TypeError, String(sandbox));
  assert.ok(!bubblewrapSecurityArgs('podman', '/p.json').some(arg => /unmask|systempaths|seccomp=unconfined/.test(arg)), 'Podman keeps its masked /proc paths and seccomp too');
  assert.throws(() => bubblewrapSecurityArgs('docker'), TypeError, 'never without the profile');
  assert.throws(() => bubblewrapSecurityArgs('docker', 'unconfined'), TypeError);
  assert.throws(() => stepRunArgs({ ...step, platform: 'linux/s390x' }), TypeError);
});

test('steps run the image by the ID recorded at build, on the agent\'s own network', () => {
  assert.throws(() => stepRunArgs({ ...step, image: 'typeroll-build-agent:0.1.0' }), /image by its ID/);
  assert.equal(stepRunArgs({ ...step, image: 'b'.repeat(64) }).at(-1), 'b'.repeat(64), 'Podman image IDs have no prefix');
  for (const network of ['host', 'bridge', 'none', 'default', 'container:abc', '', undefined]) assert.throws(() => stepRunArgs({ ...step, network }), TypeError, String(network));
  assert.equal(agentNetworkName('ba0123456789abcdef01234567'), 'typeroll-agent-ba0123456789abcdef01234567');
  assert.throws(() => agentNetworkName('../x'), TypeError);
  assert.throws(() => stepRunArgs({ ...step, tmpBytes: 1024 }), /tmp size/);
  const own = hostAddresses({ lo: [{ address: '127.0.0.1', internal: true }], eth0: [{ address: '203.0.113.9', internal: false }, { address: 'fe80::1%eth0', internal: false }] });
  assert.deepEqual(own, ['203.0.113.9', 'fe80::1']);
  // Many private addresses (a Kubernetes server) and a public one on the loopback interface.
  const many = { dummy0: Array.from({ length: 400 }, (_, n) => ({ address: `10.96.${n >> 8}.${n & 255}`, internal: false })), lo: [{ address: '127.0.0.1', internal: true }, { address: '::1', internal: true }, { address: '198.51.100.7', internal: true }],
    eth0: [{ address: '95.216.1.2', internal: false }, { address: '2a01:4f9::2', internal: false }] };
  assert.deepEqual(hostAddresses(many).slice(0, 3), ['198.51.100.7', '2a01:4f9::2', '95.216.1.2']);
  assert.equal(hostAddresses(many).length, 256);
  assert.ok(!hostAddresses(many).some(address => ['127.0.0.1', '::1'].includes(address)));
  assert.throws(() => hostAddresses({ eth0: Array.from({ length: 257 }, (_, n) => ({ address: `203.0.${n >> 8}.${n & 255}`, internal: false })) }), /257 public addresses/);
  assert.ok(stepRunArgs({ ...step, hostAddresses: own }).includes('TYPEROLL_BUILD_AGENT_HOST_ADDRESSES=203.0.113.9,fe80::1'));
});

test('the ranges the agent knows to be blocked are the executor\'s', async () => {
  const executor = await import('../../portal/src/lib/builds/executor.mjs');
  assert.deepEqual(BLOCKED_RANGES, [...executor.AGENT_BLOCKED_IPV4, ...executor.AGENT_BLOCKED_IPV6]);
});

test('the seccomp profile is Docker\'s default plus pivot_root and nothing else', async () => {
  const upstream = await fs.readFile(new URL('../container/seccomp-default.json', import.meta.url));
  // moby/profiles seccomp/default.json at 4b8214fc4971e06172938a1f1554ccff6647ee80 (seccomp/v0.3.0), verbatim.
  assert.equal(createHash('sha256').update(upstream).digest('hex'), '6416b47770785a41ac59073cdc77d9fe98517df2799dc83ef207e622de3053f6');
  const original = JSON.parse(upstream), profile = bubblewrapSeccompProfile(original);
  assert.equal(profile.defaultAction, 'SCMP_ACT_ERRNO');
  const names = rules => rules.flatMap(rule => rule.names ?? []).sort();
  const added = names(profile.syscalls).filter((name, index, list) => list.indexOf(name) === index && !names(original.syscalls).includes(name));
  assert.deepEqual(added, ['pivot_root']);
  const rule = profile.syscalls.find(entry => entry.names.includes('pivot_root'));
  assert.deepEqual([rule.action, rule.includes], ['SCMP_ACT_ALLOW', { caps: ['CAP_SYS_ADMIN'] }], 'only for containers that hold SYS_ADMIN');
  assert.equal(JSON.stringify(profile.syscalls.filter(entry => entry !== rule)), JSON.stringify(original.syscalls.filter(entry => !entry.names.includes('unshare'))));
});

test('the Node base image is pinned by its multi-platform index digest', () => {
  assert.match(PINNED_NODE_IMAGE_DIGEST, /^sha256:[a-f0-9]{64}$/);
  assert.equal(nodeImageReference(), `node:22.23.5-bookworm-slim@${PINNED_NODE_IMAGE_DIGEST}`);
});

test('images are built for the engine architecture', () => {
  assert.equal(hostPlatform('aarch64'), 'linux/arm64'); assert.equal(hostPlatform('arm64'), 'linux/arm64');
  assert.equal(hostPlatform('x86_64'), 'linux/amd64'); assert.equal(hostPlatform('amd64'), 'linux/amd64');
  assert.equal(hostPlatform('s390x'), null);
});

test('the startup probe runs bubblewrap with the step flags, checks the network rules, and builds nothing when either fails', async () => {
  const seen = [];
  const ok = await probeSandbox({ engine: 'docker', image: imageId, platform: 'linux/arm64', seccompProfile: '/p.json', exec: async (binary, args, options) => { seen.push({ args, input: options.input }); return { code: 0, stdout: '', stderr: '' }; } });
  assert.deepEqual(ok, { sandbox: 'bubblewrap' });
  const [bwrap, nft] = seen;
  assert.deepEqual(bwrap.args.slice(bwrap.args.indexOf(imageId) + 1), SANDBOX_PROBE);
  assert.ok(bwrap.args.includes('SYS_ADMIN') && bwrap.args.includes('--read-only') && bwrap.args.includes('seccomp=/p.json') && bwrap.args[bwrap.args.indexOf('--entrypoint') + 1] === '/usr/bin/bwrap');
  assert.ok(!SANDBOX_PROBE.includes('--proc'), 'masked /proc: the probe uses the mounts the executor falls back to');
  assert.equal(nft.args[nft.args.indexOf('--entrypoint') + 1], '/usr/sbin/nft');
  assert.match(nft.input, /reject/);
  const refused = await probeSandbox({ engine: 'docker', image: imageId, platform: 'linux/amd64', seccompProfile: '/p.json', exec: async () => ({ code: 1, stdout: '', stderr: 'bwrap: setting up uid map: Operation not permitted\n' }) });
  assert.deepEqual(refused, { sandbox: 'unavailable', reason: 'bwrap: setting up uid map: Operation not permitted' });
  const noRules = await probeSandbox({ engine: 'docker', image: imageId, platform: 'linux/amd64', seccompProfile: '/p.json',
    exec: async (binary, args) => args.includes('/usr/sbin/nft') ? { code: 1, stdout: '', stderr: 'Error: Could not process rule: Operation not permitted\n' } : { code: 0, stdout: '', stderr: '' } });
  assert.equal(noRules.sandbox, 'unavailable', 'bubblewrap without network rules builds nothing');
  assert.match(noRules.reason, /network rules cannot be installed/);
});

test('the agent network turns inter-container traffic off and is replaced when it does not', async () => {
  const calls = [];
  const engine = (answers) => async (binary, args) => { calls.push(args.join(' ')); return answers.find(([prefix]) => args.join(' ').startsWith(prefix))?.[1] ?? { code: 0, stdout: '' }; };
  calls.length = 0;
  await ensureNetwork({ engine: 'docker', name: 'typeroll-agent-x', exec: engine([['network inspect', { code: 1, stderr: 'not found' }]]) });
  assert.deepEqual(calls.slice(1), [networkCreateArgs('docker', 'typeroll-agent-x').join(' ')]);
  assert.match(calls[1], /com\.docker\.network\.bridge\.enable_icc=false/);
  assert.match(networkCreateArgs('podman', 'n').join(' '), /isolate=true/);
  const good = { Driver: 'bridge', Labels: { [NETWORK_LABEL]: '1' }, Options: { 'com.docker.network.bridge.enable_icc': 'false' } };
  calls.length = 0;
  await ensureNetwork({ engine: 'docker', name: 'typeroll-agent-x', exec: engine([['network inspect', { code: 0, stdout: JSON.stringify(good) }]]) });
  assert.equal(calls.length, 1, 'an isolated network is reused');
  calls.length = 0;
  await ensureNetwork({ engine: 'docker', name: 'typeroll-agent-x', exec: engine([['network inspect', { code: 0, stdout: JSON.stringify({ ...good, Options: {} }) }]]) });
  assert.deepEqual(calls.map(call => call.split(' ').slice(0, 2).join(' ')), ['network inspect', 'network rm', 'network create']);
  await assert.rejects(ensureNetwork({ engine: 'docker', name: 'typeroll-agent-x', exec: engine([['network inspect', { code: 0, stdout: '{}' }], ['network rm', { code: 1, stderr: 'has active endpoints' }]]) }), /could not be replaced/);
});

test('without an engine the message names what to install on this platform', async () => {
  assert.match(engineMissingMessage('linux'), /^Install Podman \(or Docker Engine\)/);
  assert.doesNotMatch(engineMissingMessage('linux'), /Docker Desktop|Colima/);
  assert.match(engineMissingMessage('darwin'), /Colima/);
  assert.equal((await detectEngine({ exec: async () => ({ code: null, error: 'ENOENT' }), platform: 'linux' })).error, engineMissingMessage('linux'));
});

test('claims leave out the shared dependency cache', () => {
  assert.deepEqual(agentClaimCapabilities({ protocol: 1, render_cache: true, dependency_cache: true, dependency_cache_format: 3 }), { protocol: 1, render_cache: true });
});

test('step arguments refuse unsafe names and non-https coordinators', () => {
  assert.throws(() => stepRunArgs({ ...step, name: '--privileged' }), TypeError);
  assert.throws(() => stepRunArgs({ ...step, origin: 'http://app.typeroll.com' }), TypeError);
});

test('resources share the engine between slots within bounds', () => {
  const gib = 1024 ** 3;
  const share = Math.floor(16 * gib * 0.85 / 2 / (64 * 1024 ** 2)) * 64 * 1024 ** 2;
  assert.deepEqual(stepResources({ cpus: 8, memory: 16 * gib, concurrency: 2 }), { cpus: 4, memoryBytes: share, tmpBytes: share });
  assert.deepEqual(stepResources({ cpus: 8, memory: 32 * gib, concurrency: 1 }), { cpus: 4, memoryBytes: 8 * gib, tmpBytes: 8 * gib });
  const small = Math.floor(2 * gib * 0.85 / (64 * 1024 ** 2)) * 64 * 1024 ** 2;
  assert.deepEqual(stepResources({ cpus: 2, memory: 2 * gib, concurrency: 1 }), { cpus: 2, memoryBytes: small, tmpBytes: small });
  assert.deepEqual(stepResources({ cpus: 2, memory: 2 * gib, concurrency: 8 }), { cpus: 1, memoryBytes: gib, tmpBytes: gib });
  assert.equal(defaultConcurrency(16), 2); assert.equal(defaultConcurrency(2), 1); assert.equal(defaultConcurrency(1), 1);
  assert.equal(clampConcurrency(9), 8); assert.equal(clampConcurrency(-1), 1); assert.equal(clampConcurrency('x'), 1);
});

const execFake = table => async (binary, args) => {
  const key = `${binary} ${args.join(' ')}`;
  const found = Object.entries(table).find(([prefix]) => key.startsWith(prefix));
  return found ? found[1] : { code: null, stdout: '', stderr: '', error: 'ENOENT' };
};

test('engine detection reports Docker, a stopped engine, Podman, or none', async () => {
  const docker = await detectEngine({ exec: execFake({ 'docker --version': { code: 0, stdout: 'Docker version 29.7.2, build x' }, 'docker info': { code: 0, stdout: JSON.stringify({ ServerVersion: '29.5.2', NCPU: 4, MemTotal: 8 * 1024 ** 3, Architecture: 'aarch64' }) } }) });
  assert.deepEqual(docker, { ok: true, engine: 'docker', installed: true, running: true, version: '29.5.2', cpus: 4, memory: 8 * 1024 ** 3, arch: 'aarch64', platform: 'linux/arm64', rootless: false });
  const podman = await detectEngine({ exec: execFake({ 'docker --version': { code: 0, stdout: 'Docker version 29.7.2' }, 'docker info': { code: 1, stderr: 'Cannot connect to the Docker daemon' },
    'podman --version': { code: 0, stdout: 'podman version 5.6.0' }, 'podman info': { code: 0, stdout: JSON.stringify({ host: { cpus: 6, memTotal: 4 * 1024 ** 3, arch: 'amd64' }, version: { Version: '5.6.0' } }) } }) });
  assert.equal(podman.engine, 'podman'); assert.equal(podman.version, '5.6.0'); assert.equal(podman.cpus, 6); assert.equal(podman.platform, 'linux/amd64');
  const stopped = await detectEngine({ exec: execFake({ 'docker --version': { code: 0, stdout: 'Docker version 29.7.2' }, 'docker info': { code: 1, stderr: 'Cannot connect to the Docker daemon at unix:///var/run/docker.sock.' } }) });
  assert.deepEqual(stopped, { ok: false, engine: 'docker', installed: true, running: false, version: '29.7.2', error: 'Cannot connect to the Docker daemon at unix:///var/run/docker.sock.' });
  const none = await detectEngine({ exec: execFake({}) });
  assert.equal(none.ok, false); assert.equal(none.installed, false);
});

test('the image is built only when its context label differs, and its capabilities come from its label', async () => {
  const image = { app_version: '0.1.0', core_version: '0.3.79', context_sha256: 'a'.repeat(64), capabilities: { protocol: 1, render_cache: true }, context_dir: '/ctx', node_image_digest: 'sha256:' + 'b'.repeat(64) };
  const calls = [];
  let labels = null, builds = 0;
  const exec = async (binary, args) => {
    calls.push(args.slice(0, 2).join(' '));
    if (args[0] === 'image') return labels ? { code: 0, stdout: `sha256:${String(builds).repeat(64)} ${JSON.stringify(labels)}` } : { code: 1, stdout: '', stderr: 'No such image' };
    if (args[0] === 'build') { builds++; labels = { [CONTEXT_LABEL]: image.context_sha256, [PLATFORM_LABEL]: args[args.indexOf('--platform') + 1], [CAPABILITIES_LABEL]: JSON.stringify(image.capabilities) }; }
    return { code: 0, stdout: '', stderr: '' };
  };
  assert.deepEqual(await ensureImage({ engine: 'docker', image, platform: 'linux/arm64', exec }), { tag: 'typeroll-build-agent:0.1.0', id: 'sha256:' + '1'.repeat(64), capabilities: { protocol: 1, render_cache: true } });
  assert.deepEqual(calls, ['image inspect', 'pull --platform', 'build --platform', 'image inspect']);
  calls.length = 0;
  await ensureImage({ engine: 'docker', image, platform: 'linux/arm64', exec });
  assert.deepEqual(calls, ['image inspect'], 'an up-to-date image is reused');
  calls.length = 0;
  await ensureImage({ engine: 'docker', image, platform: 'linux/amd64', exec });
  assert.deepEqual(calls, ['image inspect', 'pull --platform', 'build --platform', 'image inspect'], 'an image for another architecture is rebuilt');
  const args = imageBuildArgs({ tag: 't', contextDir: '/ctx', contextSha: 'c', capabilities: { protocol: 1 }, platform: 'linux/arm64', nodeImage: 'node:22.23.5-bookworm-slim@sha256:x' });
  assert.equal(args[args.indexOf('--platform') + 1], 'linux/arm64');
  assert.ok(args.includes('NODE_IMAGE=node:22.23.5-bookworm-slim@sha256:x'));
  assert.equal(args.at(-1), '/ctx');
});

test('an engine that cannot read this computer\'s files gets the build context on stdin', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'typeroll-context-'));
  try {
    await fs.mkdir(path.join(dir, 'runner')); await fs.writeFile(path.join(dir, 'Dockerfile'), 'FROM scratch\n'); await fs.writeFile(path.join(dir, 'runner/executor.mjs'), 'x'.repeat(700));
    let built, labels = null;
    const exec = async (binary, args, options = {}) => {
      if (args[0] === 'image') return labels ? { code: 0, stdout: `sha256:${'1'.repeat(64)} ${JSON.stringify(labels)}` } : { code: 1, stdout: '', stderr: 'No such image' };
      if (args[0] === 'build') { built = { args, input: options.input }; labels = { [CONTEXT_LABEL]: 'ctx', [PLATFORM_LABEL]: 'linux/arm64', [CAPABILITIES_LABEL]: '{"protocol":1}' }; }
      return { code: 0, stdout: '', stderr: '' };
    };
    const image = { app_version: '0.1.0', context_sha256: 'ctx', context_dir: dir, capabilities: { protocol: 1 } };
    await ensureImage({ engine: 'docker', image, platform: 'linux/arm64', exec, contextOnStdin: true });
    assert.equal(built.args.at(-1), '-', 'never a path of this computer');
    assert.ok(!built.args.join(' ').includes(dir));
    const listed = spawnSync('tar', ['-tf', '-'], { input: built.input, encoding: 'utf8' });
    assert.equal(listed.status, 0, listed.stderr);
    assert.deepEqual(listed.stdout.trim().split('\n').sort(), ['Dockerfile', 'runner/executor.mjs']);
    assert.equal(spawnSync('tar', ['-xOf', '-', 'runner/executor.mjs'], { input: built.input, encoding: 'utf8' }).stdout, 'x'.repeat(700));
    assert.deepEqual(await contextArchive(dir), built.input, 'the same files give the same archive');
    labels = null;
    await ensureImage({ engine: 'docker', image, platform: 'linux/arm64', exec });
    assert.equal(built.args.at(-1), dir); assert.equal(built.input, undefined);
    await fs.symlink('/etc/passwd', path.join(dir, 'link'));
    await assert.rejects(contextArchive(dir), /build context/);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('a step gets its claimed job on stdin and reports every line', async () => {
  let stdin = '', spawned;
  const spawnImpl = (binary, args) => {
    const child = new EventEmitter();
    child.stdout = new PassThrough(); child.stderr = new PassThrough();
    child.stdin = new PassThrough(); child.stdin.on('data', chunk => { stdin += chunk; });
    spawned = { binary, args };
    setImmediate(() => { child.stdout.end('TYPEROLL_STAGE {"stage":"source"}\nhello\n'); child.stderr.end('warning\n'); setImmediate(() => child.emit('close', 0, null)); });
    return child;
  };
  const lines = [], calls = [];
  const runner = containerStepRunner({ engine: () => ({ engine: 'podman', platform: 'linux/amd64', cpus: 4, memory: 8 * 1024 ** 3 }), image: () => imageId, sandbox: () => 'bubblewrap', seccompProfile: () => '/ctx/seccomp-bubblewrap.json',
    network: 'typeroll-agent-ba1', origin: 'https://app.typeroll.com', orgId: 'org_1', concurrency: () => 2,
    spawnImpl, exec: async (binary, args) => { calls.push([binary, ...args]); return args[1] === 'inspect' ? { code: 1, stderr: 'no such network' } : { code: 0 }; } });
  const claimed = job('a');
  const handle = runner.start(claimed, { onLine: line => lines.push(line) });
  assert.deepEqual(await handle.done, { code: 0, signal: null });
  assert.equal(spawned.binary, 'podman');
  assert.deepEqual(JSON.parse(stdin), claimed);
  assert.ok(!spawned.args.join(' ').includes(claimed.token), 'the lease token is never an argument');
  assert.ok(spawned.args.includes('TYPEROLL_REVISION=rev-1'));
  assert.deepEqual(lines.sort(), ['TYPEROLL_STAGE {"stage":"source"}', 'hello', 'warning'].sort());
  // Podman cannot turn inter-container traffic off, so the step had a network of its own, removed afterwards.
  const stepNetwork = spawned.args[spawned.args.indexOf('--network') + 1];
  assert.match(stepNetwork, /^typeroll-agent-ba1-[a-f0-9]{8}$/);
  assert.deepEqual(calls.map(call => call.slice(1, 3).join(' ')), ['network inspect', 'network create', 'network rm']);
  assert.equal(calls.at(-1).at(-1), stepNetwork);
  await handle.stop();
  assert.equal(calls.at(-1)[1], 'kill'); assert.match(calls.at(-1)[2], /^typeroll-step-a0{11}-[a-f0-9]{8}$/);
});

test('a step never starts while the sandbox is unknown, and a failed network starts no container', async () => {
  const base = { engine: () => ({ engine: 'docker', platform: 'linux/amd64', cpus: 4, memory: 8 * 1024 ** 3 }), image: () => imageId, seccompProfile: () => '/p.json', network: 'typeroll-agent-ba1', origin: 'https://app.typeroll.com', orgId: 'org_1', concurrency: () => 1 };
  for (const sandbox of [undefined, 'unavailable', 'container']) assert.throws(() => containerStepRunner({ ...base, sandbox: () => sandbox, spawnImpl: () => { throw Error('never'); } }).start(job('a'), { onLine: () => {} }), /not known/);
  const lines = [];
  const handle = containerStepRunner({ ...base, sandbox: () => 'bubblewrap', spawnImpl: () => { throw Error('never spawned'); }, exec: async () => ({ code: 1, stderr: 'permission denied' }) }).start(job('a'), { onLine: line => lines.push(line) });
  assert.deepEqual(await handle.done, { code: null, signal: null });
  assert.match(lines[0], /^TYPEROLL_AGENT_ERROR Could not create the network/);
  void runContainerStep;
});
