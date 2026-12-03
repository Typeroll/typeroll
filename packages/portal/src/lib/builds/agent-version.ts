// Which desktop build agent releases may build. An agent below the minimum is
// told to update and gets no work; the Organization's cloud engine builds
// instead after the fallback. Keep LATEST in lockstep with
// packages/build-agent/package.json (checked by a test).

export const BUILD_AGENT_VERSION_HEADER = 'typeroll-build-agent-version';
export const BUILD_AGENT_MIN_VERSION = '0.1.0';
export const BUILD_AGENT_LATEST_VERSION = '0.1.0';

const SEMVER = /^(\d{1,6})\.(\d{1,6})\.(\d{1,6})(?:-[0-9A-Za-z.-]{1,64})?$/;

/** The agent's version from its request header, or null when absent or malformed. */
export function agentVersion(headers: Headers): string | null {
  const value = headers.get(BUILD_AGENT_VERSION_HEADER)?.trim() ?? '';
  return SEMVER.test(value) ? value : null;
}

/** Numeric comparison of release versions; a pre-release sorts before its release. */
export function compareVersions(a: string, b: string): number {
  const [pa, pb] = [SEMVER.exec(a), SEMVER.exec(b)];
  if (!pa || !pb) throw new Error('Invalid version');
  for (let index = 1; index <= 3; index++) {
    const difference = Number(pa[index]) - Number(pb[index]);
    if (difference) return Math.sign(difference);
  }
  const [preA, preB] = [a.includes('-'), b.includes('-')];
  return preA === preB ? 0 : preA ? -1 : 1;
}

/** Whether this agent must update before it may build. A missing version must update. */
export function agentUpdateRequired(version: string | null): boolean {
  return !version || compareVersions(version, BUILD_AGENT_MIN_VERSION) < 0;
}

export function agentVersionReport(version: string | null) {
  return { min_version: BUILD_AGENT_MIN_VERSION, latest_version: BUILD_AGENT_LATEST_VERSION, update_required: agentUpdateRequired(version) };
}
