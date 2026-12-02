import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { generateContext } from '../scripts/build.mjs';
import { loadImageContext } from '../src/core/service.mjs';
import { CLAIM_CAPABILITIES } from '../../portal/src/lib/builds/executor.mjs';

test('the image context is the cloud engine file set from setup.ts, without its per-Organization config', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'typeroll-agent-context-'));
  try {
    const { image, files } = await generateContext(dir);
    for (const required of ['executor.mjs', 'contract.mjs', 'diagnostics.mjs', 'direct-upload.mjs', 'uploader-install.mjs', 'package.json', 'package-lock.json', 'media-prepared.mjs', 'static-verifier.mjs'])
      assert.ok(files.includes(required), required);
    assert.ok(!files.includes('engine.json'), 'origin, Organization and revision come from the agent per step');
    const executor = await fs.readFile(path.join(dir, 'runner/executor.mjs'), 'utf8');
    const source = await fs.readFile(new URL('../../portal/src/lib/builds/executor.mjs', import.meta.url), 'utf8');
    assert.equal(executor, source.replaceAll('../../../../../scripts/fixtures/static-publication/', './'));
    assert.deepEqual(image.capabilities, { ...CLAIM_CAPABILITIES });
    assert.match(await fs.readFile(path.join(dir, 'Dockerfile'), 'utf8'), /ENTRYPOINT \["node", "\/opt\/typeroll-runner\/executor.mjs", "--claimed-job-stdin"\]/);
    const loaded = await loadImageContext(dir);
    assert.equal(loaded.context_dir, dir);
    assert.match(loaded.context_sha256, /^[a-f0-9]{64}$/);
    // Same sources, same digest: an unchanged image is reused.
    assert.equal((await generateContext(dir)).image.context_sha256, image.context_sha256);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});
