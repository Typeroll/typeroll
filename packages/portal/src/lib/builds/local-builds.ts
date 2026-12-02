import { paths } from '@typeroll/shared';
import { getStore } from '../datastore';
import { ConnectionError } from '../publishing/connections';

/**
 * Which Sites of an Organization its local build agents build, and how long a
 * queued step waits for one before the Organization's cloud engine builds it.
 * Saved as `local_builds` on the Organization's build selection.
 */
export interface LocalBuildSettings {
  enabled: boolean;
  /** `all` Sites of the Organization, or these Site ids. */
  sites: 'all' | string[];
  /** How long a queued step of an enabled Site waits for a ready agent. */
  fallback_ms: number;
}

export const LOCAL_BUILD_FALLBACK = { min: 15_000, max: 600_000, default: 60_000 } as const;
export const DEFAULT_LOCAL_BUILDS: LocalBuildSettings = { enabled: false, sites: 'all', fallback_ms: LOCAL_BUILD_FALLBACK.default };
const MAX_SITES = 500;
const SITE_ID = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/;

/** The saved settings with defaults; anything malformed reads as disabled. */
export function normalizeLocalBuilds(value: unknown): LocalBuildSettings {
  const saved = value as Partial<LocalBuildSettings> | null | undefined;
  if (!saved || typeof saved !== 'object') return { ...DEFAULT_LOCAL_BUILDS };
  const sites = saved.sites === 'all' ? 'all' : Array.isArray(saved.sites) ? [...new Set(saved.sites.filter(id => typeof id === 'string' && SITE_ID.test(id)))] : 'all';
  const fallback = Number.isSafeInteger(saved.fallback_ms) && saved.fallback_ms! >= LOCAL_BUILD_FALLBACK.min && saved.fallback_ms! <= LOCAL_BUILD_FALLBACK.max
    ? saved.fallback_ms! : LOCAL_BUILD_FALLBACK.default;
  return { enabled: saved.enabled === true, sites, fallback_ms: fallback };
}

/** Whether the Organization builds this Site with local agents. */
export function siteUsesLocalBuilds(settings: LocalBuildSettings, siteId: string): boolean {
  return settings.enabled && (settings.sites === 'all' || settings.sites.includes(siteId));
}

/**
 * Validate a change to the settings. Omitted fields keep their current value.
 * Every listed Site must belong to this Organization.
 */
export async function validateLocalBuildsInput(org: string, input: Record<string, unknown>, current: LocalBuildSettings): Promise<LocalBuildSettings> {
  const next = { ...current, sites: current.sites === 'all' ? 'all' as const : [...current.sites] };
  if (input.enabled !== undefined) {
    if (typeof input.enabled !== 'boolean') throw new ConnectionError('Send enabled: true or false.', 400, 'local_builds_invalid');
    next.enabled = input.enabled;
  }
  if (input.fallback_ms !== undefined) {
    const value = input.fallback_ms;
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < LOCAL_BUILD_FALLBACK.min || value > LOCAL_BUILD_FALLBACK.max)
      throw new ConnectionError(`fallback_ms must be a whole number of milliseconds from ${LOCAL_BUILD_FALLBACK.min} to ${LOCAL_BUILD_FALLBACK.max}.`, 400, 'local_builds_invalid');
    next.fallback_ms = value;
  }
  if (input.sites !== undefined) {
    if (input.sites === 'all') next.sites = 'all';
    else {
      if (!Array.isArray(input.sites) || input.sites.length > MAX_SITES || input.sites.some(id => typeof id !== 'string' || !SITE_ID.test(id)))
        throw new ConnectionError(`sites must be "all" or a list of at most ${MAX_SITES} Site ids.`, 400, 'local_builds_invalid');
      const ids = [...new Set(input.sites as string[])];
      const store = getStore();
      const missing = (await Promise.all(ids.map(async id => await store.getDoc(paths.site(org, id)) ? null : id))).filter((id): id is string => id !== null);
      if (missing.length) throw new ConnectionError(`These Sites do not belong to this Organization: ${missing.slice(0, 10).join(', ')}.`, 400, 'local_builds_unknown_site', { sites: missing });
      next.sites = ids;
    }
  }
  return next;
}
