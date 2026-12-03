// The executor's local-build-agent mode (packages/portal/src/lib/builds/executor.mjs):
// a claimed job on stdin, TYPEROLL_STAGE progress lines, and the `container`
// sandbox mode. Everything here is inert unless the agent sets
// TYPEROLL_BUILD_AGENT_CONTAINER=1, which cloud engines never do.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { AGENT_BLOCKED_IPV4, AGENT_BLOCKED_IPV6, AGENT_CONTAINER_ENV, AGENT_IMAGE_MARKER, AGENT_SANDBOX_ENV, AGENT_USERNS_FEATURE, CLAIM_CAPABILITIES, agentImageMarker, agentNetworkRules, agentRuntimeArch, agentSandboxBinary, assertAgentUploadNames, buildUserProcesses,
  CONTAINER_WORK_LINK, agentClaimedJob, agentStage, containerSandboxFallback, containerStepEnvironment, defaultGateways, inAgentContainer, installAgentNetworkRules, linkContainerWork, prepareAgentUploadChunk, readAgentUploaderManifest,
  resolvConfNameservers, runStep, sandboxMounts, sandboxFeatures, stopBuildUserProcesses, agentSandboxFeatures, uploaderRunAs, containerModeStep } from '../../portal/src/lib/builds/executor.mjs';

const executor = fileURLToPath(new URL('../../portal/src/lib/builds/executor.mjs', import.meta.url));
const agentEnv = { [AGENT_CONTAINER_ENV]: '1' };
/** The agent image's root-owned marker, present (these tests run outside the image). */
const marker = () => true;

test('the claim capabilities are one frozen body', () => {
  assert.ok(Object.isFrozen(CLAIM_CAPABILITIES));
  assert.deepEqual(CLAIM_CAPABILITIES, { protocol: 1, media_batch_access: true, media_access_subset: true, static_verification: true, render_cache: true, asset_cache: true, dependency_cache: true, dependency_cache_format: 3, diagnostics: true });
});

test('stage lines are printed only inside the agent container', () => {
  const lines = [];
  agentStage('media', 0.5, {}, line => lines.push(line), marker);
  assert.deepEqual(lines, [], 'cloud engines print nothing new');
  agentStage('media', 0.5, agentEnv, line => lines.push(line), () => false);
  assert.deepEqual(lines, [], 'the variable alone is not the agent container');
  agentStage('media', 0.12345, agentEnv, line => lines.push(line), marker);
  agentStage('rendering', undefined, agentEnv, line => lines.push(line), marker);
  agentStage('media', 7, agentEnv, line => lines.push(line), marker);
  assert.deepEqual(lines, ['TYPEROLL_STAGE {"stage":"media","progress":0.123}', 'TYPEROLL_STAGE {"stage":"rendering"}', 'TYPEROLL_STAGE {"stage":"media","progress":1}']);
});

test('the container sandbox mode is used only when the agent chose it, as the container root supervisor', () => {
  const refused = Object.assign(Error('build_process_exit_1'), { output: 'bwrap: setting up uid map: Operation not permitted' });
  const chosen = { ...agentEnv, [AGENT_SANDBOX_ENV]: 'container' };
  assert.equal(containerSandboxFallback(refused, { env: {}, uid: 0, marker }), false, 'never for cloud engines');
  assert.equal(containerSandboxFallback(refused, { env: { [AGENT_SANDBOX_ENV]: 'container' }, uid: 0, marker }), false, 'never outside the agent container');
  assert.equal(containerSandboxFallback(refused, { env: agentEnv, uid: 0, marker }), false, 'an agent that started bubblewrap containers never falls back silently');
  assert.equal(containerSandboxFallback(refused, { env: chosen, uid: 1000, marker }), false, 'a non-root supervisor cannot drop build steps to another user');
  assert.equal(containerSandboxFallback(Error('build_lease_lost'), { env: chosen, uid: 0, marker }), false);
  assert.equal(containerSandboxFallback(refused, { env: chosen, uid: 0, marker: () => false }), false, 'variables alone, without the image marker, never choose container mode');
  assert.equal(containerSandboxFallback(refused, { env: chosen, uid: 0, marker }), true);
});

test('arm64 runs only in the agent image; cloud engines stay x64', () => {
  assert.equal(agentRuntimeArch('x64', {}, marker), true);
  assert.equal(agentRuntimeArch('arm64', {}, marker), false);
  assert.equal(agentRuntimeArch('arm64', agentEnv, () => false), false);
  assert.equal(agentRuntimeArch('arm64', agentEnv, marker), true);
  assert.equal(agentRuntimeArch('ia32', agentEnv, marker), false);
});

test('the agent container needs the image\'s root-owned marker as well as the variable', () => {
  const entry = (overrides = {}) => ({ uid: 0, mode: 0o644, isFile: () => true, isDirectory: () => false, isSymbolicLink: () => false, ...overrides });
  const directory = (overrides = {}) => entry({ mode: 0o755, isFile: () => false, isDirectory: () => true, ...overrides });
  const stat = (file = {}, dir = {}) => name => name === AGENT_IMAGE_MARKER ? entry(file) : name === path.dirname(AGENT_IMAGE_MARKER) ? directory(dir) : (() => { throw Object.assign(Error('ENOENT'), { code: 'ENOENT' }); })();
  assert.equal(agentImageMarker(stat()), true);
  for (const [file, dir, why] of [[{ uid: 1000 }, {}, 'owned by the build user'], [{ mode: 0o664 }, {}, 'group-writable'], [{ mode: 0o646 }, {}, 'writable by others'], [{ mode: 0o4644 }, {}, 'setuid'],
    [{ mode: 0o2644 }, {}, 'setgid'], [{ isSymbolicLink: () => true }, {}, 'a link'], [{ isFile: () => false }, {}, 'not a file'], [{}, { mode: 0o777 }, 'directory writable by others'], [{}, { uid: 1000 }, 'directory owned by another user']])
    assert.equal(agentImageMarker(stat(file, dir)), false, why);
  assert.equal(agentImageMarker(() => { throw Object.assign(Error('ENOENT'), { code: 'ENOENT' }); }), false);
  assert.equal(inAgentContainer(agentEnv, () => false), false);
  assert.equal(inAgentContainer({}, marker), false);
  assert.equal(inAgentContainer(agentEnv, marker), true);
  assert.equal(inAgentContainer(agentEnv), false, 'this test host has no marker');
});

test("the agent image's bubblewrap is used only when root-owned and not writable by others", async () => {
  const stat = (overrides = {}) => ({ uid: 0, mode: 0o755, isSymbolicLink: () => false, isFile: () => true, isDirectory: () => true, ...overrides });
  const disk = changes => ({ lstat: async name => stat(changes[name]) });
  assert.equal(await agentSandboxBinary(disk({})), '/usr/bin/bwrap');
  await assert.rejects(agentSandboxBinary(disk({ '/usr/bin/bwrap': { uid: 1000 } })), /sandbox_binary_untrusted/);
  await assert.rejects(agentSandboxBinary(disk({ '/usr/bin': { mode: 0o777 } })), /sandbox_binary_untrusted/);
  await assert.rejects(agentSandboxBinary(disk({ '/usr/bin/bwrap': { isSymbolicLink: () => true } })), /sandbox_binary_untrusted/);
  await assert.rejects(agentSandboxBinary(disk({ '/usr/bin/bwrap': { mode: 0o4755 } })), /sandbox_binary_untrusted/, 'never a setuid bubblewrap');
  await assert.rejects(agentSandboxBinary(disk({ '/usr/bin': { mode: 0o2755 } })), /sandbox_binary_untrusted/, 'never a setgid directory');
});

test('container-mode steps get the sandbox environment, not the supervisor environment', () => {
  const env = containerStepEnvironment({ TYPEROLL_BUILD_MEDIA_ACCESS: '{}' });
  assert.deepEqual(env, { PATH: '/runtime/bin:/usr/bin:/bin', HOME: '/tmp', ASTRO_TELEMETRY_DISABLED: '1', NODE_OPTIONS: '--max-old-space-size=768', TYPEROLL_BUILD_MEDIA_ACCESS: '{}' });
});

test('/work is relinked atomically to the current build only when the image paths are as expected', async () => {
  const operations = [];
  const disk = {
    links: { '/work': CONTAINER_WORK_LINK },
    async readlink(name) { return this.links[name]; },
    async realpath(name) { return name === '/runtime' ? '/usr/local' : name === '/work' ? this.links[CONTAINER_WORK_LINK] : name; },
    async symlink(target, name) { operations.push(['symlink', target, name]); this.links[name] = target; },
    async rename(from, to) { operations.push(['rename', from, to]); this.links[to] = this.links[from]; },
  };
  await linkContainerWork('/tmp/typeroll-build-x/work', '/usr/local', disk);
  assert.equal(operations.length, 2);
  assert.equal(operations[0][1], '/tmp/typeroll-build-x/work');
  assert.equal(operations[1][2], CONTAINER_WORK_LINK);
  disk.links['/work'] = '/elsewhere';
  await assert.rejects(linkContainerWork('/tmp/typeroll-build-x/work', '/usr/local', disk), /container_sandbox_paths/);
  disk.links['/work'] = CONTAINER_WORK_LINK;
  await assert.rejects(linkContainerWork('/tmp/typeroll-build-x/work', '/opt/node', disk), /container_sandbox_paths/);
});

test('a claimed job is read from stdin with the coordinator from the environment', async () => {
  const job = { key: 'k', token: 't', lease_id: 'l', identity: { org_id: 'org_1' } };
  const { config, job: read } = await agentClaimedJob(Readable.from([Buffer.from(JSON.stringify(job).slice(0, 10)), Buffer.from(JSON.stringify(job).slice(10))]),
    { TYPEROLL_ORIGIN: 'https://app.typeroll.com', TYPEROLL_ORG_ID: 'org_1', TYPEROLL_REVISION: 'rev' });
  assert.deepEqual(read, job);
  assert.deepEqual(config, { origin: 'https://app.typeroll.com', org_id: 'org_1', revision: 'rev' });
  await assert.rejects(agentClaimedJob(Readable.from(['{nope'])), /agent_job_invalid/);
  await assert.rejects(agentClaimedJob(Readable.from([JSON.stringify({ key: 'k' })])), /agent_job_invalid/);
  await assert.rejects(agentClaimedJob(Readable.from(['x'.repeat(20)]), {}, 10), /agent_job_too_large/);
});

test('runStep can run a step as a given user', { skip: process.platform === 'win32' }, async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'typeroll-step-user-'));
  try {
    const out = path.join(dir, 'uid');
    await runStep(process.execPath, ['-e', `require('fs').writeFileSync(${JSON.stringify(out)}, String(process.getuid()))`],
      { cwd: dir, env: { PATH: process.env.PATH }, timeout: 10000, signal: new AbortController().signal, user: { uid: process.getuid(), gid: process.getgid() } });
    assert.equal(await fs.readFile(out, 'utf8'), String(process.getuid()));
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('stdin mode runs only in the agent container: the variable without the image marker is refused', () => {
  const run = (env, input) => spawnSync(process.execPath, [executor, '--claimed-job-stdin'], { input, env: { PATH: process.env.PATH, ...env }, encoding: 'utf8', timeout: 20000 });
  const outside = run({}, '{}');
  assert.equal(outside.status, 1);
  assert.match(outside.stderr, /TYPEROLL_BUILD_FAILED build_agent_container_required/);
  // This host has no root-owned /opt/typeroll-runner/.agent-image: setting the variable is not enough.
  // (In the agent image the smoke test, npm run smoke:container, runs stdin mode end to end.)
  const job = JSON.stringify({ key: 'k', token: 't', lease_id: 'l', identity: { org_id: 'org_1' } });
  const forged = run({ ...agentEnv, TYPEROLL_ORIGIN: 'https://app.typeroll.com', TYPEROLL_ORG_ID: 'org_1', TYPEROLL_REVISION: 'r' }, job);
  assert.equal(forged.status, 1);
  assert.match(forged.stderr, /TYPEROLL_BUILD_FAILED build_agent_container_required/);
  // Without the flag the executor keeps its cloud behavior.
  const cloud = spawnSync(process.execPath, [executor], { env: { PATH: process.env.PATH }, encoding: 'utf8', timeout: 20000 });
  assert.match(cloud.stdout, /Typeroll setup pending/);
});

test('bubblewrap drops --disable-userns only where the engine keeps /proc/sys read-only', async () => {
  const refusal = 'bwrap: cannot open /proc/sys/user/max_user_namespaces: Read-only file system';
  assert.match(refusal, AGENT_USERNS_FEATURE.refused);
  const tried = [];
  const args = await sandboxMounts(async probe => {
    tried.push(probe);
    if (probe.includes('--disable-userns')) throw Object.assign(Error('build_process_exit_1'), { output: refusal });
  }, [...sandboxFeatures('/private-tmp'), AGENT_USERNS_FEATURE], () => {});
  assert.ok(tried[0].includes('--disable-userns'), 'tried first');
  assert.ok(!args.includes('--disable-userns'));
  assert.deepEqual(await sandboxMounts(async () => {}, [...sandboxFeatures('/t'), AGENT_USERNS_FEATURE], () => {}).then(found => found.includes('--disable-userns')), true, 'kept where it works');
  await assert.rejects(sandboxMounts(async () => { throw Object.assign(Error('x'), { output: 'bwrap: No permissions to create new namespace' }); }, [AGENT_USERNS_FEATURE], () => {}), /x/, 'any other refusal still stops the build');
});

test('network rules: private ranges, the gateway and host addresses are rejected before build code runs; DNS and loopback stay open', () => {
  const rules = agentNetworkRules({ gateways: ['203.0.113.1'], hosts: ['192.168.5.2', '2001:db8::2', 'not-an-address', '1.2.3.4; flush ruleset'], nameservers: ['127.0.0.11', '10.89.0.1', 'evil"'] });
  const lines = rules.split('\n').map(line => line.trim());
  const at = text => lines.indexOf(text);
  assert.ok(at('oifname "lo" accept') > 0);
  for (const range of AGENT_BLOCKED_IPV4) assert.ok(at(`ip daddr ${range} reject`) > at('oifname "lo" accept'), range);
  for (const range of AGENT_BLOCKED_IPV6) assert.ok(at(`ip6 daddr ${range} reject`) > 0, range);
  assert.deepEqual(AGENT_BLOCKED_IPV4, ['0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16', '172.16.0.0/12', '192.168.0.0/16']);
  assert.deepEqual(AGENT_BLOCKED_IPV6, ['::1/128', 'fc00::/7', 'fe80::/10']);
  assert.ok(at('ip daddr 203.0.113.1 reject') > 0, 'the gateway, even in a public range');
  assert.ok(at('ip daddr 192.168.5.2 reject') > 0 && at('ip6 daddr 2001:db8::2 reject') > 0, 'host addresses');
  assert.ok(at('ip daddr 10.89.0.1 udp dport 53 accept') < at('ip daddr 10.0.0.0/8 reject'), 'the resolver, before the private ranges');
  assert.ok(at('ip daddr 10.89.0.1 tcp dport 53 accept') > 0);
  assert.doesNotMatch(rules, /flush ruleset|not-an-address|evil/, 'nothing but checked addresses reaches the rule text');
  assert.ok(!/policy drop/.test(rules), 'the public internet stays reachable');
  assert.deepEqual(defaultGateways('Iface\tDestination\tGateway\tFlags\neth0\t00000000\t010011AC\t0003\neth0\t000011AC\t00000000\t0001\n'), ['172.17.0.1']);
  assert.deepEqual(resolvConfNameservers('# x\nnameserver 127.0.0.11\nnameserver ::1\nnameserver bogus\noptions ndots:0\n'), ['127.0.0.11', '::1']);
});

test('the build refuses to start when the network rules cannot be installed', async () => {
  const files = { '/proc/net/route': 'Iface\tDestination\tGateway\nEth0\t00000000\t0100A8C0\n', '/etc/resolv.conf': 'nameserver 127.0.0.11\n' };
  const written = {}, ran = [];
  const io = { readFile: async name => files[name], writeFile: async (name, text, options) => { written[name] = { text, options }; }, lookup: async name => name === 'host.docker.internal' ? [{ address: '192.168.5.2', family: 4 }] : Promise.reject(Error('ENOTFOUND')) };
  const result = await installAgentNetworkRules(async (binary, args) => { ran.push([binary, ...args]); }, '/tmp/build/network-rules.nft', io);
  assert.deepEqual(ran, [['/usr/sbin/nft', '-f', '/tmp/build/network-rules.nft']]);
  assert.deepEqual(result, { gateways: ['192.168.0.1'], hosts: ['192.168.5.2'], nameservers: ['127.0.0.11'] });
  assert.match(written['/tmp/build/network-rules.nft'].text, /ip daddr 192\.168\.0\.1 reject/);
  assert.equal(written['/tmp/build/network-rules.nft'].options.flag, 'wx');
  await assert.rejects(installAgentNetworkRules(async () => { throw Object.assign(Error('build_process_exit_1'), { output: 'Error: Could not process rule: Operation not permitted' }); }, '/tmp/x.nft', io),
    error => error.message === 'build_agent_network_rules_failed' && /Operation not permitted/.test(error.output));
});

test('container mode ends every build-user process after a step', async () => {
  let remaining = [[41, 42], [42], []], runs = 0;
  const run = async (binary, args, options) => { runs++; assert.deepEqual(options.user, { uid: 1000, gid: 1000 }); assert.match(args.join(' '), /process\.kill\(-1, 'SIGKILL'\)/); };
  await stopBuildUserProcesses({ list: async () => remaining.shift() ?? [], run });
  assert.equal(runs, 2);
  await assert.rejects(stopBuildUserProcesses({ list: async () => [7], run: async () => {}, attempts: 3 }), /build_agent_step_processes_remain/);
  const proc = { '/proc/7/status': 'Name:\tnode\nState:\tS (sleeping)\nUid:\t1000\t1000\t1000\t1000\n', '/proc/8/status': 'Name:\tx\nState:\tZ (zombie)\nUid:\t1000\t1000\t1000\t1000\n',
    '/proc/9/status': 'Name:\tnode\nState:\tS\nUid:\t0\t0\t0\t0\n', '/proc/10/status': 'Name:\tsetuid\nState:\tR\nUid:\t0\t1000\t0\t0\n' };
  assert.deepEqual(await buildUserProcesses(1000, { readdir: async () => ['7', '8', '9', '10', 'self', 'net'], readFile: async name => proc[name] ?? '' }), [7, 10]);
});

test('the uploader never reads a link: names, the moved chunk and its manifest are checked', { skip: process.platform === 'win32' }, async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'typeroll-upload-chunk-'));
  try {
    const secret = path.join(dir, 'secret'); await fs.writeFile(secret, 'supervisor only'); await fs.chmod(secret, 0o600);
    const dist = path.join(dir, 'dist'); await fs.mkdir(path.join(dist, 'assets'), { recursive: true });
    await fs.writeFile(path.join(dist, 'index.html'), '<!doctype html>'); await fs.chmod(path.join(dist, 'index.html'), 0o600);
    await fs.writeFile(path.join(dist, 'assets/app.css'), 'a{}');
    await assertAgentUploadNames(dist, ['index.html', 'assets/app.css']);
    await prepareAgentUploadChunk(dist);
    assert.equal((await fs.stat(path.join(dist, 'index.html'))).mode & 0o444, 0o444, 'readable by the build user');
    await fs.symlink(secret, path.join(dist, 'leak.txt'));
    await assert.rejects(assertAgentUploadNames(dist, ['leak.txt']), /build_agent_upload_link_refused/);
    await assert.rejects(prepareAgentUploadChunk(dist), /build_agent_upload_link_refused/);
    assert.equal((await fs.stat(secret)).mode & 0o777, 0o600, 'the link target is never touched');
    await fs.rm(path.join(dist, 'leak.txt'));
    await fs.rm(path.join(dist, 'assets'), { recursive: true }); await fs.symlink(dir, path.join(dist, 'assets'));
    await assert.rejects(assertAgentUploadNames(dist, ['assets/secret']), /build_agent_upload_link_refused/, 'a directory link in the name');
    await fs.rm(path.join(dist, 'assets'));
    await fs.link(secret, path.join(dist, 'hard.txt'));
    await assert.rejects(prepareAgentUploadChunk(dist), /build_agent_upload_link_refused/, 'a hard link');
    await assert.rejects(assertAgentUploadNames(dist, ['hard.txt']), /build_agent_upload_link_refused/);
    const manifest = path.join(dir, 'manifest.json');
    await fs.symlink(secret, manifest);
    await assert.rejects(readAgentUploaderManifest(manifest), /build_agent_upload_manifest_invalid/);
    await fs.rm(manifest); await fs.writeFile(manifest, '{"/index.html":"h"}');
    assert.equal(await readAgentUploaderManifest(manifest), '{"/index.html":"h"}');
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('in the agent container bubblewrap tries --disable-userns and the uploader runs as the build user; cloud engines are unchanged', () => {
  assert.ok(agentSandboxFeatures('/t', agentEnv, marker).includes(AGENT_USERNS_FEATURE));
  assert.deepEqual(agentSandboxFeatures('/t', {}, marker).map(feature => feature.name), sandboxFeatures('/t').map(feature => feature.name));
  assert.deepEqual(uploaderRunAs('/tmp/b', agentEnv, marker), { user: { uid: 1000, gid: 1000 }, home: '/tmp/b/uploader' });
  assert.deepEqual(uploaderRunAs('/tmp/b', {}, marker), { user: undefined, home: '/tmp/b' }, 'cloud engines keep their uploader');
  assert.deepEqual(uploaderRunAs('/tmp/b', agentEnv, () => false), { user: undefined, home: '/tmp/b' });
});

test('a container-mode step runs as the build user and ends its processes even when it fails', async () => {
  const calls = [];
  let stops = 0;
  const command = async (binary, args, timeout, environment, cwd, user) => { calls.push({ binary, args, cwd, user }); if (binary !== 'chown' && args[0] === 'fail.mjs') throw Error('build_process_exit_1'); };
  const step = containerModeStep(command, { work: '/tmp/b/work', temp: '/tmp/b', stop: async () => { stops++; } });
  await step(['ok.mjs'], true, { TYPEROLL_BUILD_MEDIA_ACCESS: '{}' });
  assert.deepEqual(calls.map(call => [call.binary, call.user?.uid ?? null]), [['chown', null], ['/runtime/bin/node', 1000]]);
  assert.deepEqual(calls[0].args, ['-R', '-h', '1000:1000', '/tmp/b/work']);
  assert.equal(stops, 1);
  await assert.rejects(step(['fail.mjs']), /build_process_exit_1/);
  assert.equal(stops, 2, 'stopped after a failed step too');
});

test('executeBuild wires the agent-only protections in order', async () => {
  // The direct-upload and sandbox paths run only against a real coordinator; this pins their order in the source.
  const source = await fs.readFile(executor, 'utf8');
  const body = source.slice(source.indexOf('export async function executeBuild('));
  const at = text => { const index = body.indexOf(text); assert.ok(index > 0, text); return index; };
  assert.ok(at('agentSandboxFeatures(privateTmp)') < at('if (inAgentContainer() && mounts) {'));
  assert.ok(at('await installAgentNetworkRules(') < at('const run = mounts ?'), 'rules before any build step can run');
  assert.ok(at('containerModeStep(command, { work, temp })') > at('const run = mounts ?'));
  assert.ok(at('uploaderRunAs(temp)') < at('if (uploaderUser) await assertAgentUploadNames(dist, names);'));
  assert.ok(at('if (uploaderUser) await assertAgentUploadNames(dist, names);') < at('await withUploadChunk(dist,'));
  assert.ok(at('if (uploaderUser) await prepareAgentUploadChunk(directory);') < at("'pages', 'project', 'upload', directory"));
  assert.match(body, /uploaderHome, uploaderUser\);\n\s+\} finally \{ if \(uploaderUser\) await stopBuildUserProcesses\(\); \}/);
  assert.match(body, /uploaderUser \? await readAgentUploaderManifest\(manifestPath\)/);
});
