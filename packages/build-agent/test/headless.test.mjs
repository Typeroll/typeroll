// The headless agent: sign-in with a browser elsewhere, the systemd user
// service, one run per configuration directory, sign-out and its package.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { OAuthError, codeFromCallback, signIn } from '../src/core/oauth.mjs';
import { FileCredentialStore } from '../src/core/credentials.mjs';
import { EXIT_SIGN_IN, LinuxService, UNIT_NAME, unitPath, unitText } from '../src/core/linux-service.mjs';
import { acquireRunLock, pipeName } from '../src/core/run-lock.mjs';
import { LAUNCHER, NODE_RUNTIMES, archiveOwner, assemble, headlessName } from '../scripts/package-headless.mjs';

const cli = fileURLToPath(new URL('../bin/typeroll-build-agent.mjs', import.meta.url));
// Short: the run lock is a socket in this directory.
const temporary = () => fs.mkdtemp(path.join(process.platform === 'win32' ? os.tmpdir() : '/tmp', 'tba-'));
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const runCli = (args, home, { input = '' } = {}) => new Promise(resolve => {
  const child = spawn(process.execPath, [cli, ...args], { env: { ...process.env, TYPEROLL_BUILD_AGENT_HOME: home }, stdio: ['pipe', 'pipe', 'pipe'] });
  let output = '';
  child.stdout.on('data', chunk => { output += chunk; }); child.stderr.on('data', chunk => { output += chunk; });
  child.once('close', code => resolve({ code, output }));
  child.stdin.end(input);
});

test('a pasted address must be this sign-in\'s own callback', () => {
  const check = { redirectUri: 'http://127.0.0.1:5555/callback', state: 'the-state' };
  assert.equal(codeFromCallback('  http://127.0.0.1:5555/callback?code=abc&state=the-state\n', check), 'abc');
  for (const bad of ['', 'abc', 'http://127.0.0.1:5556/callback?code=abc&state=the-state', 'http://127.0.0.1:5555/other?code=abc&state=the-state',
    'https://evil.example/callback?code=abc&state=the-state', 'http://127.0.0.1:5555/callback?code=abc&state=another', 'http://127.0.0.1:5555/callback?code=abc'])
    assert.throws(() => codeFromCallback(bad, check), error => error instanceof OAuthError && error.code === 'invalid_callback', bad);
  assert.throws(() => codeFromCallback('http://127.0.0.1:5555/callback?error=access_denied&state=the-state', check), error => error.code === 'access_denied');
});

/** A portal that signs in, and what it was asked. */
function fakePortal() {
  const portal = { codes: [], fetchImpl: async (url, init = {}) => {
    if (String(url).endsWith('/.well-known/oauth-authorization-server')) return json({ issuer: 'https://p.example', authorization_endpoint: 'https://p.example/a', token_endpoint: 'https://p.example/t', registration_endpoint: 'https://p.example/r' });
    if (String(url).endsWith('/r')) return json({ client_id: 'client' }, 201);
    portal.codes.push(new URLSearchParams(init.body).get('code'));
    return json({ access_token: 'access', scope: 'build_agent' });
  } };
  return portal;
}

test('sign-in without a browser asks again after a wrong address and opens nothing', async () => {
  const portal = fakePortal(), problems = [];
  let authorize;
  const token = await signIn({ portal: 'https://p.example', fetchImpl: portal.fetchImpl, timeoutMs: 5000, openBrowser: () => assert.fail('no browser is opened'),
    onUrl: url => { authorize = new URL(url); },
    readCallback: async problem => {
      problems.push(problem);
      const callback = `${authorize.searchParams.get('redirect_uri')}?code=pasted&state=`;
      return problems.length === 1 ? `${callback}wrong` : callback + authorize.searchParams.get('state');
    } });
  assert.equal(token.access_token, 'access');
  assert.deepEqual(portal.codes, ['pasted']);
  assert.equal(problems[0], null);
  assert.match(problems[1], /another sign-in/);
});

test('sign-in without a browser also takes the loopback callback, and a refusal ends it', async () => {
  const portal = fakePortal();
  await signIn({ portal: 'https://p.example', fetchImpl: portal.fetchImpl, timeoutMs: 5000, openBrowser: () => {}, readCallback: async () => null,
    onUrl: url => { const query = new URL(url).searchParams; http.get(`${query.get('redirect_uri')}?code=forwarded&state=${query.get('state')}`, response => response.resume()); } });
  assert.deepEqual(portal.codes, ['forwarded']);
  let authorize;
  await assert.rejects(signIn({ portal: 'https://p.example', fetchImpl: portal.fetchImpl, timeoutMs: 5000, openBrowser: () => {}, onUrl: url => { authorize = new URL(url).searchParams; },
    readCallback: async () => `${authorize.get('redirect_uri')}?error=access_denied&state=${authorize.get('state')}` }), error => error.code === 'access_denied');
});

test('the systemd unit starts this copy, hands builds back on stop and does not restart without a sign-in', () => {
  const unit = unitText({ node: '/opt/a b/node', script: '/opt/50%/$HOME/"q"/agent.mjs', home: '/home/me/.config/Typeroll Build Agent' });
  assert.match(unitText({ node: '/opt/$a/node', script: '/s', home: '/h', env: { DOCKER_HOST: 'unix:///run/user/1000/docker.sock', OTHER: 'x' } }), /^ExecStart="\/opt\/\$a\/node" "\/s" run\nEnvironment="TYPEROLL_BUILD_AGENT_HOME=\/h"\nEnvironment="DOCKER_HOST=unix:\/\/\/run\/user\/1000\/docker\.sock"\nRestart/m);
  assert.match(unit, /^ExecStart="\/opt\/a b\/node" "\/opt\/50%%\/\$\$HOME\/\\"q\\"\/agent\.mjs" run$/m, 'paths are literal');
  assert.match(unit, /^Environment="TYPEROLL_BUILD_AGENT_HOME=\/home\/me\/\.config\/Typeroll Build Agent"$/m);
  assert.match(unit, new RegExp(`^RestartPreventExitStatus=${EXIT_SIGN_IN}$`, 'm'));
  assert.match(unit, /^KillMode=mixed$/m);
  assert.match(unit, /^Restart=on-failure$/m);
  assert.doesNotMatch(unit, /NoNewPrivileges/, 'rootless Podman needs newuidmap');
  assert.throws(() => unitText({ node: '/node\nExecStartPre=/bin/evil', script: '/a', home: '/h' }), /line break/);
  assert.equal(unitPath({ env: {}, home: '/home/me' }), `/home/me/.config/systemd/user/${UNIT_NAME}`);
});

test('installing the service enables and starts it, and says when lingering needs an administrator', async () => {
  const dir = await temporary();
  try {
    const file = path.join(dir, 'systemd/user', UNIT_NAME), calls = [];
    const exec = async (binary, args) => { calls.push([binary, ...args].join(' ')); return binary === 'loginctl' ? { code: 1, stderr: 'Access denied' } : { code: 0, stdout: 'active\n' }; };
    const service = new LinuxService({ exec, platform: 'linux', uid: 1000, user: 'me', env: {}, file, settleMs: 0 });
    assert.equal(await service.state(), null);
    const installed = await service.install({ node: '/n', script: '/s', home: '/h' });
    assert.deepEqual(calls, ['systemctl --user daemon-reload', `systemctl --user enable ${UNIT_NAME}`, `systemctl --user restart ${UNIT_NAME}`, `systemctl --user is-active ${UNIT_NAME}`, 'loginctl enable-linger me']);
    assert.deepEqual(installed, { file, lingering: false, lingerCommand: 'sudo loginctl enable-linger me' });
    assert.match(await fs.readFile(file, 'utf8'), /^ExecStart="\/n" "\/s" run$/m);
    assert.equal(await service.state(), 'active');
    const stuck = new LinuxService({ exec: async (_binary, args) => ({ code: args.includes('disable') ? 1 : 0, stderr: 'Failed' }), platform: 'linux', uid: 1000, user: 'me', env: {}, file });
    await assert.rejects(stuck.uninstall(), /disable --now/);
    assert.equal(await service.state(), 'active', 'a unit that could not be stopped is kept');
    assert.equal(await service.uninstall(), true);
    assert.equal(await service.state(), null);
    assert.equal(await service.uninstall(), false);
    const refused = new LinuxService({ exec: async (_binary, args) => args.includes('is-active') ? { code: 3, stdout: 'activating\n' } : { code: 0 }, platform: 'linux', uid: 1000, user: 'me', env: {}, file, settleMs: 0 });
    await assert.rejects(refused.install({ node: '/n', script: '/s', home: '/h' }), /not running \(activating\)/);
    await assert.rejects(new LinuxService({ exec, platform: 'linux', uid: 0, user: 'root', env: {}, file }).install({ node: '/n', script: '/s', home: '/h' }), /not as root/);
    await assert.rejects(new LinuxService({ exec, platform: 'darwin', uid: 501, user: 'me', env: {}, file }).install({}), /for Linux/);
    const noBus = new LinuxService({ exec: async () => ({ code: 1, stderr: 'Failed to connect to bus: No medium found' }), platform: 'linux', uid: 1000, user: 'me', env: {}, file });
    await assert.rejects(noBus.install({ node: '/n', script: '/s', home: '/h' }), /Sign in as this user/);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('one agent runs per configuration directory, and a lock left behind is replaced', async () => {
  const dir = await temporary();
  try {
    const lock = await acquireRunLock(dir);
    await assert.rejects(acquireRunLock(dir), /already running/);
    await lock.release();
    // A process that was killed leaves its socket file.
    execFileSync(process.execPath, ['-e', `require('net').createServer().listen(${JSON.stringify(path.join(dir, 'run.sock'))}, () => process.kill(process.pid, 'SIGKILL'))`], { stdio: 'ignore', timeout: 5000 });
  } catch (error) { if (error.signal !== 'SIGKILL') throw error; }
  try {
    // Of several agents that find it at once, one gets it. Repeated, because a lost race shows only sometimes.
    for (let round = 0; round < 20; round++) {
      const racing = path.join(dir, `race${round}`);
      await fs.mkdir(racing, { mode: 0o700 });
      await fs.link(path.join(dir, 'run.sock'), path.join(racing, 'run.sock'));
      const results = await Promise.allSettled(Array.from({ length: 5 }, () => acquireRunLock(racing)));
      const winners = results.filter(entry => entry.status === 'fulfilled');
      assert.equal(winners.length, 1, results.map(entry => entry.reason?.message).join());
      await winners[0].value.release();
      await fs.rm(racing, { recursive: true, force: true });
    }
    const tries = await Promise.allSettled(Array.from({ length: 5 }, () => acquireRunLock(dir)));
    const held = tries.filter(entry => entry.status === 'fulfilled');
    assert.equal(held.length, 1, tries.map(entry => entry.reason?.message).join());
    await assert.rejects(acquireRunLock(dir), /already running/);
    await held[0].value.release();
    assert.deepEqual((await fs.readdir(dir)).filter(name => name !== 'run.sock'), [], 'nothing is left behind');
    const pipe = await pipeName(dir);
    assert.match(pipe, /^\\\\\.\\pipe\\typeroll-build-agent-[a-f0-9]{32}$/);
    assert.equal(await pipeName(dir), pipe);
    await assert.rejects(acquireRunLock(path.join(dir, 'x'.repeat(120))), /too long/);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('login with a pasted address ends by itself and keeps the credential', async () => {
  const dir = await temporary();
  let origin;
  const server = http.createServer((request, response) => {
    const body = request.url.startsWith('/.well-known') ? { issuer: origin, authorization_endpoint: `${origin}/a`, token_endpoint: `${origin}/t`, registration_endpoint: `${origin}/r` }
      : request.url === '/r' ? { client_id: 'c' } : request.url === '/t' ? { access_token: 'x', token_type: 'Bearer', scope: 'build_agent' } : { agent_id: 'agt_1', org_id: 'org_1', agent_secret: 's'.repeat(43) };
    response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
  const child = spawn(process.execPath, [cli, 'login', '--no-browser', '--portal', origin], { env: { ...process.env, TYPEROLL_BUILD_AGENT_HOME: dir }, stdio: ['pipe', 'pipe', 'pipe'] });
  try {
    let output = '', answered = false;
    // The input stays open, as a terminal does.
    child.stdout.on('data', chunk => {
      output += chunk;
      const url = /^(http\S+\/a\?\S+)$/m.exec(output)?.[1];
      if (answered || !url || !output.includes('Paste the address here')) return;
      answered = true;
      const query = new URL(url).searchParams;
      child.stdin.write(`${query.get('redirect_uri')}?code=abc&state=${query.get('state')}\n`);
    });
    const code = await new Promise(resolve => { const timer = setTimeout(() => child.kill('SIGKILL'), 20_000); child.once('close', value => { clearTimeout(timer); resolve(value); }); });
    assert.equal(code, 0, output);
    assert.equal((await new FileCredentialStore(path.join(dir, 'agent-credential.json')).load()).agent_id, 'agt_1');
  } finally { child.kill('SIGKILL'); server.close(); await fs.rm(dir, { recursive: true, force: true }); }
});

test('the command line signs out on the server and forgets the credential; run without one ends for good', async () => {
  const dir = await temporary(), requests = [];
  const server = http.createServer((request, response) => { requests.push(`${request.method} ${request.url} ${request.headers.authorization}`); response.writeHead(200, { 'Content-Type': 'application/json' }).end('{}'); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const store = new FileCredentialStore(path.join(dir, 'agent-credential.json'));
    await store.save({ portal: `http://127.0.0.1:${server.address().port}`, agent_id: 'agt_1', org_id: 'org_1', site_id: null, agent_secret: 's'.repeat(43), name: 'server', scope_type: 'organization', registered_at: new Date().toISOString() });
    const out = await runCli(['logout'], dir);
    assert.equal(out.code, 0, out.output);
    assert.deepEqual(requests, [`POST /api/build-agents/agt_1/sign-out Agent agt_1.${'s'.repeat(43)}`]);
    assert.equal(await store.load(), null);
    const run = await runCli(['run'], dir);
    assert.equal(run.code, EXIT_SIGN_IN, run.output);
    assert.match(run.output, /Not signed in/);
    assert.equal((await runCli(['service'], dir)).code, 2, 'service needs install or uninstall');
    assert.match((await runCli(['service', 'install'], dir)).output, /Not signed in/);
  } finally { server.close(); await fs.rm(dir, { recursive: true, force: true }); }
});

test('run ends for good when the portal says the sign-in has ended', async () => {
  const dir = await temporary();
  const server = http.createServer((request, response) => response.writeHead(401, { 'Content-Type': 'application/json' }).end(JSON.stringify({ code: 'build_agent_revoked', details: { reason: 'grant_revoked' } })));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    await new FileCredentialStore(path.join(dir, 'agent-credential.json')).save({ portal: `http://127.0.0.1:${server.address().port}`, agent_id: 'agt_1', org_id: 'org_1', site_id: null, agent_secret: 's'.repeat(43), name: 'server', scope_type: 'organization', registered_at: new Date().toISOString() });
    // Without a container engine on PATH nothing is built or probed.
    const child = spawn(process.execPath, [cli, 'run'], { env: { ...process.env, PATH: dir, TYPEROLL_BUILD_AGENT_HOME: dir, TYPEROLL_BUILD_AGENT_CONTEXT: dir }, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    child.stdout.on('data', chunk => { output += chunk; }); child.stderr.on('data', chunk => { output += chunk; });
    const code = await new Promise(resolve => { const timer = setTimeout(() => child.kill('SIGKILL'), 45_000); child.once('close', value => { clearTimeout(timer); resolve(value); }); });
    assert.equal(code, EXIT_SIGN_IN, output);
    assert.match(output, /sign-in was revoked or has ended/);
  } finally { server.close(); await fs.rm(dir, { recursive: true, force: true }); }
});

test('the headless package has the launcher, the agent and its context, and no Electron', async () => {
  const dir = await temporary();
  try {
    const source = path.join(dir, 'source'), target = path.join(dir, headlessName('0.1.0', 'x64'));
    const pkg = fileURLToPath(new URL('..', import.meta.url));
    await fs.mkdir(path.join(source, 'container/.context'), { recursive: true });
    await fs.writeFile(path.join(source, 'container/.context/image.json'), '{}');
    for (const name of ['package.json', 'bin', 'src/core']) await fs.cp(path.join(pkg, name), path.join(source, name), { recursive: true });
    await assemble(target, { source });
    const files = (await fs.readdir(target, { recursive: true })).map(name => name.split(path.sep).join('/'));
    for (const name of ['bin/typeroll-build-agent', 'app/bin/typeroll-build-agent.mjs', 'app/src/core/service.mjs', 'app/container/.context/image.json']) assert.ok(files.includes(name), name);
    assert.ok(files.includes('LICENSE'));
    assert.deepEqual(archiveOwner('linux'), ['--owner=0', '--group=0', '--numeric-owner']);
    assert.ok(!files.some(name => /electron|node_modules/.test(name)));
    for (const name of files.filter(name => name.endsWith('.mjs'))) assert.doesNotMatch(await fs.readFile(path.join(target, name), 'utf8'), /^import .*from '(?!node:|\.)/m, `${name} needs no packages`);
    if (process.platform !== 'win32') {
      // The launcher works through a link, from a directory with a space.
      await fs.symlink(process.execPath, path.join(target, 'runtime/node'));
      await fs.mkdir(path.join(dir, 'a b'));
      await fs.symlink(path.join(target, 'bin/typeroll-build-agent'), path.join(dir, 'a b/agent'));
      assert.match(execFileSync(path.join(dir, 'a b/agent'), ['--help'], { encoding: 'utf8' }), /service {2}install \| uninstall/);
    }
    assert.match(LAUNCHER, /^#!\/bin\/sh\n/);
    for (const pin of Object.values(NODE_RUNTIMES)) { assert.match(pin.sha256, /^[a-f0-9]{64}$/); assert.match(pin.url, /^https:\/\/nodejs\.org\/dist\/v22\.23\.5\//); }
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});
