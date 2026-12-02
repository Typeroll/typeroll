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
  const requests = [], heartbeats = [];
  const fetchImpl = async (url, init = {}) => {
    const target = new URL(url); requests.push(`${init.method ?? 'GET'} ${target.pathname}`);
    if (target.pathname === '/.well-known/oauth-authorization-server') return json({ authorization_endpoint: 'https://portal.example.com/authorize', token_endpoint: 'https://portal.example.com/token', registration_endpoint: 'https://portal.example.com/register', code_challenge_methods_supported: ['S256'] });
    if (target.pathname === '/register') return json({ client_id: 'client' }, 201);
    if (target.pathname === '/token') return json({ access_token: 'access' });
    if (target.pathname === '/api/build-agents') {
      assert.deepEqual(JSON.parse(init.body).scope, { type: 'organization' });
      return json({ agent_id: 'agt_1', org_id: 'org_1', agent_secret: 'x'.repeat(40), org_name: 'Northwind' }, 201);
    }
    if (target.pathname.endsWith('/heartbeat')) { heartbeats.push(JSON.parse(init.body)); return json({ enabled_sites: 'all', poll_ms: 60000, fallback_ms: 60000, revoked: false }); }
    if (target.pathname.endsWith('/queue')) return json([]);
    if (target.pathname.endsWith('/claim')) { assert.deepEqual(JSON.parse(init.body), { protocol: 1, render_cache: true, provider: 'agent' }); return json(null); }
    return json({}, 404);
  };
  const exec = async (binary, args) => {
    if (args[0] === '--version') return binary === 'docker' ? { code: 0, stdout: 'Docker version 29.7.2' } : { code: null, error: 'ENOENT' };
    if (args[0] === 'info') return { code: 0, stdout: JSON.stringify({ ServerVersion: '29.5.2', NCPU: 4, MemTotal: 8 * 1024 ** 3, Architecture: 'aarch64' }) };
    if (args[0] === 'image') return { code: 0, stdout: JSON.stringify({ [CONTEXT_LABEL]: 'c'.repeat(64), [PLATFORM_LABEL]: 'linux/arm64', [CAPABILITIES_LABEL]: JSON.stringify(capabilities) }) };
    if (args[0] === 'run' && args.includes('/usr/bin/bwrap')) return { code: 0, stdout: '', stderr: '' };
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
    await service.signIn({ portal: 'https://portal.example.com', scopeType: 'organization', name: 'Laptop' });
    const snapshot = service.snapshot();
    assert.deepEqual(snapshot.credential, { portal: 'https://portal.example.com', agent_id: 'agt_1', org_id: 'org_1', org_name: 'Northwind', site_id: null, site_name: null, scope_type: 'organization', name: 'Laptop' });
    assert.ok(!JSON.stringify(snapshot).includes('x'.repeat(40)), 'the window never sees the agent secret');
    assert.equal((await credentials.load()).agent_secret, 'x'.repeat(40));
    assert.equal(snapshot.settings.concurrency, 2, 'default: half the CPUs, at most two');
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.ok(requests.includes('POST /api/build-agents/agt_1/heartbeat'));
    assert.equal(heartbeats[0].container.sandbox, 'bubblewrap');
    await service.setConcurrency(3);
    assert.equal(service.agent.concurrency, 3);
    await service.signOut();
    assert.equal(await credentials.load(), null);
    assert.equal(service.agent, null);
  } finally { await service.stopAgent().catch(() => {}); service.close(); await fs.rm(dir, { recursive: true, force: true }); }
});

test('the consent screen decides the registered scope', async () => {
  const { approvedScope } = await import('../src/core/service.mjs');
  assert.deepEqual(approvedScope({ org_id: 'org_1', site_id: 'site_1' }), { type: 'site', site_id: 'site_1' });
  assert.deepEqual(approvedScope({ org_id: 'org_1' }), { type: 'organization' });
});
