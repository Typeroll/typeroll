import type { Site } from './types.js';

/**
 * The kind of a site as the API and the portal report it. Stored on the Site
 * as `kind: "demo"` only; an ordinary site has no stored kind (see
 * `Site.kind`), so every existing site reads as `site`.
 */
export type SiteKind = 'site' | 'demo';

/** Every kind, in the order the API documents them. */
export const SITE_KINDS: readonly SiteKind[] = Object.freeze(['site', 'demo'] as const);

/** The kind of `site`: `demo` when it is marked as one, otherwise `site`. */
export function siteKind(site: Pick<Site, 'kind'> | null | undefined): SiteKind {
  return site?.kind === 'demo' ? 'demo' : 'site';
}

/** True for a demo site, one that has not been promoted to an ordinary site yet. */
export function isDemoSite(site: Pick<Site, 'kind'> | null | undefined): boolean {
  return siteKind(site) === 'demo';
}

/** A kind given by a caller (`"site"` or `"demo"`), or null when it is not one. */
export function parseSiteKind(value: unknown): SiteKind | null {
  return typeof value === 'string' && (SITE_KINDS as readonly string[]).includes(value) ? value as SiteKind : null;
}
