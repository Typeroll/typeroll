import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BuildAgent, jobRevision, jobSecrets } from '../src/core/agent.mjs';
import { CAPABILITIES, fakeClient, fakeRunner, job, revokedError, tick } from './helpers.mjs';

const agent = (options = {}) => new BuildAgent({ capabilities: CAPABILITIES, container: { ok: true, engine: 'docker', version: '29.5.2', sandbox: 'bubblewrap' }, concurrency: 2, sleep: () => new Promise(() => {}), ...options });

test('claims fill the slots and no more', async () => {
  const client = fakeClient({ claims: [job('a'), job('b'), job('c')] }), runner = fakeRunner();
  const subject = agent({ client, runner });
  assert.equal(await subject.claimOnce(), 'claimed');
  assert.equal(await subject.claimOnce(), 'claimed');
  assert.equal(await subject.claimOnce(), 'skipped');
  assert.equal(runner.started.length, 2);
  assert.equal(subject.state, 'busy');
  assert.deepEqual(client.calls.filter(([name]) => name === 'claim').map(([, body]) => body), [CAPABILITIES, CAPABILITIES]);
  runner.started[0].finish(0);
  await subject.active.get(job('a').key)?.done ?? tick();
  await tick();
  assert.equal(subject.slotsFree, 1);
  assert.equal(await subject.claimOnce(), 'claimed');
});

test('concurrency is clamped to 1..8', async () => {
  const subject = agent({ client: fakeClient(), runner: fakeRunner() });
  await subject.setConcurrency(20); assert.equal(subject.concurrency, 8);
  await subject.setConcurrency(0); assert.equal(subject.concurrency, 1);
  await subject.setConcurrency('3'); assert.equal(subject.concurrency, 3);
});

test('pause stops claiming but keeps running builds and says paused', async () => {
  const client = fakeClient({ claims: [job('a'), job('b')] }), runner = fakeRunner();
  const subject = agent({ client, runner });
  await subject.claimOnce();
  await subject.pause();
  assert.equal(await subject.claimOnce(), 'skipped');
  assert.equal(subject.active.size, 1);
  const beat = client.calls.filter(([name]) => name === 'heartbeat').at(-1)[1];
  assert.equal(beat.state, 'paused');
  await subject.resume();
  assert.equal(await subject.claimOnce(), 'claimed');
});

test('heartbeats describe slots, the container and active builds with stage and progress', async () => {
  const client = fakeClient({ claims: [job('a', 'site_x')] }), runner = fakeRunner();
  const subject = agent({ client, runner });
  await subject.claimOnce();
  runner.started[0].onLine('TYPEROLL_STAGE {"stage":"media","progress":0.5}');
  runner.started[0].onLine('Preparing media 50/100');
  await subject.heartbeatOnce();
  const payload = client.calls.filter(([name]) => name === 'heartbeat').at(-1)[1];
  assert.deepEqual(payload, { state: 'ready', slots_total: 2, slots_free: 1, container: { ok: true, engine: 'docker', version: '29.5.2', sandbox: 'bubblewrap' },
    active: [{ task: job('a').key, site_id: 'site_x', kind: 'publication', stage: 'media', progress: 0.395 }] });
  assert.deepEqual(subject.snapshot().active[0].log, ['Preparing media 50/100']);
});

test('without a working container engine the agent is unavailable and claims nothing', async () => {
  const client = fakeClient({ claims: [job('a')] });
  const subject = agent({ client, runner: fakeRunner(), container: { ok: false, engine: null } });
  assert.equal(subject.heartbeatPayload().state, 'unavailable');
  assert.deepEqual(subject.heartbeatPayload().container, { ok: false, engine: 'none' }, 'the coordinator requires an engine name');
  assert.equal(await subject.claimOnce(), 'skipped');
  await subject.setContainer({ ok: true, engine: 'podman', version: '5.6.0', sandbox: 'bubblewrap' });
  assert.deepEqual(subject.heartbeatPayload().container, { ok: true, engine: 'podman', version: '5.6.0', sandbox: 'bubblewrap' });
  assert.equal(await subject.claimOnce(), 'claimed');
});

test('a revoked answer stops all claiming; running builds keep their own leases', async () => {
  const client = fakeClient({ claims: [job('a'), job('b')] }), runner = fakeRunner();
  const subject = agent({ client, runner });
  let revoked = 0; subject.on('revoked', () => revoked++);
  await subject.claimOnce();
  client.heartbeatAnswer = { revoked: true };
  await subject.heartbeatOnce();
  assert.equal(revoked, 1);
  assert.equal(await subject.claimOnce(), 'skipped');
  assert.equal(subject.snapshot().state, 'revoked');
  assert.equal(subject.heartbeatPayload().state, 'unavailable');
  assert.equal(runner.stopped.length, 0);
});

test('a refused agent credential (401) counts as revoked', async () => {
  const client = fakeClient({ claims: [revokedError()] });
  const subject = agent({ client, runner: fakeRunner() });
  assert.equal(await subject.claimOnce(), 'error');
  assert.equal(subject.revoked, true);
  client.heartbeatAnswer = revokedError();
  assert.equal(await subject.claimOnce(), 'skipped');
});

test('poll_ms and enabled_sites from the heartbeat are respected', async () => {
  const client = fakeClient({ claims: [job('a', 'site_other'), job('b', 'site_ok')], heartbeat: { enabled_sites: [], poll_ms: 2500 } });
  const runner = fakeRunner(), subject = agent({ client, runner });
  await subject.heartbeatOnce();
  assert.equal(subject.settings.poll_ms, 2500);
  assert.equal(await subject.claimOnce(), 'skipped', 'no enabled Sites, no claims');
  client.heartbeatAnswer = { enabled_sites: ['site_ok'] };
  await subject.heartbeatOnce();
  // A step for a Site this agent may not build is handed back, never started.
  assert.equal(await subject.claimOnce(), 'error');
  assert.deepEqual(client.released, [{ key: job('a').key, revision: 'rev-1', stage: undefined }]);
  assert.equal(await subject.claimOnce(), 'claimed');
  assert.deepEqual(runner.started.map(step => step.job.identity.site_id), ['site_ok']);
});

test('the claim loop waits poll_ms when idle, the hint while pending, and twice poll_ms after errors', async () => {
  const client = fakeClient({ claims: [null, { pending: true, retry_after_ms: 2500 }, { pending: true, retry_after_ms: 999_999 }, new Error('offline')] });
  const subject = agent({ client, runner: fakeRunner() });
  subject.settings.poll_ms = 3000;
  assert.equal(subject.claimDelay(await subject.claimOnce()), 3000);
  assert.equal(subject.claimDelay(await subject.claimOnce()), 2500);
  assert.equal(subject.claimDelay(await subject.claimOnce()), 6000, 'an out-of-range hint is ignored');
  assert.equal(subject.claimDelay(await subject.claimOnce()), 6000);
  assert.equal(subject.revoked, false);
});

test('the loops run until stop and end cleanly', async () => {
  const client = fakeClient();
  const subject = agent({ client, runner: fakeRunner(), sleep: (ms, signal) => new Promise(resolve => { const timer = setTimeout(resolve, 5); signal?.addEventListener('abort', () => { clearTimeout(timer); resolve(); }); }) });
  subject.start();
  for (let turn = 0; turn < 400 && !['claim', 'queue'].every(name => client.calls.some(([call]) => call === name)); turn++) await new Promise(resolve => setTimeout(resolve, 5));
  await subject.stop();
  assert.ok(client.calls.some(([name]) => name === 'claim'));
  assert.ok(client.calls.some(([name]) => name === 'queue'));
  assert.equal(client.calls.filter(([name]) => name === 'heartbeat').at(-1)[1].state, 'unavailable', 'the last heartbeat says this agent stopped');
  assert.equal(subject.snapshot().state, 'stopped');
});

test('graceful stop claims nothing more and waits for running builds to finish', async () => {
  const client = fakeClient({ claims: [job('a')] }), runner = fakeRunner();
  const subject = agent({ client, runner });
  await subject.claimOnce();
  const stopping = subject.stop();
  await tick();
  assert.equal(subject.stopped, false);
  assert.equal(await subject.claimOnce(), 'skipped');
  assert.equal(subject.heartbeatPayload().state, 'unavailable');
  runner.started[0].finish(0);
  await stopping;
  assert.equal(subject.stopped, true);
  assert.deepEqual(client.released, []);
  assert.equal(subject.recent[0].status, 'completed');
});

test('forced stop stops containers and hands each step back with its stage', async () => {
  const client = fakeClient({ claims: [job('a'), job('b')] }), runner = fakeRunner();
  const subject = agent({ client, runner });
  await subject.claimOnce(); await subject.claimOnce();
  runner.started[0].onLine('TYPEROLL_STAGE {"stage":"rendering"}');
  await subject.stop({ force: true });
  assert.deepEqual(runner.stopped.sort(), [job('a').key, job('b').key].sort());
  assert.deepEqual(client.released.map(entry => [entry.key, entry.stage]).sort(), [[job('a').key, 'rendering'], [job('b').key, 'source']].sort());
  assert.deepEqual(client.failures, [], 'a stopped step is released, not reported as a container failure');
  assert.deepEqual(subject.recent.map(entry => entry.status), ['stopped', 'stopped']);
});

test('a container that dies before the executor reports is reported failed', async () => {
  const client = fakeClient({ claims: [job('a')] }), runner = fakeRunner();
  const subject = agent({ client, runner });
  await subject.claimOnce();
  runner.started[0].onLine('TYPEROLL_STAGE {"stage":"dependencies"}');
  runner.started[0].finish(137);
  await subject.recent.length || new Promise(resolve => subject.once('finished', resolve));
  assert.deepEqual(client.failures, [{ key: job('a').key, revision: 'rev-1', code: 'build_agent_container_killed', stage: 'dependencies' }]);
});

test('a claimed job is shown without its credentials', () => {
  const claimed = { ...job('a'), media_access: { access_key_id: 'AKIAEXAMPLEKEY', secret_access_key: 'very-secret-key-value' }, source_url: 'https://acct.r2.cloudflarestorage.com/source?X-Amz-Signature=abcdef123456' };
  assert.deepEqual(jobSecrets(claimed).sort(), [claimed.token, 'AKIAEXAMPLEKEY', 'very-secret-key-value', claimed.source_url].sort());
  assert.equal(jobRevision({ revision: 'r' }), 'r');
  assert.equal(jobRevision({ engine_revision: 'e' }), 'e');
  assert.equal(jobRevision({}), '');
});

test('update_required from a heartbeat or a 426 claim stops claiming; the queue goes on', async () => {
  const { PortalError } = await import('../src/core/api.mjs');
  const client = fakeClient({ claims: [new PortalError(426, 'Update the build agent.', 'build_agent_update_required', { min_version: '0.2.0', latest_version: '0.2.1', update_required: true }), job('a')] });
  const subject = agent({ client, runner: fakeRunner() });
  const events = []; subject.on('update-required', gate => events.push(gate));
  assert.equal(await subject.claimOnce(), 'update_required');
  assert.deepEqual(subject.version, { min_version: '0.2.0', latest_version: '0.2.1', update_required: true });
  assert.equal(events.length, 1);
  assert.equal(await subject.claimOnce(), 'skipped');
  assert.equal(subject.heartbeatPayload().state, 'unavailable');
  await subject.refreshQueue();
  assert.ok(client.calls.some(([name]) => name === 'queue'));
  // A heartbeat that accepts this version again resumes claiming.
  client.heartbeatAnswer = { min_version: '0.1.0', latest_version: '0.2.1', update_required: false };
  await subject.heartbeatOnce();
  assert.equal(subject.version.update_required, false);
  assert.equal(await subject.claimOnce(), 'claimed');
  client.heartbeatAnswer = { min_version: '0.3.0', latest_version: '0.3.0', update_required: true };
  await subject.heartbeatOnce();
  assert.equal(events.length, 2);
  assert.equal(subject.canClaim(), false);
});

test('no step is claimed or started while the sandbox is unknown or unavailable', async () => {
  for (const sandbox of [undefined, 'unavailable', 'unconfined']) {
    const client = fakeClient({ claims: [job('a')] });
    const subject = agent({ client, runner: fakeRunner(), container: { ok: true, engine: 'docker', version: '29.5.2', ...(sandbox ? { sandbox } : {}) } });
    assert.equal(subject.canClaim(), false, String(sandbox));
    assert.equal(subject.heartbeatPayload().state, 'unavailable');
    assert.equal(subject.heartbeatPayload().container.ok, false);
    assert.equal(await subject.claimOnce(), 'skipped');
    assert.equal(client.calls.filter(([name]) => name === 'claim').length, 0);
  }
});

test('a claimed step that cannot start is handed back at once', async () => {
  const client = fakeClient({ claims: [job('a')] });
  const runner = { start() { throw Error('The build sandbox is not known yet; no step starts.'); } };
  const subject = agent({ client, runner });
  assert.equal(await subject.claimOnce(), 'error');
  assert.deepEqual(client.released.map(entry => entry.key), [job('a').key]);
  assert.equal(subject.active.size, 0);
});

test('a revoked agent says why, by the coordinator\'s reason', async () => {
  const { REVOKED_MESSAGES } = await import('../src/core/agent.mjs');
  for (const reason of ['revoked', 'grant_revoked', 'role_removed']) {
    const client = fakeClient({ heartbeat: { revoked: true, reason } });
    const subject = agent({ client, runner: fakeRunner() });
    const reasons = []; subject.on('revoked', value => reasons.push(value));
    await subject.heartbeatOnce();
    assert.equal(subject.lastError, REVOKED_MESSAGES[reason]);
    assert.deepEqual(reasons, [reason]);
    assert.equal(subject.snapshot().revoked_reason, reason);
  }
  const { PortalError } = await import('../src/core/api.mjs');
  const subject = agent({ client: fakeClient({ claims: [new PortalError(401, 'revoked', 'build_agent_revoked', { reason: 'role_removed' })] }), runner: fakeRunner() });
  await subject.claimOnce();
  assert.equal(subject.lastError, REVOKED_MESSAGES.role_removed);
});

test('deactivated in the portal: running builds are handed back, nothing is claimed, and activating is enough', async () => {
  const client = fakeClient({ claims: [job('a'), job('b')] }), runner = fakeRunner();
  const subject = agent({ client, runner });
  await subject.claimOnce();
  client.heartbeat = async () => ({ enabled_sites: [], poll_ms: 5000, fallback_ms: 60000, revoked: false, deactivated: true });
  await subject.heartbeatOnce();
  await tick(); await tick();
  assert.deepEqual(client.released.map(entry => entry.key), [job('a').key]);
  assert.equal(subject.snapshot().state, 'deactivated');
  assert.equal(subject.heartbeatPayload().state, 'paused');
  assert.equal(subject.revoked, false);
  assert.equal(await subject.claimOnce(), 'skipped');
  client.heartbeat = async () => ({ enabled_sites: 'all', poll_ms: 5000, fallback_ms: 60000, revoked: false, deactivated: false });
  await subject.heartbeatOnce();
  assert.equal(await subject.claimOnce(), 'claimed');
});

test('a step that stopped because of the deactivation is given back once, and an ordinary refusal is still a failure', async () => {
  for (const deactivated of [true, false]) {
    const client = fakeClient({ claims: [job('a')] }), runner = fakeRunner();
    const subject = agent({ client, runner });
    await subject.claimOnce();
    client.reportFailure = async () => false;
    client.heartbeat = async () => ({ enabled_sites: 'all', poll_ms: 5000, fallback_ms: 60000, revoked: false, deactivated });
    const { done } = subject.active.get(job('a').key);
    runner.started[0].finish(1);
    await done;
    assert.equal(client.released.length, deactivated ? 1 : 0);
    assert.equal(subject.recent[0].status, deactivated ? 'stopped' : 'failed');
    assert.equal(subject.active.size, 0);
  }
});

test('a 403 cache refusal never revokes the agent', async () => {
  const { PortalError } = await import('../src/core/api.mjs');
  const subject = agent({ client: fakeClient({ claims: [new PortalError(403, 'Agents never write the dependency cache.', 'build_agent_cache_write_refused')] }), runner: fakeRunner() });
  assert.equal(await subject.claimOnce(), 'error');
  assert.equal(subject.revoked, false);
  assert.equal(subject.canClaim(), true);
});
