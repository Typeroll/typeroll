import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
const run = file => {
  const result = spawnSync('python3', [file], { encoding:'utf8', env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'} });
  assert.equal(result.status, 0, result.stdout + result.stderr);
};
test('starter Python QA preserves binding, integrity and URL semantics', () => run('scripts/starter-qa-fixtures.py'));
test('starter migration steps wait for approval, resume and protect CMS edits', () => run('scripts/starter-migration-fixtures.py'));
test('starter migration scripts report the empty lines of the source', () => run('scripts/starter-migration-spacing-fixtures.py'));
