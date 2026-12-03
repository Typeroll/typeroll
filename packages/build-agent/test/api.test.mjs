import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AgentClient, PortalError, heartbeatSettings, registerAgent } from '../src/core/api.mjs';

const recorder = answers => {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method ?? 'GET', headers: init.headers ?? {}, body: init.body ? JSON.parse(init.body) : undefined });
    const answer = answers.shift() ?? [200, null];
    return new Response(JSON.stringify(answer[1]), { status: answer[0], headers: { 'Content-Type': 'application/json' } });
  };
  return { calls, fetchImpl };
};
const client = fetchImpl => new AgentClient({ portal: 'https://portal.example.com', agentId: 'agt_1', orgId: 'org_1', secret: 'secret-secret-secret', appVersion: '0.1.0', fetchImpl });

test('registration sends the contract body with the OAuth token and validates the answer', async () => {
  const { calls, fetchImpl } = recorder([[201, { agent_id: 'ba' + 'f'.repeat(24), org_id: 'org_1', site_id: 'site_9', agent_secret: 'S'.repeat(43), scope: { type: 'site', site_id: 'site_9' }, org_name: 'Northwind', poll_ms: 5000, heartbeat_ms: 10000 }]]);
  const result = await registerAgent({ portal: 'https://portal.example.com', accessToken: 'oauth-access', name: 'Laptop', platform: 'darwin', arch: 'arm64', appVersion: '0.1.0', concurrency: 2, scope: { type: 'site', site_id: 'site_9' } }, fetchImpl);
  assert.equal(calls[0].url, 'https://portal.example.com/api/build-agents');
  assert.equal(calls[0].headers.Authorization, 'Bearer oauth-access');
  assert.deepEqual(calls[0].body, { name: 'Laptop', platform: 'darwin', arch: 'arm64', app_version: '0.1.0', concurrency: 2, scope: { type: 'site', site_id: 'site_9' } });
  assert.equal(result.site_id, 'site_9');
  assert.equal(result.expires_at, null, 'no expiry named');
  await assert.rejects(registerAgent({ portal: 'https://p.example', accessToken: 't', name: 'n', platform: 'linux', arch: 'x64', appVersion: '0.1.0', concurrency: 1, scope: { type: 'site', site_id: 'site_9' } },
    recorder([[201, { agent_id: 'agt_1', org_id: 'org_1', agent_secret: 'short' }]]).fetchImpl), /unexpected response/);
  await assert.rejects(registerAgent({ portal: 'https://p.example', accessToken: 't', name: 'n', platform: 'linux', arch: 'x64', appVersion: '0.1.0', concurrency: 1, scope: { type: 'agency' } }, fetchImpl), TypeError);
});

test('agent calls use the Agent credential; claims add provider agent to the executor capabilities', async () => {
  const { calls, fetchImpl } = recorder([[200, { enabled_sites: ['s1', 7], poll_ms: 10, fallback_ms: 60000, revoked: false }], [200, [{ task: 't' }]], [200, null]]);
  const subject = client(fetchImpl);
  const settings = await subject.heartbeat({ state: 'ready', slots_total: 1, slots_free: 1, container: { ok: true, engine: 'docker' }, active: [] });
  assert.deepEqual(settings, { enabled_sites: ['s1'], poll_ms: 1000, fallback_ms: 60000, revoked: false, min_version: null, latest_version: null, update_required: false });
  assert.deepEqual(await subject.queue(), [{ task: 't' }]);
  assert.equal(await subject.claim({ protocol: 1, render_cache: true }), null);
  assert.deepEqual(calls.map(call => [call.method, call.url.replace('https://portal.example.com', '')]),
    [['POST', '/api/build-agents/agt_1/heartbeat'], ['GET', '/api/build-agents/agt_1/queue'], ['POST', '/api/builds/runner/org_1/claim']]);
  assert.ok(calls.every(call => call.headers.Authorization === 'Agent agt_1.secret-secret-secret'));
  assert.ok(calls.every(call => call.headers['Typeroll-Build-Agent-Version'] === '0.1.0'), 'every agent call names this version');
  assert.deepEqual(calls[2].body, { protocol: 1, render_cache: true, provider: 'agent' });
  await assert.rejects(subject.heartbeat({ state: 'working' }), TypeError);
});

test('401 and 403 mark the agent revoked', async () => {
  for (const status of [401, 403]) {
    await assert.rejects(client(recorder([[status, { error: 'revoked' }]]).fetchImpl).queue(), error => error instanceof PortalError && error.revoked);
  }
  await assert.rejects(client(recorder([[500, {}]]).fetchImpl).queue(), error => error instanceof PortalError && !error.revoked);
});

test('a stopped step is released with its lease token, or reported failed where release is unknown', async () => {
  const claimed = { key: 'k'.repeat(64), lease_id: 'lease', token: 'job-token' };
  const released = recorder([[200, { ok: true }]]);
  assert.equal(await client(released.fetchImpl).release(claimed, 'rev', 'media'), 'released');
  assert.equal(released.calls[0].url, 'https://portal.example.com/api/builds/runner/org_1/release');
  assert.equal(released.calls[0].headers.Authorization, 'Bearer job-token');
  assert.deepEqual(released.calls[0].body, { revision: 'rev', key: claimed.key, lease_id: 'lease', reason: 'agent_stopped' });
  const older = recorder([[404, { error: 'Not found' }], [200, { ok: true }]]);
  assert.equal(await client(older.fetchImpl).release(claimed, 'rev', 'media'), 'failed');
  assert.deepEqual(older.calls[1].body, { revision: 'rev', key: claimed.key, lease_id: 'lease', code: 'build_agent_stopped', stage: 'media' });
});

test('a failure the executor already reported is not reported twice', async () => {
  const claimed = { key: 'k', lease_id: 'l', token: 't' };
  assert.equal(await client(recorder([[409, { error: 'expired' }]]).fetchImpl).reportFailure(claimed, 'r', 'build_agent_container_exit', 'media'), false);
  assert.equal(await client(recorder([[200, {}]]).fetchImpl).reportFailure(claimed, 'r', 'build_agent_container_exit', 'media'), true);
  await assert.rejects(client(recorder([[500, {}]]).fetchImpl).reportFailure(claimed, 'r', 'x', 'media'), PortalError);
});

test('heartbeat answers fall back to safe defaults', () => {
  assert.deepEqual(heartbeatSettings(null), { enabled_sites: [], fallback_ms: 60000, poll_ms: 5000, revoked: false, min_version: null, latest_version: null, update_required: false });
  assert.deepEqual(heartbeatSettings({ enabled_sites: 'all', poll_ms: 999_999, revoked: 'yes', min_version: '0.1.0', latest_version: 'latest', update_required: 'true' }),
    { enabled_sites: 'all', fallback_ms: 60000, poll_ms: 60000, revoked: false, min_version: '0.1.0', latest_version: null, update_required: false });
});

test('a claim below the minimum version is a 426 the agent understands', async () => {
  const { fetchImpl } = recorder([[426, { error: 'Update the build agent.', code: 'build_agent_update_required', details: { min_version: '0.2.0', latest_version: '0.2.1', update_required: true } }]]);
  await assert.rejects(client(fetchImpl).claim({ protocol: 1 }), error => error instanceof PortalError && error.updateRequired && !error.revoked && error.details.min_version === '0.2.0');
  assert.throws(() => new AgentClient({ portal: 'https://p.example', agentId: 'a', orgId: 'o', secret: 's', appVersion: 'dev' }), TypeError);
});

test('registration keeps the secret\'s expiry when the portal names one', async () => {
  const body = { agent_id: 'ba' + 'f'.repeat(24), org_id: 'org_1', agent_secret: 'S'.repeat(43), expires_at: '2027-03-02T10:00:00.000Z' };
  const input = { portal: 'https://p.example', accessToken: 't', name: 'n', platform: 'linux', arch: 'x64', appVersion: '0.1.0', concurrency: 1, scope: { type: 'organization' } };
  assert.equal((await registerAgent(input, recorder([[201, body]]).fetchImpl)).expires_at, '2027-03-02T10:00:00.000Z');
  assert.equal((await registerAgent(input, recorder([[201, { ...body, expires_at: 'soon' }]]).fetchImpl)).expires_at, null);
});

test('revocation reasons are read from heartbeats and 401 answers; a 403 cache refusal is not a revocation', async () => {
  assert.deepEqual(heartbeatSettings({ revoked: true, reason: 'expired' }).reason, 'expired');
  assert.deepEqual(heartbeatSettings({ revoked: true, reason: 'something new' }).reason, 'revoked');
  assert.equal('reason' in heartbeatSettings({ revoked: false, reason: 'expired' }), false);
  await assert.rejects(client(recorder([[401, { error: 'revoked', code: 'build_agent_revoked', details: { reason: 'grant_revoked' } }]]).fetchImpl).queue(),
    error => error.revoked && error.reason === 'grant_revoked');
  await assert.rejects(client(recorder([[403, { error: 'Agents never write the dependency cache.', code: 'build_agent_cache_write_refused' }]]).fetchImpl).claim({ protocol: 1 }),
    error => error instanceof PortalError && error.status === 403 && !error.revoked && error.reason === undefined);
  await assert.rejects(client(recorder([[403, { error: 'Forbidden', code: 'build_agent_forbidden' }]]).fetchImpl).queue(), error => error.revoked && error.reason === 'revoked');
});
