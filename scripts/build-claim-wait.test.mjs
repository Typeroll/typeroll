import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { claimNextBuild } from '../packages/portal/src/lib/builds/executor.mjs';
import { prepareUploader, UPLOADER_ENTRY } from '../packages/portal/src/lib/builds/uploader-install.mjs';
import { CLAIM_WAIT_MS, CLAIM_WAIT_INTERVAL_MS } from '../packages/portal/src/lib/builds/contract.mjs';

/** A virtual clock: waiting advances time instead of sleeping. */
function clock() {
  let now = 0;
  const waits = [];
  return { now: () => now, wait: async ms => { waits.push(ms); now += ms; }, waits, logs: [], log(message) { this.logs.push(message); } };
}

test('a waiting runner claims a step that is queued within the window', async () => {
  const time = clock(), job = { key: 'k'.repeat(64), identity: { org_id: 'org' } };
  let calls = 0;
  const claimed = await claimNextBuild(async () => (++calls < 4 ? { pending: true, retry_after_ms: CLAIM_WAIT_INTERVAL_MS } : job), { now: time.now, wait: time.wait, log: m => time.log(m) });
  assert.equal(claimed, job);
  assert.equal(calls, 4);
  assert.deepEqual(time.waits, [CLAIM_WAIT_INTERVAL_MS, CLAIM_WAIT_INTERVAL_MS, CLAIM_WAIT_INTERVAL_MS]);
  assert.match(time.logs.at(-1), /^TYPEROLL_BUILD_WAIT claimed after 7500 ms$/);
});

test('a waiting runner exits idle once its bounded window has passed', async () => {
  const time = clock();
  let calls = 0;
  const claimed = await claimNextBuild(async () => { calls++; return { pending: true }; }, { now: time.now, wait: time.wait, log: m => time.log(m) });
  assert.equal(claimed, null);
  assert.ok(time.now() <= CLAIM_WAIT_MS, 'never waits beyond the window');
  assert.ok(time.now() > CLAIM_WAIT_MS - CLAIM_WAIT_INTERVAL_MS);
  assert.equal(calls, Math.floor(CLAIM_WAIT_MS / CLAIM_WAIT_INTERVAL_MS) + 1);
  // 24 claims a minute stay under the coordinator's per-organization limit of 30.
  assert.ok(60_000 / CLAIM_WAIT_INTERVAL_MS + 1 <= 30);
  assert.match(time.logs.at(-1), /nothing to claim after \d+ ms \(limit 75000 ms\)/);
});

test('a coordinator that answers null ends the claim at once, as for older runners', async () => {
  const time = clock();
  let calls = 0;
  assert.equal(await claimNextBuild(async () => { calls++; return null; }, { now: time.now, wait: time.wait, log: m => time.log(m) }), null);
  assert.equal(calls, 1); assert.deepEqual(time.waits, []); assert.deepEqual(time.logs, []);
});

test('rate-limited claims back off inside the window; other coordinator failures still fail the runner', async () => {
  const time = clock(), job = { key: 'k'.repeat(64) };
  const answers = [() => { throw Error('coordinator_429'); }, () => ({ pending: true, retry_after_ms: 999_999 }), () => job];
  assert.equal(await claimNextBuild(async () => answers.shift()(), { now: time.now, wait: time.wait, log: () => {} }), job);
  // The 429 doubles the interval; an out-of-range suggestion falls back to the default.
  assert.deepEqual(time.waits, [2 * CLAIM_WAIT_INTERVAL_MS, CLAIM_WAIT_INTERVAL_MS]);
  await assert.rejects(claimNextBuild(async () => { throw Error('coordinator_401'); }, { now: time.now, wait: time.wait, log: () => {} }), /coordinator_401/);
});

test('the executor asks to wait only from the Cloudflare entry point; GitHub and warm claims are unchanged', async () => {
  const source = await fs.readFile(new URL('../packages/portal/src/lib/builds/executor.mjs', import.meta.url), 'utf8');
  assert.match(source, /const job = claimedJob \?\? \(options\.claimWait\s+\? await claimNextBuild\(\(\) => request\('claim', runnerToken, \{ \.\.\.claimBody, claim_wait: true \}\)\)\s+: await request\('claim', runnerToken, claimBody\)\);/);
  assert.match(source, /executeBuild\(JSON\.parse\(await fs\.readFile\(new URL\('\.\/engine\.json', import\.meta\.url\), 'utf8'\)\), process\.env\.TYPEROLL_RUNNER_TOKEN, fetch, undefined, \{ claimWait: true, uploader \}\)/);
  const runner = await fs.readFile(new URL('../packages/portal/src/lib/builds/github-runner.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(runner, /claimWait|uploader/);
  // The warm verification poll renews its 15 s reservation every second.
  assert.match(source, /warm-claim[\s\S]{0,400}setTimeout\(resolve, 1000\)/);
});

async function engineDirectory(t, installed) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'uploader-install-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  if (installed) { await fs.mkdir(path.join(root, path.dirname(UPLOADER_ENTRY)), { recursive: true }); await fs.writeFile(path.join(root, UPLOADER_ENTRY), ''); }
  return root;
}

test('an uploader the trigger already installed is used as is', async t => {
  const root = await engineDirectory(t, true), logs = [];
  const uploader = prepareUploader(root, async () => assert.fail('must not reinstall'), { log: m => logs.push(m) });
  await uploader.ready();
  assert.deepEqual(logs, []);
});

test('a missing uploader is installed from the lockfile without the runner token, once', async t => {
  const root = await engineDirectory(t, false), calls = [], logs = [];
  const uploader = prepareUploader(root, async (binary, args, options) => { calls.push({ binary, args, options }); },
    { env: { PATH: '/usr/bin', HOME: '/home/build', TYPEROLL_RUNNER_TOKEN: 'secret-runner-token' }, log: m => logs.push(m) });
  await Promise.all([uploader.ready(), uploader.ready()]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].binary, process.execPath);
  assert.match(calls[0].args[0], /lib\/node_modules\/npm\/bin\/npm-cli\.js$/);
  assert.deepEqual(calls[0].args.slice(1), ['ci', '--ignore-scripts', '--no-audit', '--no-fund']);
  assert.equal(calls[0].options.cwd, root);
  assert.deepEqual(calls[0].options.env, { PATH: '/usr/bin', HOME: '/home/build' });
  assert.match(logs[0], /^TYPEROLL_UPLOADER installing/); assert.match(logs.at(-1), /^TYPEROLL_UPLOADER ready after \d+ ms$/);
});

test('a failed background install is retried once and then fails with the install output', async t => {
  const root = await engineDirectory(t, false), logs = [];
  let calls = 0;
  const failing = async () => { calls++; const error = Error('build_process_exit_1'); error.output = `npm error network request failed (${calls})`; throw error; };
  const uploader = prepareUploader(root, failing, { log: m => logs.push(m) });
  await assert.rejects(uploader.ready(), error => error.message === 'build_process_exit_1' && error.output === 'npm error network request failed (2)');
  assert.equal(calls, 2);
  assert.ok(logs.includes('TYPEROLL_BUILD_RETRY uploader_install attempt=1 next=2'));
  let retried = 0;
  const recovered = prepareUploader(root, async () => { if (!retried++) throw Error('build_process_exit_1'); }, { log: () => {} });
  await recovered.ready();
  assert.equal(retried, 2);
});

test('an idle runner stops its unfinished install and never retries it', async t => {
  const root = await engineDirectory(t, false);
  let started, calls = 0;
  const running = new Promise(resolve => { started = resolve; });
  const step = (binary, args, { signal }) => { calls++; started(); return new Promise((_, reject) => signal.addEventListener('abort', () => reject(Error('build_process_exit_terminated')), { once: true })); };
  const uploader = prepareUploader(root, step, { log: () => {} });
  await running; uploader.cancel();
  await assert.rejects(uploader.ready(), /build_process_exit_terminated/);
  assert.equal(calls, 1);
  // Cancelled before the step starts: nothing is spawned.
  const early = prepareUploader(root, async () => assert.fail('a cancelled install must not start'), { log: () => {} });
  early.cancel();
  await assert.rejects(early.ready(), /uploader_install_cancelled/);
});
