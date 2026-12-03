import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LogTail, STAGES, overallProgress, parseExecutorLine } from '../src/core/progress.mjs';

test('executor lines become stage, result, failure or log events', () => {
  assert.deepEqual(parseExecutorLine('TYPEROLL_STAGE {"stage":"media","progress":0.25}'), { type: 'stage', stage: 'media', progress: 0.25 });
  assert.deepEqual(parseExecutorLine('TYPEROLL_STAGE {"stage":"rendering"}'), { type: 'stage', stage: 'rendering' });
  assert.deepEqual(parseExecutorLine('TYPEROLL_STAGE {"stage":"<b>"}'), { type: 'log', text: 'TYPEROLL_STAGE {"stage":"<b>"}' });
  assert.deepEqual(parseExecutorLine('TYPEROLL_BUILD_RESULT {"status":"completed"}'), { type: 'result', result: { status: 'completed' } });
  assert.deepEqual(parseExecutorLine('TYPEROLL_BUILD_FAILED media_build_process_exit_1'), { type: 'failed', code: 'media_build_process_exit_1' });
  assert.deepEqual(parseExecutorLine('TYPEROLL_BUILD_FAILED https://leak'), { type: 'failed', code: 'build_failed' });
  assert.deepEqual(parseExecutorLine('added 3 packages'), { type: 'log', text: 'added 3 packages' });
});

test('overall progress grows through the stages and stays within 0..1', () => {
  let last = -1;
  for (const [stage] of STAGES) for (const within of [0, 0.5, 1]) { const value = overallProgress('publication', stage, within); assert.ok(value >= last && value <= 1); last = value; }
  assert.equal(overallProgress('publication', 'artifact', 1), 1);
  assert.equal(overallProgress('static_verification', 'verification', 0.4), 0.4);
  assert.equal(overallProgress('publication', 'unknown', 0.5), 0);
});

test('the log tail is bounded and never shows job credentials', () => {
  const tail = new LogTail(3, ['job-token-secret', 'short']);
  for (const line of ['one', 'two job-token-secret', 'three', 'four short']) tail.push(line);
  assert.deepEqual(tail.tail(), ['two [redacted]', 'three', 'four short']);
});
