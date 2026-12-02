import { expect, it } from 'vitest';
import { mkdtemp, writeFile, readFile, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { spawn } from 'node:child_process';
import { cloudflareBuildFiles } from '../../lib/builds/setup';
import { githubBuildFiles } from '../../lib/builds/github-source';
import { engineSourceDigest } from '../../lib/builds/engine-source';
const helpers = ['media-prepared', 'media-roles', 'media-recipe', 'media-receipt', 'share-fallback'];
it.each([cloudflareBuildFiles, githubBuildFiles])('vendors the exact pure current cache checks into each independently importable engine', async buildFiles => {
  const files: Record<string, string> = buildFiles('https://portal.test', 'org', 'revision');
  for (const helper of helpers) {
    const source = await readFile(new URL(`../../../../../scripts/fixtures/static-publication/${helper}.mjs`, import.meta.url), 'utf8');
    expect(files[`${helper}.mjs`]).toBe(source);
    expect(source).not.toMatch(/from ['"](?:sharp|@aws-sdk|node:fs|node:path)/);
    expect(engineSourceDigest({ ...files, [`${helper}.mjs`]: source + '\n' })).not.toBe(engineSourceDigest(files));
  }
  expect(files['executor.mjs']).toContain("from './media-prepared.mjs'");
  expect(files['executor.mjs']).not.toContain('scripts/fixtures/static-publication/');
  const sandboxCache = await readFile(new URL('../../lib/builds/sandbox-cache.mjs', import.meta.url), 'utf8');
  expect(files['sandbox-cache.mjs']).toBe(sandboxCache);
  expect(engineSourceDigest({ ...files, 'sandbox-cache.mjs': sandboxCache + '\n' })).not.toBe(engineSourceDigest(files));
  const directory = await mkdtemp(join(tmpdir(), 'media-engine-source-'));
  try {
    for (const [file, value] of Object.entries(files)) { await mkdir(dirname(join(directory, file)), { recursive: true }); await writeFile(join(directory, file), value); }
    const status = await new Promise<number | null>((resolve, reject) => {
      const child = spawn(process.execPath, ['--input-type=module', '-e', "import {cachedMediaWindows} from './executor.mjs'; if(typeof cachedMediaWindows!=='function')process.exit(1);"], { cwd: directory, env: { PATH: process.env.PATH }, stdio: 'pipe' });
      child.once('error', reject); child.once('exit', resolve);
    });
    expect(status).toBe(0);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
