import { createHash } from 'node:crypto';
/** Only registry packages locked by integrity are portable across fresh Linux runners. */
export function dependencyCacheKey(files, runtime) {
  try {
    if (files['npm-shrinkwrap.json']) return null;
    const lock = JSON.parse(files['package-lock.json']);
    if (!files['package.json'] || !lock.packages || lock.lockfileVersion < 2) return null;
    for (const [name, pkg] of Object.entries(lock.packages)) {
      if (!name) continue;
      if (!name.startsWith('node_modules/') || pkg.link || typeof pkg.resolved !== 'string' ||
          !pkg.resolved.startsWith('https://') || !/^sha(256|384|512)-[A-Za-z0-9+/=]+$/.test(pkg.integrity ?? '')) return null;
    }
    return createHash('sha256').update(JSON.stringify({ format: 1, platform: 'linux', arch: 'x64', runtime,
      package: files['package.json'], lock: files['package-lock.json'], npmrc: files['.npmrc'] ?? '', ignore_scripts: true })).digest('hex');
  } catch { return null; }
}
