import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { CAPABILITIES_LABEL, CONTEXT_LABEL, PLATFORM_LABEL } from '../src/core/container.mjs';
import { FileCredentialStore, SettingsStore } from '../src/core/credentials.mjs';
import { AgentService } from '../src/core/service.mjs';

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

test('sign-in registers this computer, stores the credential and starts building; sign-out forgets it', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'typeroll-agent-service-'));
  const context = path.join(dir, 'context');
  await fs.mkdir(context);
  const capabilities = { protocol: 1, render_cache: true, dependency_cache: true, dependency_cache_format: 3 };
  await fs.writeFile(path.join(context, 'image.json'), JSON.stringify({ app_version: '0.1.0', core_version: '0.3.79', context_sha256: 'c'.repeat(64), capabilities }));
  await fs.writeFile(path.join(context, 'seccomp-bubblewrap.json'), JSON.stringify({ defaultAction: 'SCMP_ACT_ERRNO', syscalls: [] }));
  const requests = [], heartbeats = [], probes = [];
  const fetchImpl = async (url, init = {}) => {
    const target = new URL(url); requests.push(`${init.method ?? 'GET'} ${target.pathname}`);
    if (target.pathname === '/.well-known/oauth-authorization-server') return json({ issuer: 'https://portal.example.com', authorization_endpoint: 'https://portal.example.com/authorize', token_endpoint: 'https://portal.example.com/token', registration_endpoint: 'https://portal.example.com/register', code_challenge_methods_supported: ['S256'] });
    if (target.pathname === '/register') return json({ client_id: 'client' }, 201);
    if (target.pathname === '/token') return json({ access_token: 'access' });
    if (target.pathname === '/api/build-agents') {
      assert.deepEqual(JSON.parse(init.body).scope, { type: 'organization' });
      return json({ agent_id: 'agt_1', org_id: 'org_1', agent_secret: 'x'.repeat(40), org_name: 'Northwind', expires_at: '2027-03-02T00:00:00.000Z' }, 201);
    }
    if (target.pathname.endsWith('/heartbeat')) { heartbeats.push(JSON.parse(init.body)); return json({ enabled_sites: 'all', poll_ms: 60000, fallback_ms: 60000, revoked: false }); }
    if (target.pathname.endsWith('/queue')) return json([]);
    if (target.pathname.endsWith('/claim')) { assert.deepEqual(JSON.parse(init.body), { protocol: 1, render_cache: true, provider: 'agent' }); return json(null); }
    return json({}, 404);
  };
  const exec = async (binary, args) => {
    if (args[0] === '--version') return binary === 'docker' ? { code: 0, stdout: 'Docker version 29.7.2' } : { code: null, error: 'ENOENT' };
    if (args[0] === 'info') return { code: 0, stdout: JSON.stringify({ ServerVersion: '29.5.2', NCPU: 4, MemTotal: 8 * 1024 ** 3, Architecture: 'aarch64' }) };
    if (args[0] === 'image') return { code: 0, stdout: `sha256:${'e'.repeat(64)} ${JSON.stringify({ [CONTEXT_LABEL]: 'c'.repeat(64), [PLATFORM_LABEL]: 'linux/arm64', [CAPABILITIES_LABEL]: JSON.stringify(capabilities) })}` };
    if (args[0] === 'run' && (args.includes('/usr/bin/bwrap') || args.includes('/usr/sbin/nft'))) { probes.push(args); return { code: 0, stdout: '', stderr: '' }; }
    return { code: 1, stderr: 'unexpected' };
  };
  const credentials = new FileCredentialStore(path.join(dir, 'agent-credential.json'));
  const service = new AgentService({ credentials, settings: new SettingsStore(path.join(dir, 'settings.json')), contextDir: context, appVersion: '0.1.0', fetchImpl, exec, cpus: 8,
    openBrowser: url => new Promise(resolve => { const authorize = new URL(url); http.get(`${authorize.searchParams.get('redirect_uri')}?code=c&state=${authorize.searchParams.get('state')}`, response => { response.resume(); response.on('end', resolve); }); }) });
  try {
    await service.init();
    assert.equal(service.snapshot().signed_in, false);
    assert.equal(service.snapshot().image.state, 'ready');
    assert.deepEqual(service.containerStatus(), { ok: true, engine: 'docker', version: '29.5.2', sandbox: 'bubblewrap' });
    assert.equal(service.snapshot().image.platform, 'linux/arm64');
    assert.ok(probes.every(args => args.includes(`sha256:${'e'.repeat(64)}`) && args.includes(`seccomp=${path.join(context, 'seccomp-bubblewrap.json')}`)), 'the probe runs the image ID with the bundled profile');
    await service.signIn({ portal: 'https://portal.example.com', scopeType: 'organization', name: 'Laptop' });
    const snapshot = service.snapshot();
    assert.deepEqual(snapshot.credential, { portal: 'https://portal.example.com', agent_id: 'agt_1', org_id: 'org_1', org_name: 'Northwind', site_id: null, site_name: null, scope_type: 'organization', name: 'Laptop', expires_at: '2027-03-02T00:00:00.000Z' });
    assert.ok(!JSON.stringify(snapshot).includes('x'.repeat(40)), 'the window never sees the agent secret');
    assert.equal((await credentials.load()).agent_secret, 'x'.repeat(40));
    assert.equal(snapshot.settings.concurrency, 2, 'default: half the CPUs, at most two');
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.ok(requests.includes('POST /api/build-agents/agt_1/heartbeat'));
    assert.equal(heartbeats[0].container.sandbox, 'bubblewrap');
    await service.setConcurrency(3);
    assert.equal(service.agent.concurrency, 3);
    await service.signOut();
    assert.ok(requests.includes('POST /api/build-agents/agt_1/sign-out'), 'the portal is told, so the secret stops working there too');
    assert.equal(await credentials.load(), null, 'signed out here even though this portal answered 404');
    assert.equal(service.agent, null);
  } finally { await service.stopAgent().catch(() => {}); service.close(); await fs.rm(dir, { recursive: true, force: true }); }
});

test('the consent screen decides the registered scope', async () => {
  const { approvedScope } = await import('../src/core/service.mjs');
  assert.deepEqual(approvedScope({ org_id: 'org_1', site_id: 'site_1' }), { type: 'site', site_id: 'site_1' });
  assert.deepEqual(approvedScope({ org_id: 'org_1' }), { type: 'organization' });
});

test('the seccomp profile is the bundled file, or a copy inside the managed Lima VM', async () => {
  const { prepareSeccompProfile } = await import('../src/core/service.mjs');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'typeroll-agent-seccomp-'));
  try {
    const profile = JSON.stringify({ defaultAction: 'SCMP_ACT_ERRNO', syscalls: [] });
    await fs.writeFile(path.join(dir, 'seccomp-bubblewrap.json'), profile);
    assert.equal(await prepareSeccompProfile({ contextDir: dir, runtime: null, exec: async () => { throw Error('nothing runs'); } }), path.join(dir, 'seccomp-bubblewrap.json'));
    const calls = [];
    const runtime = { kind: 'lima', limactl: '/data/runtime/lima/bin/limactl', env: { LIMA_HOME: '/data/runtime/lima-home' } };
    assert.equal(await prepareSeccompProfile({ contextDir: dir, runtime, exec: async (binary, args, options) => { calls.push({ binary, args, options }); return { code: 0 }; } }), '/etc/typeroll-build-agent/seccomp-bubblewrap.json');
    assert.equal(calls[0].binary, '/data/runtime/lima/bin/limactl');
    assert.equal(calls[0].options.input, profile);
    assert.equal(calls[0].options.env.LIMA_HOME, '/data/runtime/lima-home');
    await assert.rejects(prepareSeccompProfile({ contextDir: dir, runtime, exec: async () => ({ code: 1, stderr: 'no such instance' }) }), /Could not copy the seccomp profile/);
    await fs.writeFile(path.join(dir, 'seccomp-bubblewrap.json'), JSON.stringify({ defaultAction: 'SCMP_ACT_ALLOW' }));
    await assert.rejects(prepareSeccompProfile({ contextDir: dir, runtime: null }), /invalid/, 'an allow-all profile is never used');
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('without bubblewrap or network rules nothing builds until a later probe finds both', async () => {
  let blocked = 'nft';
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'typeroll-agent-unavailable-'));
  try {
    const capabilities = { protocol: 1 };
    await fs.writeFile(path.join(dir, 'image.json'), JSON.stringify({ app_version: '0.1.0', core_version: '0.3.79', context_sha256: 'c'.repeat(64), capabilities }));
    await fs.writeFile(path.join(dir, 'seccomp-bubblewrap.json'), JSON.stringify({ defaultAction: 'SCMP_ACT_ERRNO', syscalls: [] }));
    const exec = async (binary, args) => {
      if (args[0] === '--version') return binary === 'docker' ? { code: 0, stdout: 'Docker version 29.7.2' } : { code: null, error: 'ENOENT' };
      if (args[0] === 'info') return { code: 0, stdout: JSON.stringify({ ServerVersion: '29.5.2', NCPU: 4, MemTotal: 8 * 1024 ** 3, Architecture: 'aarch64' }) };
      if (args[0] === 'image') return { code: 0, stdout: `sha256:${'e'.repeat(64)} ${JSON.stringify({ [CONTEXT_LABEL]: 'c'.repeat(64), [PLATFORM_LABEL]: 'linux/arm64', [CAPABILITIES_LABEL]: JSON.stringify(capabilities) })}` };
      if (args.includes('/usr/bin/bwrap') && blocked === 'bwrap') return { code: 1, stderr: 'bwrap: Creating new namespace failed' };
      if (args.includes('/usr/sbin/nft') && blocked) return { code: 1, stderr: 'Error: Could not process rule: Operation not permitted' };
      return { code: 0, stdout: '', stderr: '' };
    };
    const service = new AgentService({ credentials: new FileCredentialStore(path.join(dir, 'c.json')), settings: new SettingsStore(path.join(dir, 's.json')), contextDir: dir, appVersion: '0.1.0', exec, openBrowser: () => {}, cpus: 4 });
    try {
      await service.init();
      for (const cause of ['nft', 'bwrap', 'bwrap']) {
        blocked = cause;
        await service.refreshEngine();
        assert.equal(service.sandbox.sandbox, 'unavailable', cause);
        assert.deepEqual(service.containerStatus(), { ok: false, engine: 'docker', version: '29.5.2' }, 'no sandbox the agent may use is reported');
      }
      assert.equal(service.messages.filter(entry => entry.message.includes('Creating new namespace failed')).length, 1, 'the same refusal is logged once');
      blocked = null;
      await service.refreshEngine();
      assert.equal(service.containerStatus().ok, true, 'the watch finds an engine that can sandbox builds again');
      service.sandbox = { sandbox: 'bubblewrap' }; service.image = { ...service.image, id: undefined };
      assert.equal(service.containerStatus().ok, false, 'never without the recorded image ID');
    } finally { service.close(); }
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('a running agent sees the container as not ready while the image is rebuilt and probed', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'typeroll-agent-refresh-'));
  try {
    const capabilities = { protocol: 1 };
    await fs.writeFile(path.join(dir, 'image.json'), JSON.stringify({ app_version: '0.1.0', core_version: '0.3.79', context_sha256: 'c'.repeat(64), capabilities }));
    await fs.writeFile(path.join(dir, 'seccomp-bubblewrap.json'), JSON.stringify({ defaultAction: 'SCMP_ACT_ERRNO', syscalls: [] }));
    const exec = async (binary, args) => {
      if (args[0] === '--version') return binary === 'docker' ? { code: 0, stdout: 'Docker version 29.7.2' } : { code: null, error: 'ENOENT' };
      if (args[0] === 'info') return { code: 0, stdout: JSON.stringify({ ServerVersion: '29.5.2', NCPU: 4, MemTotal: 8 * 1024 ** 3, Architecture: 'aarch64' }) };
      if (args[0] === 'image') return { code: 0, stdout: `sha256:${'e'.repeat(64)} ${JSON.stringify({ [CONTEXT_LABEL]: 'c'.repeat(64), [PLATFORM_LABEL]: 'linux/arm64', [CAPABILITIES_LABEL]: JSON.stringify(capabilities) })}` };
      return { code: 0, stdout: '', stderr: '' };
    };
    const service = new AgentService({ credentials: new FileCredentialStore(path.join(dir, 'c.json')), settings: new SettingsStore(path.join(dir, 's.json')), contextDir: dir, appVersion: '0.1.0', exec, openBrowser: () => {}, cpus: 4 });
    try {
      await service.init();
      assert.equal(service.containerStatus().ok, true);
      const seen = [];
      service.agent = { setContainer: async container => { seen.push(container); }, snapshot: () => null };
      await service.refreshEngine({ engine: 'docker' });
      assert.equal(seen[0].ok, false, 'not ready from the start of the rebuild');
      assert.equal(seen[0].sandbox, undefined);
      assert.equal(seen.at(-1).ok, true, 'ready again once probed');
    } finally { service.agent = null; service.close(); }
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});
