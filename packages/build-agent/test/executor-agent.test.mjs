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
import { AGENT_CONTAINER_ENV, AGENT_SANDBOX_ENV, CLAIM_CAPABILITIES, agentRuntimeArch, agentSandboxBinary, CONTAINER_WORK_LINK, agentClaimedJob, agentStage, containerSandboxFallback, containerStepEnvironment, linkContainerWork, runStep } from '../../portal/src/lib/builds/executor.mjs';

const executor = fileURLToPath(new URL('../../portal/src/lib/builds/executor.mjs', import.meta.url));
const agentEnv = { [AGENT_CONTAINER_ENV]: '1' };

test('the claim capabilities are one frozen body', () => {
  assert.ok(Object.isFrozen(CLAIM_CAPABILITIES));
  assert.deepEqual(CLAIM_CAPABILITIES, { protocol: 1, media_batch_access: true, media_access_subset: true, static_verification: true, render_cache: true, asset_cache: true, dependency_cache: true, dependency_cache_format: 3, diagnostics: true });
});

test('stage lines are printed only inside the agent container', () => {
  const lines = [];
  agentStage('media', 0.5, {}, line => lines.push(line));
  assert.deepEqual(lines, [], 'cloud engines print nothing new');
  agentStage('media', 0.12345, agentEnv, line => lines.push(line));
  agentStage('rendering', undefined, agentEnv, line => lines.push(line));
  agentStage('media', 7, agentEnv, line => lines.push(line));
  assert.deepEqual(lines, ['TYPEROLL_STAGE {"stage":"media","progress":0.123}', 'TYPEROLL_STAGE {"stage":"rendering"}', 'TYPEROLL_STAGE {"stage":"media","progress":1}']);
});

test('the container sandbox mode is used only when the agent chose it, as the container root supervisor', () => {
  const refused = Object.assign(Error('build_process_exit_1'), { output: 'bwrap: setting up uid map: Operation not permitted' });
  const chosen = { ...agentEnv, [AGENT_SANDBOX_ENV]: 'container' };
  assert.equal(containerSandboxFallback(refused, { env: {}, uid: 0 }), false, 'never for cloud engines');
  assert.equal(containerSandboxFallback(refused, { env: { [AGENT_SANDBOX_ENV]: 'container' }, uid: 0 }), false, 'never outside the agent container');
  assert.equal(containerSandboxFallback(refused, { env: agentEnv, uid: 0 }), false, 'an agent that started bubblewrap containers never falls back silently');
  assert.equal(containerSandboxFallback(refused, { env: chosen, uid: 1000 }), false, 'a non-root supervisor cannot drop build steps to another user');
  assert.equal(containerSandboxFallback(Error('build_lease_lost'), { env: chosen, uid: 0 }), false);
  assert.equal(containerSandboxFallback(refused, { env: chosen, uid: 0 }), true);
});

test('arm64 runs only in the agent image; cloud engines stay x64', () => {
  assert.equal(agentRuntimeArch('x64', {}), true);
  assert.equal(agentRuntimeArch('arm64', {}), false);
  assert.equal(agentRuntimeArch('arm64', agentEnv), true);
  assert.equal(agentRuntimeArch('ia32', agentEnv), false);
});

test("the agent image's bubblewrap is used only when root-owned and not writable by others", async () => {
  const stat = (overrides = {}) => ({ uid: 0, mode: 0o755, isSymbolicLink: () => false, isFile: () => true, isDirectory: () => true, ...overrides });
  const disk = changes => ({ lstat: async name => stat(changes[name]) });
  assert.equal(await agentSandboxBinary(disk({})), '/usr/bin/bwrap');
  await assert.rejects(agentSandboxBinary(disk({ '/usr/bin/bwrap': { uid: 1000 } })), /sandbox_binary_untrusted/);
  await assert.rejects(agentSandboxBinary(disk({ '/usr/bin': { mode: 0o777 } })), /sandbox_binary_untrusted/);
  await assert.rejects(agentSandboxBinary(disk({ '/usr/bin/bwrap': { isSymbolicLink: () => true } })), /sandbox_binary_untrusted/);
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

test('stdin mode runs only in the agent container and reaches executeBuild with the claimed job', () => {
  const run = (env, input) => spawnSync(process.execPath, [executor, '--claimed-job-stdin'], { input, env: { PATH: process.env.PATH, ...env }, encoding: 'utf8', timeout: 20000 });
  const outside = run({}, '{}');
  assert.equal(outside.status, 1);
  assert.match(outside.stderr, /TYPEROLL_BUILD_FAILED build_agent_container_required/);
  const invalid = run(agentEnv, 'not json');
  assert.match(invalid.stderr, /TYPEROLL_BUILD_FAILED agent_job_invalid/);
  // On this test host executeBuild then refuses the runtime (it requires linux/x64 and the pinned Node), before any request.
  const job = JSON.stringify({ key: 'k', token: 't', lease_id: 'l', identity: { org_id: 'org_1' } });
  const reached = run({ ...agentEnv, TYPEROLL_ORIGIN: 'https://app.typeroll.com', TYPEROLL_ORG_ID: 'org_1', TYPEROLL_REVISION: 'r' }, job);
  assert.equal(reached.status, 1);
  assert.match(reached.stderr, /TYPEROLL_BUILD_FAILED (unsupported_build_runtime|invalid_build_coordinator)/);
  // Without the flag the executor keeps its cloud behavior.
  const cloud = spawnSync(process.execPath, [executor], { env: { PATH: process.env.PATH }, encoding: 'utf8', timeout: 20000 });
  assert.match(cloud.stdout, /Typeroll setup pending/);
});
