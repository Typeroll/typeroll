// Pages and static media share the website origin and Pages picks a file's
// Content-Type from its extension. Media names are restricted to extensions
// that match their type (portal lib/media/file-types.ts) and SVG is stored
// only sanitized; as defense in depth, an SVG or XHTML document opened
// directly is sandboxed so it can never run script in the website origin.
// Embedding as <img> or a CSS image is unaffected. PDFs are deliberately not
// sandboxed: browsers refuse to show a sandboxed PDF inline. Pages matches
// rules case-sensitively, so both common spellings of .svg are listed.
// `X-Content-Type-Options: nosniff` on /* covers every response.
const SCRIPTABLE_DOCUMENT_PATTERNS = ['/*.svg', '/*.SVG', '/*.svgz', '/*.xhtml', '/*.xht'];
const SCRIPTABLE_DOCUMENT_POLICY = "sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; font-src 'self' data:";

// Mutable URLs must revalidate after publication. Pages appends headers from
// overlapping patterns, so immutable assets must first detach this policy.
const BASE_HEADERS = [
  '/*',
  '  X-Content-Type-Options: nosniff',
  '  Referrer-Policy: strict-origin-when-cross-origin',
  '  Permissions-Policy: camera=(), microphone=(), geolocation=()',
  '  Cache-Control: public, no-cache, max-age=0, must-revalidate, no-transform',
  '',
  '/_astro/*',
  '  ! Cache-Control',
  '  Cache-Control: public, max-age=31536000, immutable, no-transform',
  '',
  '/_assets/*',
  '  ! Cache-Control',
  '  Cache-Control: public, max-age=31536000, immutable, no-transform',
  '',
  '/favicon.ico',
  '  Content-Type: image/x-icon',
  '',
  '/_assets/icons/*.ico',
  '  Content-Type: image/x-icon',
  '',
  '/site.webmanifest',
  '  Content-Type: application/manifest+json',
  '',
  ...SCRIPTABLE_DOCUMENT_PATTERNS.flatMap(pattern => [pattern, `  Content-Security-Policy: ${SCRIPTABLE_DOCUMENT_POLICY}`, '']),
];

/** Pages indexes rules by pattern; repeated patterns discard earlier headers. */
export function withGlobalHeaders(input: string, headers: Record<string, string>): string {
  const rules = new Map<string, string[]>();
  let pattern = '';
  for (const line of input.split('\n')) {
    if (!line.trim() || line.trimStart().startsWith('#')) continue;
    if (!/^\s/.test(line)) { pattern = line.trim(); if (!rules.has(pattern)) rules.set(pattern, []); }
    else if (pattern) rules.get(pattern)!.push(line);
  }
  const names = new Set(Object.keys(headers).map(name => name.toLowerCase()));
  const global = (rules.get('/*') ?? []).filter(line => !names.has(line.trim().split(':', 1)[0]!.toLowerCase()));
  for (const [name, value] of Object.entries(headers)) {
    if (!/^[A-Za-z][A-Za-z0-9-]*$/.test(name) || !value || /[\r\n]/.test(value)) throw new Error('Invalid publication header');
    global.push(`  ${name}: ${value}`);
  }
  rules.set('/*', global);
  return [...rules].map(([path, values]) => [path, ...values, ''].join('\n')).join('\n');
}

function normalizeBaseDomain(value: string): string {
  const hostname = value.trim().toLowerCase().replace(/\.$/, '');
  if (
    !hostname ||
    hostname.length > 253 ||
    hostname.includes('://') ||
    hostname.includes('/') ||
    hostname.includes(':') ||
    !hostname.includes('.') ||
    !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(hostname)
  ) {
    throw new Error(`Invalid SITES_BASE_DOMAIN: ${value}`);
  }
  return hostname;
}

/**
 * Build the Cloudflare Pages `_headers` file for a customer site.
 *
 * Hosted installations add an absolute host pattern for the platform-owned
 * fallback namespace. The same build can therefore stay indexable on its
 * customer domain while every fallback alias receives a response-level
 * noindex directive. Self-hosted installs without SITES_BASE_DOMAIN keep only
 * the portable route-based defaults.
 */
export function buildPagesHeaders(baseDomain?: string): string {
  const lines = [...BASE_HEADERS];
  if (baseDomain?.trim()) {
    const hostname = normalizeBaseDomain(baseDomain);
    lines.push(
      `https://:site.${hostname}/*`,
      '  X-Robots-Tag: noindex, nofollow',
      '',
    );
  }
  return lines.join('\n');
}

/**
 * Binary formats a publication can serve from its website host: media library types (portal lib/media/file-types.ts,
 * except text-based SVG), theme and app fonts, and downloads. Only text gains from transport compression, and these
 * keep `no-transform` so no Cloudflare feature (Polish, Mirage and similar) can change their verified bytes. Pages
 * matches case-sensitively, so the upper-case spelling of each is listed too.
 */
export const NO_TRANSFORM_EXTENSIONS: readonly string[] = Object.freeze([
  'jpg', 'jpeg', 'jpe', 'jfif', 'png', 'apng', 'gif', 'webp', 'avif', 'ico', 'bmp', 'tif', 'tiff', 'heic', 'heif', 'jxl',
  'mp4', 'm4v', 'webm', 'mov', 'mp3', 'm4a', 'wav', 'ogg', 'oga',
  'woff', 'woff2', 'ttf', 'otf', 'eot',
  'pdf', 'docx', 'doc', 'xlsx', 'pptx', 'bin',
]);
/** Cloudflare Pages honors at most this many rules in a `_headers` file. */
export const PAGES_HEADER_RULE_LIMIT = 100;

const PLAIN_HOSTNAME = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const MUTABLE_CACHE = 'public, no-cache, max-age=0, must-revalidate';
const IMMUTABLE_CACHE = 'public, max-age=31536000, immutable';

/**
 * Hosts whose zone has Typeroll's verified Configuration Rule (`response_body_buffering: "none"`), so Cloudflare
 * cannot change their response bodies and `no-transform` may be dropped there to allow gzip/Brotli. Only the
 * publication's own website host qualifies: never a previous website host, and never a pages.dev address, which has
 * no such rule and is decided by `pages_dev_compression`.
 */
export function transportCompressionHeaderHosts(value: unknown, websiteHost: string | undefined, previousHosts: string[] = []): string[] {
  if (value === undefined || value === null) return [];
  const hosts = (value as { hosts?: unknown })?.hosts;
  if (!Array.isArray(hosts) || !hosts.length) throw new Error('Invalid transport compression host');
  for (const host of hosts) {
    if (typeof host !== 'string' || host.length > 253 || !PLAIN_HOSTNAME.test(host) || host === 'pages.dev' || host.endsWith('.pages.dev') ||
      host !== websiteHost || previousHosts.includes(host)) throw new Error('Invalid transport compression host');
  }
  return [...new Set(hosts as string[])].sort();
}

export interface PublicationHeadersInput {
  /** Headers every response carries, merged into the one global rule. */
  global: Record<string, string>;
  website_host?: string;
  previous_website_hosts?: string[];
  transport_compression?: { hosts?: unknown } | null;
  /**
   * Text on the Pages project's own addresses (`<project>.pages.dev` and `<version>.<project>.pages.dev`) may be
   * compressed. Those hosts are in Cloudflare's zone, not in the customer's, so none of the zone features that
   * `no-transform` keeps out apply there. The publication freezes it only when the project has no Web Analytics,
   * the one Pages feature that adds a script to the HTML (lib/publishing/transport-compression.ts).
   */
  pages_dev_compression?: boolean;
}

const COMPRESSED_ASSETS = ['_astro', '_assets'];
/** The policies of a host without no-transform: its pages, then its hashed assets. */
const compressedHostRules = (origin: string, more = '') => `\n${origin}/*\n${more}  ! Cache-Control\n  Cache-Control: ${MUTABLE_CACHE}\n` +
  COMPRESSED_ASSETS.map(assets => `\n${origin}/${assets}/*\n  ! Cache-Control\n  Cache-Control: ${IMMUTABLE_CACHE}\n`).join('');
const binaryRules = (origin: string) => NO_TRANSFORM_EXTENSIONS.flatMap(extension => [extension, extension.toUpperCase()])
  .map(spelling => `\n${origin}/*.${spelling}\n  Cache-Control: no-transform\n`).join('');
/** One label each, so the project's own address and its version addresses need a pattern of their own. */
const PAGES_DEV_ORIGINS = ['https://:project.pages.dev', 'https://:version.:project.pages.dev'];

/**
 * The `_headers` file of a publication. Without `transport_compression` and `pages_dev_compression` the output is
 * byte-identical to earlier Core releases. With them, rules for each host that may be compressed follow the global
 * rules: Pages applies matching rules in file order, and each `! Cache-Control` detaches the policy of earlier rules,
 * so the host `/*` rule replaces the global policy and the host asset rules, after it, replace that again for hashed
 * assets. The binary extension rules come last and only append `no-transform`, which Pages joins to the policy before
 * it, so only text responses lose it. One set of them without a host serves every host once pages.dev is compressed
 * too: a set per host would pass the Pages rule limit.
 *
 * A file that would exceed the limit first keeps `no-transform` on pages.dev, then on every host.
 */
export function publicationPagesHeaders(input: PublicationHeadersInput): string {
  const hosts = transportCompressionHeaderHosts(input.transport_compression, input.website_host, input.previous_website_hosts);
  const build = (compressedHosts: string[], pagesDev: boolean) => {
    let headers = withGlobalHeaders(buildPagesHeaders(), input.global);
    const noindex = '  X-Robots-Tag: noindex, nofollow\n';
    for (const origin of PAGES_DEV_ORIGINS) headers += pagesDev ? compressedHostRules(origin, noindex) : `\n${origin}/*\n${noindex}`;
    for (const host of input.previous_website_hosts ?? []) {
      if (!/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(host) || host === input.website_host) throw new Error('Invalid previous website host');
      headers += `\nhttps://${host}/*\n${noindex}`;
    }
    for (const host of compressedHosts) headers += compressedHostRules(`https://${host}`) + (pagesDev ? '' : binaryRules(`https://${host}`));
    return pagesDev ? headers + binaryRules('') : headers;
  };
  const candidates = [...(input.pages_dev_compression === true ? [build(hosts, true)] : []), ...(hosts.length ? [build(hosts, false)] : [])];
  return candidates.find(headers => pagesHeaderRuleCount(headers) <= PAGES_HEADER_RULE_LIMIT) ?? build([], false);
}

/** The number of rules (path or URL patterns) in a `_headers` file. */
export function pagesHeaderRuleCount(headers: string): number {
  return headers.split('\n').filter(line => line.trim() && !/^\s/.test(line) && !line.startsWith('#')).length;
}
