import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { CAPABILITIES_LABEL, CONTEXT_LABEL, PLATFORM_LABEL, SANDBOX_PROBE, agentClaimCapabilities, bubblewrapSecurityArgs, clampConcurrency, defaultConcurrency, detectEngine, ensureImage, hostPlatform, imageBuildArgs, probeSandbox, runContainerStep, stepResources, stepRunArgs } from '../src/core/container.mjs';
import { containerStepRunner } from '../src/core/runner.mjs';
import { job } from './helpers.mjs';

const step = { sandbox: 'bubblewrap', platform: 'linux/arm64', image: 'typeroll-build-agent:0.3.79', name: 'typeroll-step-abc', origin: 'https://app.typeroll.com', orgId: 'org_1', revision: 'rev-1', task: 'k'.repeat(64), cpus: 2, memoryBytes: 4 * 1024 ** 3 };

test('each step runs in a throwaway, limited container with no host mounts', () => {
  const args = stepRunArgs(step);
  assert.deepEqual(args.slice(0, 4), ['run', '--rm', '-i', '--init']);
  assert.equal(args.at(-1), 'typeroll-build-agent:0.3.79', 'nothing after the image: the entrypoint runs the executor in stdin mode');
  const value = flag => args[args.indexOf(flag) + 1];
  const all = flag => args.flatMap((arg, index) => arg === flag ? [args[index + 1]] : []);
  assert.equal(value('--platform'), 'linux/arm64', 'the host architecture, never emulated');
  assert.equal(value('--pull'), 'never');
  assert.equal(value('--cpus'), '2');
  assert.equal(value('--memory'), String(4 * 1024 ** 3));
  assert.equal(value('--memory-swap'), String(4 * 1024 ** 3));
  assert.equal(value('--pids-limit'), '4096');
  assert.ok(args.includes('--read-only'));
  // Bubblewrap mode: only what bubblewrap needs to create its namespaces.
  assert.deepEqual(all('--cap-drop'), ['ALL']);
  assert.deepEqual(all('--cap-add'), ['SYS_ADMIN', 'NET_ADMIN', 'SETFCAP']);
  assert.deepEqual(all('--security-opt'), ['seccomp=unconfined', 'apparmor=unconfined', 'systempaths=unconfined', 'no-new-privileges']);
  // The only volume is anonymous (no host path), so --rm deletes it with the container.
  const volumes = args.flatMap((arg, index) => ['-v', '--volume', '--mount'].includes(arg) ? [args[index + 1]] : []);
  assert.deepEqual(volumes, ['/tmp']);
  assert.ok(!args.some(arg => /^--(privileged|network=host|pid(=|$)|ipc|device)/.test(arg)));
  const env = args.flatMap((arg, index) => arg === '-e' ? [args[index + 1]] : []);
  assert.deepEqual(env, ['TYPEROLL_BUILD_AGENT_CONTAINER=1', 'TYPEROLL_ORIGIN=https://app.typeroll.com', 'TYPEROLL_ORG_ID=org_1', 'TYPEROLL_REVISION=rev-1'], 'never the container sandbox mode');
});

test('the container sandbox mode keeps the default profiles and is chosen explicitly', () => {
  const args = stepRunArgs({ ...step, sandbox: 'container' });
  const all = flag => args.flatMap((arg, index) => arg === flag ? [args[index + 1]] : []);
  assert.deepEqual(all('--cap-add'), ['CHOWN', 'DAC_OVERRIDE', 'FOWNER', 'SETUID', 'SETGID', 'KILL']);
  assert.deepEqual(all('--security-opt'), ['no-new-privileges']);
  assert.ok(all('-e').includes('TYPEROLL_BUILD_AGENT_SANDBOX=container'));
  assert.ok(args.includes('--read-only'));
  assert.ok(bubblewrapSecurityArgs('podman').includes('unmask=ALL'), 'Podman names unmasked /proc paths differently');
  assert.throws(() => stepRunArgs({ ...step, sandbox: undefined }), TypeError);
  assert.throws(() => stepRunArgs({ ...step, platform: 'linux/s390x' }), TypeError);
});

test('images are built for the engine architecture', () => {
  assert.equal(hostPlatform('aarch64'), 'linux/arm64'); assert.equal(hostPlatform('arm64'), 'linux/arm64');
  assert.equal(hostPlatform('x86_64'), 'linux/amd64'); assert.equal(hostPlatform('amd64'), 'linux/amd64');
  assert.equal(hostPlatform('s390x'), null);
});

test('the startup probe runs bubblewrap with the step flags and falls back to container mode', async () => {
  let seen;
  const ok = await probeSandbox({ engine: 'docker', tag: 't', platform: 'linux/arm64', exec: async (binary, args) => { seen = args; return { code: 0, stdout: '', stderr: '' }; } });
  assert.deepEqual(ok, { sandbox: 'bubblewrap' });
  assert.deepEqual(seen.slice(seen.indexOf('t') + 1), SANDBOX_PROBE);
  assert.ok(seen.includes('SYS_ADMIN') && seen.includes('--read-only') && seen[seen.indexOf('--entrypoint') + 1] === '/usr/bin/bwrap');
  const refused = await probeSandbox({ engine: 'docker', tag: 't', platform: 'linux/amd64', exec: async () => ({ code: 1, stdout: '', stderr: 'bwrap: setting up uid map: Operation not permitted\n' }) });
  assert.deepEqual(refused, { sandbox: 'container', reason: 'bwrap: setting up uid map: Operation not permitted' });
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
  assert.deepEqual(stepResources({ cpus: 8, memory: 16 * gib, concurrency: 2 }), { cpus: 4, memoryBytes: 6 * gib });
  assert.deepEqual(stepResources({ cpus: 2, memory: 2 * gib, concurrency: 1 }), { cpus: 2, memoryBytes: Math.floor(2 * gib * 0.85 / (64 * 1024 ** 2)) * 64 * 1024 ** 2 });
  assert.deepEqual(stepResources({ cpus: 2, memory: 2 * gib, concurrency: 8 }), { cpus: 1, memoryBytes: gib });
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
  let labels = null;
  const exec = async (binary, args) => {
    calls.push(args.slice(0, 2).join(' '));
    if (args[0] === 'image') return labels ? { code: 0, stdout: JSON.stringify(labels) } : { code: 1, stdout: '', stderr: 'No such image' };
    if (args[0] === 'build') { labels = { [CONTEXT_LABEL]: image.context_sha256, [PLATFORM_LABEL]: args[args.indexOf('--platform') + 1], [CAPABILITIES_LABEL]: JSON.stringify(image.capabilities) }; }
    return { code: 0, stdout: '', stderr: '' };
  };
  assert.deepEqual(await ensureImage({ engine: 'docker', image, platform: 'linux/arm64', exec }), { tag: 'typeroll-build-agent:0.1.0', capabilities: { protocol: 1, render_cache: true } });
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
  const lines = [], killed = [];
  const runner = containerStepRunner({ engine: () => ({ engine: 'podman', platform: 'linux/amd64', cpus: 4, memory: 8 * 1024 ** 3 }), image: () => 'typeroll-build-agent:0.3.79', sandbox: () => 'bubblewrap', origin: 'https://app.typeroll.com', orgId: 'org_1', concurrency: () => 2,
    spawnImpl, exec: async (binary, args) => { killed.push([binary, ...args]); return { code: 0 }; } });
  const claimed = job('a');
  const handle = runner.start(claimed, { onLine: line => lines.push(line) });
  assert.deepEqual(await handle.done, { code: 0, signal: null });
  assert.equal(spawned.binary, 'podman');
  assert.deepEqual(JSON.parse(stdin), claimed);
  assert.ok(!spawned.args.join(' ').includes(claimed.token), 'the lease token is never an argument');
  assert.ok(spawned.args.includes('TYPEROLL_REVISION=rev-1'));
  assert.deepEqual(lines.sort(), ['TYPEROLL_STAGE {"stage":"source"}', 'hello', 'warning'].sort());
  await handle.stop();
  assert.equal(killed[0][1], 'kill'); assert.match(killed[0][2], /^typeroll-step-a0{11}-[a-f0-9]{8}$/);
  void runContainerStep;
});
