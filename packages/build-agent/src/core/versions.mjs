/** Release versions are plain semver: MAJOR.MINOR.PATCH with an optional prerelease. */
const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;

export const validVersion = value => typeof value === 'string' && SEMVER.test(value);

/** -1, 0 or 1; a prerelease sorts before its release. Throws on anything that is not semver. */
export function compareVersions(a, b) {
  const [x, y] = [SEMVER.exec(a), SEMVER.exec(b)];
  if (!x || !y) throw new TypeError(`Not a version: ${!x ? a : b}`);
  for (let i = 1; i <= 3; i++) if (Number(x[i]) !== Number(y[i])) return Number(x[i]) < Number(y[i]) ? -1 : 1;
  if (x[4] === y[4]) return 0;
  if (!x[4]) return 1;
  if (!y[4]) return -1;
  return x[4] < y[4] ? -1 : 1;
}

export const isNewer = (candidate, current) => validVersion(candidate) && validVersion(current) && compareVersions(candidate, current) > 0;

/** A release the app may move to: MAJOR.MINOR.PATCH only, never a prerelease. */
export const stableVersion = value => typeof value === 'string' && /^\d+\.\d+\.\d+$/.test(value);
