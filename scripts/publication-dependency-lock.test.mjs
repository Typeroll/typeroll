import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createStaticPublicationProject } from './lib/static-publication.mjs';
import { freezePublicationDependencyLock } from './lib/publication-dependency-lock.mjs';

test('freezes generated dependencies offline from the reviewed lock, independently of Core version metadata', async t => {
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'typeroll-dependency-lock-'));
  t.after(() => fs.rm(temporary, { recursive: true, force: true }));
  const destination = path.join(temporary, 'site');
  await createStaticPublicationProject({ format: 'typeroll-static-publication', format_version: 2, pages: [], partials: [], media: [] }, destination);
  // An empty cache proves this does not resolve anything through the network
  // or silently depend on an old local npm metadata cache.
  const environment = { PATH: process.env.PATH, HOME: temporary, npm_config_cache: path.join(temporary, 'empty-cache') };
  const first = await freezePublicationDependencyLock(destination, { environment });
  const bytes = await fs.readFile(path.join(destination, 'package-lock.json'), 'utf8');
  assert.ok(Object.keys(first.packages).length > 100);
  assert.deepEqual(first.packages[''].workspaces, ['packages/shared', 'packages/site-template']);
  assert.equal(first.packages['packages/portal'], undefined);
  assert.deepEqual(Object.values(first.packages).filter(item => item.link).map(item => item.resolved).sort(), ['packages/shared', 'packages/site-template']);
  const seed = JSON.parse(await fs.readFile(new URL('../package-lock.json', import.meta.url), 'utf8'));
  seed.version = '999.0.0'; seed.packages[''].version = '999.0.0';
  const seedLockPath = path.join(temporary, 'metadata-only-lock.json');
  await fs.writeFile(seedLockPath, JSON.stringify(seed));
  await freezePublicationDependencyLock(destination, { seedLockPath, environment });
  assert.equal(await fs.readFile(path.join(destination, 'package-lock.json'), 'utf8'), bytes);
  const check = spawnSync('npm', ['ci', '--dry-run', '--ignore-scripts', '--offline', '--no-audit', '--no-fund'], {
    cwd: destination, env: { ...environment, npm_config_cache: path.join(temporary, 'another-empty-cache') }, encoding: 'utf8', timeout: 30_000,
  });
  assert.equal(check.status, 0, check.stderr);
});
