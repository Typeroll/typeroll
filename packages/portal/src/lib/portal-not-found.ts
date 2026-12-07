/** Where the portal's "page not found" page offers to go instead. */
export interface NotFoundWayBack {
  /** Plain text for API clients and isolated preview hosts, not the branded page. */
  plain: boolean;
  /** The site whose address was mistyped, so its Overview can be offered. */
  siteId?: string;
  /** For a mistyped settings address: that site's Site settings. */
  settings?: boolean;
}

const SITE_PATH = /^\/app\/sites\/([^/]+)(?:\/(.*))?$/;

export function notFoundWayBack(pathname: string, previewHost = false): NotFoundWayBack {
  if (previewHost || pathname === '/api' || pathname.startsWith('/api/')) return { plain: true };
  const match = SITE_PATH.exec(pathname);
  if (!match || match[1] === 'new') return { plain: false };
  let siteId: string;
  try { siteId = decodeURIComponent(match[1]!); } catch { return { plain: false }; }
  if (!siteId || /[\s<>"']/.test(siteId)) return { plain: false };
  return { plain: false, siteId, settings: (match[2] ?? '').startsWith('settings') };
}
