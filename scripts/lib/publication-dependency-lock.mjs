import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

/** Prune the reviewed repository lock to the generated workspaces without
 * resolving newer transitive versions from the registry on every Core build. */
export async function freezePublicationDependencyLock(destination, {
  seedLockPath = fileURLToPath(new URL('../../package-lock.json', import.meta.url)),
  environment = process.env,
} = {}) {
  const seed = await fs.readFile(seedLockPath, 'utf8');
  const source = JSON.parse(seed);
  await fs.writeFile(path.join(destination, 'package-lock.json'), seed);
  const result = spawnSync('npm', ['install', '--package-lock-only', '--ignore-scripts', '--offline', '--no-audit', '--no-fund'], {
    cwd: destination, encoding: 'utf8', timeout: 60_000,
    env: { PATH: environment.PATH, HOME: environment.HOME, npm_config_cache: environment.npm_config_cache },
  });
  if (result.error || result.status !== 0) throw new Error(`Could not freeze the publication dependency lock from reviewed versions: ${result.stderr ?? result.error?.message ?? 'npm failed'}`);
  const value = JSON.parse(await fs.readFile(path.join(destination, 'package-lock.json'), 'utf8'));
  // npm retains metadata for removed workspaces as extraneous entries. Those
  // are not part of this install and must not fingerprint unrelated CMS work.
  const workspaces = value.packages[''].workspaces;
  for (const [name, item] of Object.entries(value.packages)) {
    if (item.extraneous || name.startsWith('packages/') && !workspaces.some(workspace => name === workspace || name.startsWith(`${workspace}/`))) delete value.packages[name];
  }
  const identity = item => JSON.stringify([item.version, item.resolved, item.integrity]);
  const reviewed = new Set(Object.values(source.packages).filter(item => item.resolved && !item.link).map(identity));
  for (const item of Object.values(value.packages)) {
    if (item.resolved && !item.link && !reviewed.has(identity(item)))
      throw new Error('Publication dependency is absent from the reviewed repository lock; update and qualify that lock first');
  }
  await fs.writeFile(path.join(destination, 'package-lock.json'), `${JSON.stringify(value, null, 2)}\n`);
  return value;
}
