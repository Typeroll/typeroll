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
export function dependencyCacheKey(files, runtime, { format = 2 } = {}) {
  if (format === 3) {
    const graph = dependencyInstallGraph(files);
    if (!graph) return null;
    return createHash('sha256').update(JSON.stringify({ format: 3, platform: 'linux', arch: 'x64', runtime,
      ignore_scripts: true, inputs: graph.inputs, workspace_links: graph.links })).digest('hex');
  }
  if (format !== 2) return null;
  const workspaces = dependencyWorkspaces(files);
  if (!workspaces) return null;
  const sources = Object.fromEntries(Object.entries(files).filter(([name]) => workspaces.some(prefix => name.startsWith(prefix + '/'))).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
  return createHash('sha256').update(JSON.stringify({ format: 2, platform: 'linux', arch: 'x64', runtime,
    package: files['package.json'], lock: files['package-lock.json'], npmrc: files['.npmrc'] ?? '', ignore_scripts: true, workspaces: sources })).digest('hex');
}

/** Registry installs contain workspace links, never copies of their source.
 * Keep every install/configuration byte, but source-only edits belong to the
 * newly frozen workspace rather than the dependency archive. */
export function dependencyInstallGraph(files) {
  const workspaces = dependencyWorkspaces(files);
  if (!workspaces || Object.hasOwn(files, 'npm-shrinkwrap.json')) return null;
  try {
    // npm releases have run workspace prepare even with --ignore-scripts.
    // Such hooks can derive installed bytes from source; retain the legacy
    // source-bound cache rather than sharing their install graph.
    const hooks = ['preinstall', 'install', 'postinstall', 'prepublish', 'prepublishOnly', 'preprepare', 'prepare', 'postprepare', 'prepack', 'postpack', 'dependencies'];
    if (['', ...workspaces].some(name => {
      const prefix = name ? name + '/' : '', manifest = JSON.parse(files[prefix + 'package.json']);
      return manifest.bin || manifest.directories?.bin || manifest.gypfile || Object.hasOwn(files, prefix + 'binding.gyp') ||
        hooks.some(hook => Object.hasOwn(manifest.scripts ?? {}, hook));
    })) return null;
    const lock = JSON.parse(files['package-lock.json']);
    const links = Object.fromEntries(Object.entries(lock.packages).filter(([, pkg]) => pkg.link === true)
      .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([name, pkg]) => [name, pkg.resolved]));
    if (Object.entries(links).some(([name, target]) => !/^node_modules\/(?:@[A-Za-z0-9_.-]+\/)?[A-Za-z0-9_.-]+$/.test(name) ||
        name.split('/').some(part => part === '.' || part === '..') || !workspaces.includes(target)) ||
        workspaces.some(name => !Object.values(links).includes(name))) return null;
    const manifests = new Set(['package.json', 'package-lock.json', ...workspaces.map(name => `${name}/package.json`)]);
    const inputs = Object.fromEntries(Object.entries(files).filter(([name]) => manifests.has(name) ||
      name === '.npmrc' || name.endsWith('/.npmrc') || workspaces.some(prefix => name === `${prefix}/package-lock.json` || name === `${prefix}/npm-shrinkwrap.json`))
      .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
    return { workspaces, links, inputs };
  } catch { return null; }
}

/** An old runtime cannot opt a new executor into a different cache scope. */
export function dependencyCacheConfiguration(files, runtime, claim) {
  if (claim?.dependency_cache_format === 3) {
    const graph = dependencyInstallGraph(files), scope = dependencyCacheKey(files, runtime, { format: 3 });
    if (!graph || !scope || claim.dependency_cache_scope !== scope) return { format: 3, scope: null, workspaces: [], options: {} };
    return { format: 3, scope, workspaces: graph.workspaces, options: { format: 3, workspaceLinks: graph.links } };
  }
  return { format: 2, scope: dependencyCacheKey(files, runtime), workspaces: dependencyWorkspaces(files) ?? [], options: {} };
}
