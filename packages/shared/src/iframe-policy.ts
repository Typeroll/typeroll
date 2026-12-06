export const DEFAULT_IFRAME_ALLOWED_HOSTS = [
  'www.youtube.com', 'youtube.com', 'www.youtube-nocookie.com',
  'player.vimeo.com', 'vimeo.com', 'www.google.com', 'maps.google.com', 'calendly.com',
] as const;

const DOMAIN_RE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/** Normalize exact domain hostnames. Wildcards, IPs, ports, paths and credentials fail closed. */
export function normalizeIframeAllowedHosts(value: unknown): { hosts: string[]; invalid: string[] } {
  if (value === undefined || value === null) return { hosts: [], invalid: [] };
  if (!Array.isArray(value)) return { hosts: [], invalid: [String(value)] };
  const hosts = new Set<string>();
  const invalid: string[] = [];
  for (const entry of value) {
    const raw = typeof entry === 'string' ? entry.trim().toLowerCase().replace(/\.$/, '') : '';
    if (!DOMAIN_RE.test(raw)) {
      invalid.push(String(entry));
      continue;
    }
    try {
      const parsed = new URL(`https://${raw}`);
      if (parsed.hostname !== raw) throw new Error('invalid hostname');
      hosts.add(parsed.hostname);
    } catch {
      invalid.push(String(entry));
    }
  }
  return { hosts: [...hosts], invalid };
}

/** An iframe whose address the sanitizer removes, so it loads nothing on the published site. */
export interface BlockedIframe {
  /** The iframe's src as written. */
  src: string;
  /** Its hostname, or null for a relative or unreadable address. */
  host: string | null;
}

const IFRAME_SRC_RE = /<iframe\b[^>]*?\ssrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi;
const decodeAttribute = (value: string) => value
  .replace(/&#x([0-9a-f]+);/gi, (_m, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
  .replace(/&#([0-9]+);/g, (_m, dec: string) => String.fromCodePoint(Number(dec)))
  .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

/**
 * Iframes in authored HTML whose src the published page drops: the
 * sanitizer keeps an iframe's src only for an absolute address on one of the
 * default hosts or the site's `iframe_allowed_hosts` (exact hostnames), and
 * removes it otherwise, relative addresses included. Mirrors sanitize-html's
 * check as configured in the portal and site-template sanitizers.
 */
export function blockedIframeSources(html: unknown, allowedHosts: unknown = []): BlockedIframe[] {
  if (typeof html !== 'string' || !/<iframe\b/i.test(html)) return [];
  const allowed = new Set<string>([...DEFAULT_IFRAME_ALLOWED_HOSTS, ...normalizeIframeAllowedHosts(allowedHosts).hosts]);
  const blocked: BlockedIframe[] = [];
  IFRAME_SRC_RE.lastIndex = 0;
  for (let match = IFRAME_SRC_RE.exec(html); match; match = IFRAME_SRC_RE.exec(html)) {
    const src = decodeAttribute(match[1] ?? match[2] ?? match[3] ?? '');
    if (!src.trim()) continue;
    let host: string | null = null;
    try {
      const url = new URL(src.replace(/^(\w+:)?\s*[\\/]\s*[\\/]/, '$1//'), 'relative://relative-site/');
      host = url.protocol === 'relative:' && url.hostname === 'relative-site' ? null : url.hostname;
    } catch { host = null; }
    if (!host || !allowed.has(host)) blocked.push({ src, host });
  }
  return blocked;
}
