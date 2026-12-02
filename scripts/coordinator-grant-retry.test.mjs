import { test } from 'node:test';
import assert from 'node:assert/strict';
import { requestBuildCoordinator } from '../packages/portal/src/lib/builds/executor.mjs';
const base = { root: 'https://coordinator.example.test/api/builds/runner/org', revision: 'revision', action: 'direct-upload', token: 'synthetic-only', body: { key: 'task', lease: 'lease' } };
for (const status of [502, 503, 504]) test(`retries one transient ${status} upload grant with identical scope`, async () => {
  const calls = [], waits = [], logs = []; let cancelled = 0;
  const grant = { jwt: 'synthetic-grant', target: { account: 'account', project: 'project' } };
  const result = await requestBuildCoordinator({ ...base, wait: async ms => waits.push(ms), log: x => logs.push(x), fetchImpl: async (url, init) => {
    calls.push({ url, init });
    return calls.length === 1 ? { ok: false, status, body: { cancel: async () => { cancelled++; } } } : Response.json(grant);
  } });
  assert.deepEqual(result, grant); assert.equal(calls.length, 2); assert.equal(cancelled, 1); assert.deepEqual(waits, [250]);
  assert.equal(calls[0].url, calls[1].url); assert.equal(calls[0].init.body, calls[1].init.body); assert.deepEqual(calls[0].init.headers, calls[1].init.headers);
  assert.notEqual(calls[0].init.signal, calls[1].init.signal);
  assert.equal(logs.length, 1); assert.doesNotMatch(logs[0], /synthetic|example|task|lease|jwt/);
});
for (const status of [400, 401, 403, 409, 429, 500]) test(`does not retry upload grant status ${status}`, async () => {
  let calls = 0;
  await assert.rejects(requestBuildCoordinator({ ...base, wait: async () => assert.fail('unexpected retry'), fetchImpl: async () => { calls++; return new Response('private failure', { status }); } }), new RegExp(`^Error: coordinator_${status}$`));
  assert.equal(calls, 1);
});
for (const action of ['claim', 'warm-claim', 'complete', 'fail', 'heartbeat', 'media-checkpoint', 'upload', 'media-access']) test(`does not replay the ${action} callback`, async () => {
  let calls = 0;
  await assert.rejects(requestBuildCoordinator({ ...base, action, wait: async () => assert.fail('unexpected retry'), fetchImpl: async () => { calls++; return new Response('private failure', { status: 502 }); } }), /coordinator_502/);
  assert.equal(calls, 1);
});
test('stops after the second failed grant without exposing response content', async () => {
  let calls = 0;
  await assert.rejects(requestBuildCoordinator({ ...base, wait: async () => {}, log: () => { throw Error('private log sink'); }, fetchImpl: async () => { calls++; return new Response('private token or upstream detail', { status: 503 }); } }), /^Error: coordinator_503$/);
  assert.equal(calls, 2);
});
test('keeps transport failures and malformed successful responses outside the retry policy', async () => {
  for (const fetchImpl of [async () => { throw Error('transport failed'); }, async () => new Response('{', { status: 200 })]) {
    let waits = 0; await assert.rejects(requestBuildCoordinator({ ...base, fetchImpl, wait: async () => { waits++; } })); assert.equal(waits, 0);
  }
});
