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
 * publication's own website host qualifies: never a pages.dev address or a previous website host.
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
}

/**
 * The `_headers` file of a publication. Without `transport_compression` the output is byte-identical to earlier
 * Core releases. With it, rules for each listed host follow every other rule: Pages applies matching rules in file
 * order, and each `! Cache-Control` detaches the policy of earlier rules, so the host `/*` rule replaces the
 * global policy and the host asset rules, after it, replace that again for hashed assets. The host's binary
 * extension rules come last and only append `no-transform`, which Pages joins to the policy before it, so only text
 * responses lose it. A file that would exceed the Pages rule limit keeps `no-transform` on every host instead.
 */
export function publicationPagesHeaders(input: PublicationHeadersInput): string {
  let headers = withGlobalHeaders(buildPagesHeaders(), input.global);
  headers += '\nhttps://:project.pages.dev/*\n  X-Robots-Tag: noindex, nofollow\n';
  headers += '\nhttps://:version.:project.pages.dev/*\n  X-Robots-Tag: noindex, nofollow\n';
  for (const host of input.previous_website_hosts ?? []) {
    if (!/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(host) || host === input.website_host) throw new Error('Invalid previous website host');
    headers += `\nhttps://${host}/*\n  X-Robots-Tag: noindex, nofollow\n`;
  }
  let compression = '';
  for (const host of transportCompressionHeaderHosts(input.transport_compression, input.website_host, input.previous_website_hosts)) {
    compression += `\nhttps://${host}/*\n  ! Cache-Control\n  Cache-Control: ${MUTABLE_CACHE}\n`;
    for (const assets of ['_astro', '_assets']) compression += `\nhttps://${host}/${assets}/*\n  ! Cache-Control\n  Cache-Control: ${IMMUTABLE_CACHE}\n`;
    for (const extension of NO_TRANSFORM_EXTENSIONS) {
      for (const spelling of [extension, extension.toUpperCase()]) compression += `\nhttps://${host}/*.${spelling}\n  Cache-Control: no-transform\n`;
    }
  }
  return pagesHeaderRuleCount(headers + compression) <= PAGES_HEADER_RULE_LIMIT ? headers + compression : headers;
}

/** The number of rules (path or URL patterns) in a `_headers` file. */
export function pagesHeaderRuleCount(headers: string): number {
  return headers.split('\n').filter(line => line.trim() && !/^\s/.test(line) && !line.startsWith('#')).length;
}
