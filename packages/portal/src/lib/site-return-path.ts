import { safeReturnPath } from './return-path';

/**
 * Where a form page of a site returns to: the page of the same site that
 * opened it (`?return=…`), else `fallback`. A path of another site, another
 * part of the portal or another origin is ignored.
 */
export function siteReturnPath(siteId: string, value: unknown, fallback: string): string {
  const path = safeReturnPath(value);
  if (!path) return fallback;
  const root = `/app/sites/${encodeURIComponent(siteId)}`;
  const pathname = path.split(/[?#]/, 1)[0]!;
  return pathname === root || pathname.startsWith(`${root}/`) ? path : fallback;
}

/** A form page's address with the page to return to. */
export const withReturn = (href: string, returnTo: string): string => `${href}${href.includes('?') ? '&' : '?'}return=${encodeURIComponent(returnTo)}`;
