import { createHash } from 'node:crypto';
const workspacePath = name => typeof name === 'string' && /^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+$/.test(name) &&
  name.split('/').every(part => !['.', '..', 'node_modules', '.git'].includes(part));
/** Workspace links must point to source frozen in this publication, never local disk. */
export function dependencyWorkspaces(files) {
  try {
    if (files['npm-shrinkwrap.json']) return null;
    const lock = JSON.parse(files['package-lock.json']);
    if (!files['package.json'] || !lock.packages || lock.lockfileVersion < 2) return null;
    const workspaces = Object.keys(lock.packages).filter(name => name && !name.startsWith('node_modules/')).sort();
    if (workspaces.some(name => !workspacePath(name) || typeof files[`${name}/package.json`] !== 'string')) return null;
    if (workspaces.some(name => JSON.parse(files[`${name}/package.json`]).bin)) return null;
    for (const [name, pkg] of Object.entries(lock.packages)) {
      if (!name || workspaces.includes(name)) continue;
      if (!name.startsWith('node_modules/')) return null;
      if (pkg.link === true) { if (!workspaces.includes(pkg.resolved)) return null; continue; }
      if (typeof pkg.resolved !== 'string' || !pkg.resolved.startsWith('https://') ||
          !/^sha(256|384|512)-[A-Za-z0-9+/=]+$/.test(pkg.integrity ?? '')) return null;
    }
    return workspaces;
  } catch { return null; }
}
/** Registry integrity and all frozen workspace inputs determine a portable installation. */
export function dependencyCacheKey(files, runtime) {
  const workspaces = dependencyWorkspaces(files);
  if (!workspaces) return null;
  const sources = Object.fromEntries(Object.entries(files).filter(([name]) => workspaces.some(prefix => name.startsWith(prefix + '/'))).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
  return createHash('sha256').update(JSON.stringify({ format: 2, platform: 'linux', arch: 'x64', runtime,
    package: files['package.json'], lock: files['package-lock.json'], npmrc: files['.npmrc'] ?? '', ignore_scripts: true, workspaces: sources })).digest('hex');
}
