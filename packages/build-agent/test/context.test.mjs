import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { assertReleaseImage, generateContext } from '../scripts/build.mjs';
import { PINNED_NODE_IMAGE_DIGEST } from '../src/core/container.mjs';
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
    // The base image is pinned by default, and the Dockerfile's own default names the same digest.
    assert.equal(image.node_image_digest, PINNED_NODE_IMAGE_DIGEST);
    const dockerfile = await fs.readFile(path.join(dir, 'Dockerfile'), 'utf8');
    assert.match(dockerfile, new RegExp(`^ARG NODE_IMAGE=node:22\\.23\\.5-bookworm-slim@${PINNED_NODE_IMAGE_DIGEST}$`, 'm'));
    assertReleaseImage(image, dockerfile);
    assert.throws(() => assertReleaseImage({ ...image, node_image_digest: '' }, dockerfile), /need the Node base image digest/);
    assert.throws(() => assertReleaseImage(image, dockerfile.replace(/@sha256:[a-f0-9]+/, '')), /NODE_IMAGE default/);
    assert.equal((await generateContext(dir, { release: true })).image.node_image_digest, PINNED_NODE_IMAGE_DIGEST);
    // The image installs nftables and marks itself for the executor.
    assert.match(dockerfile, /bubblewrap ca-certificates nftables/);
    assert.match(dockerfile, /\/opt\/typeroll-runner\/\.agent-image/);
    // The step seccomp profile ships next to the context.
    const seccomp = JSON.parse(await fs.readFile(path.join(dir, 'seccomp-bubblewrap.json'), 'utf8'));
    assert.ok(seccomp.syscalls.some(rule => rule.names.includes('pivot_root')));
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});
