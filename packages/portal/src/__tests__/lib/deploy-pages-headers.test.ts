import { describe, expect, it } from 'vitest';
import { NO_TRANSFORM_EXTENSIONS, PAGES_HEADER_RULE_LIMIT, buildPagesHeaders, pagesHeaderRuleCount, publicationPagesHeaders, withGlobalHeaders } from '../../lib/deploy/pages-headers';
import { MEDIA_EXTENSIONS, SVG_MEDIA_TYPE } from '../../lib/media/file-types';

/**
 * The headers Cloudflare Pages sends for `url`, modeled on its documented `_headers` behavior: every matching rule
 * applies in file order, a `*` splat matches any characters and a `:name` placeholder one host label or path segment,
 * a repeated header is joined with ", ", and `! Name` detaches what earlier matching rules set.
 */
function effectiveHeaders(file: string, url: string): Record<string, string> {
  const target = new URL(url);
  const headers: Record<string, string> = {};
  let matching = false;
  for (const line of file.split('\n')) {
    if (!line.trim()) continue;
    if (!/^\s/.test(line)) {
      const absolute = line.startsWith('https://');
      const pattern = absolute ? line.slice('https://'.length) : line;
      const subject = absolute ? `${target.host}${target.pathname}` : target.pathname;
      const source = pattern.split(/(\*|:[a-z]+)/).map(part => part === '*' ? '.*' : part.startsWith(':') ? '[^./]+' : part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('');
      matching = new RegExp(`^${source}$`).test(subject);
      continue;
    }
    if (!matching) continue;
    const value = line.trim();
    if (value.startsWith('! ')) { delete headers[value.slice(2).toLowerCase()]; continue; }
    const at = value.indexOf(':');
    const name = value.slice(0, at).toLowerCase(), text = value.slice(at + 1).trim();
    headers[name] = headers[name] ? `${headers[name]}, ${text}` : text;
  }
  return headers;
}

describe('buildPagesHeaders', () => {
  it('serves fixed icons as images with revalidation and immutable hashed copies', () => {
    const headers = buildPagesHeaders();
    expect(headers).toContain('/favicon.ico\n  Content-Type: image/x-icon');
    expect(headers).toContain('/site.webmanifest\n  Content-Type: application/manifest+json');
    expect(headers).toContain('/_assets/icons/*.ico\n  Content-Type: image/x-icon');
    expect(headers.split('\n\n').find(rule => rule.startsWith('/*\n'))).toContain('max-age=0, must-revalidate');
    expect(headers.split('\n\n').find(rule => rule.startsWith('/_assets/*\n'))).toContain('max-age=31536000, immutable');
  });
  it('keeps cache, security and marker headers together when updating global rules', () => {
    const stamped = withGlobalHeaders(buildPagesHeaders() + '\n/*\n  X-Robots-Tag: noindex\n', { 'X-Typeroll-Publication': 'first' });
    const updated = withGlobalHeaders(stamped, { 'X-Typeroll-Publication': 'second' });
    expect(updated.split('\n').filter(line => line === '/*')).toHaveLength(1);
    expect(updated).toContain('Cache-Control: public, no-cache, max-age=0, must-revalidate, no-transform');
    expect(updated).toContain('X-Robots-Tag: noindex');
    expect(updated).toContain('X-Typeroll-Publication: second');
    expect(updated).not.toContain('X-Typeroll-Publication: first');
    expect(updated).toContain('X-Content-Type-Options: nosniff');
  });
  it('preserves the portable cache and security defaults', () => {
    const headers = buildPagesHeaders();

    expect(headers).toContain('/*\n  X-Content-Type-Options: nosniff');
    expect(headers).toContain('/_astro/*\n  ! Cache-Control\n  Cache-Control: public, max-age=31536000, immutable');
    expect(headers).toContain('/_assets/*\n  ! Cache-Control\n  Cache-Control: public, max-age=31536000, immutable');
    // Mutable routes share revalidation; more-specific rules would append
    // conflicting max-age directives instead of overriding the global rule.
    expect(headers).not.toContain('/robots.txt\n');
    expect(headers).not.toContain('/sitemap.xml\n');
    expect(headers).not.toContain('/sitemap-images.xml\n');
    expect(headers.split('\n').filter(line => line.includes('Cache-Control:')).every(line => line.includes('no-transform'))).toBe(true);
  });

  it('sandboxes SVG and XHTML documents opened directly, but not PDFs or pages', () => {
    const headers = buildPagesHeaders();
    const policy = "Content-Security-Policy: sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; font-src 'self' data:";
    for (const pattern of ['/*.svg', '/*.SVG', '/*.svgz', '/*.xhtml', '/*.xht']) expect(headers).toContain(`${pattern}\n  ${policy}\n`);
    expect(headers).not.toMatch(/\/\*\.pdf|\/\*\.html/);
    // Exactly one global rule, and no rule has more than one wildcard (Pages rejects those).
    const patterns = headers.split('\n').filter(line => line && !/^\s/.test(line));
    expect(patterns.filter(line => line === '/*')).toHaveLength(1);
    expect(patterns.every(line => (line.match(/\*/g) ?? []).length <= 1)).toBe(true);
    expect(headers.match(/Content-Security-Policy/g)).toHaveLength(5);
    // The global stamp keeps the sandbox rules.
    expect(withGlobalHeaders(headers, { 'X-Typeroll-Publication': 'x' })).toContain(`/*.svg\n  ${policy}`);
  });

  it('adds noindex only for the hosted fallback namespace', () => {
    const headers = buildPagesHeaders('SITES.TYPEROLL.COM.');

    expect(headers).toContain(
      'https://:site.sites.typeroll.com/*\n  X-Robots-Tag: noindex, nofollow',
    );
    expect(headers).not.toContain('www.example.com');
  });

  it('does not add a hosted fallback policy for self-hosted builds', () => {
    expect(buildPagesHeaders()).not.toContain('X-Robots-Tag');
    expect(buildPagesHeaders('   ')).not.toContain('X-Robots-Tag');
  });

  it.each([
    'https://sites.typeroll.com',
    'sites.typeroll.com/path',
    'sites.typeroll.com:443',
    '*.sites.typeroll.com',
    'localhost',
  ])('rejects an invalid base domain: %s', (value) => {
    expect(() => buildPagesHeaders(value)).toThrow(`Invalid SITES_BASE_DOMAIN: ${value}`);
  });
});

// Generated by the Core 0.3.76 postprocess for the same input. A publication frozen without
// transport_compression must keep producing exactly these bytes.
const GOLDEN = "/*\n  X-Content-Type-Options: nosniff\n  Referrer-Policy: strict-origin-when-cross-origin\n  Permissions-Policy: camera=(), microphone=(), geolocation=()\n  Cache-Control: public, no-cache, max-age=0, must-revalidate, no-transform\n  X-Typeroll-Publication: aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\n  X-Robots-Tag: noindex, nofollow\n  Content-Signal: search=yes, ai-input=no, ai-train=no\n\n/_astro/*\n  ! Cache-Control\n  Cache-Control: public, max-age=31536000, immutable, no-transform\n\n/_assets/*\n  ! Cache-Control\n  Cache-Control: public, max-age=31536000, immutable, no-transform\n\n/favicon.ico\n  Content-Type: image/x-icon\n\n/_assets/icons/*.ico\n  Content-Type: image/x-icon\n\n/site.webmanifest\n  Content-Type: application/manifest+json\n\n/*.svg\n  Content-Security-Policy: sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; font-src 'self' data:\n\n/*.SVG\n  Content-Security-Policy: sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; font-src 'self' data:\n\n/*.svgz\n  Content-Security-Policy: sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; font-src 'self' data:\n\n/*.xhtml\n  Content-Security-Policy: sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; font-src 'self' data:\n\n/*.xht\n  Content-Security-Policy: sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; font-src 'self' data:\n\nhttps://:project.pages.dev/*\n  X-Robots-Tag: noindex, nofollow\n\nhttps://:version.:project.pages.dev/*\n  X-Robots-Tag: noindex, nofollow\n\nhttps://old.example.com/*\n  X-Robots-Tag: noindex, nofollow\n\nhttps://site.sites.example.net/*\n  X-Robots-Tag: noindex, nofollow\n";

describe('publicationPagesHeaders', () => {
  const global = { 'X-Typeroll-Publication': 'a'.repeat(64), 'X-Robots-Tag': 'noindex, nofollow', 'Content-Signal': 'search=yes, ai-input=no, ai-train=no' };
  const base = { global, website_host: 'www.example.com', previous_website_hosts: ['old.example.com', 'site.sites.example.net'] };
  const rules = (headers: string) => headers.split('\n\n').map(rule => rule.trim()).filter(Boolean);

  it('is byte-identical to earlier releases for a publication frozen without transport_compression', () => {
    expect(publicationPagesHeaders(base)).toBe(GOLDEN);
    expect(publicationPagesHeaders({ ...base, transport_compression: null })).toBe(GOLDEN);
  });

  it('adds host rules after every other rule and keeps no-transform everywhere else', () => {
    const headers = publicationPagesHeaders({ ...base, transport_compression: { hosts: ['www.example.com'] } });
    expect(headers.startsWith(GOLDEN)).toBe(true);
    expect(headers.slice(GOLDEN.length)).toBe(
      '\nhttps://www.example.com/*\n  ! Cache-Control\n  Cache-Control: public, no-cache, max-age=0, must-revalidate\n' +
      '\nhttps://www.example.com/_astro/*\n  ! Cache-Control\n  Cache-Control: public, max-age=31536000, immutable\n' +
      '\nhttps://www.example.com/_assets/*\n  ! Cache-Control\n  Cache-Control: public, max-age=31536000, immutable\n' +
      NO_TRANSFORM_EXTENSIONS.flatMap(extension => [extension, extension.toUpperCase()]).map(spelling => `\nhttps://www.example.com/*.${spelling}\n  Cache-Control: no-transform\n`).join(''));
    const patterns = rules(headers).map(rule => rule.split('\n')[0]);
    // Pages applies matching rules in file order: the host page rule must come after the global
    // rules and before the host asset rules, or assets would end up with the mutable policy.
    const at = (pattern: string) => patterns.indexOf(pattern);
    expect(at('/*')).toBeLessThan(at('https://www.example.com/*'));
    expect(at('/_astro/*')).toBeLessThan(at('https://www.example.com/*'));
    expect(at('/_assets/*')).toBeLessThan(at('https://www.example.com/*'));
    expect(at('https://www.example.com/*')).toBeLessThan(at('https://www.example.com/_astro/*'));
    expect(at('https://www.example.com/*')).toBeLessThan(at('https://www.example.com/_assets/*'));
    expect(patterns.filter(pattern => pattern === '/*')).toHaveLength(1);
    expect(new Set(patterns).size).toBe(patterns.length);
    expect(patterns.every(pattern => (pattern.match(/\*/g) ?? []).length <= 1)).toBe(true);
    // Every rule without a host keeps no-transform, so pages.dev and other hosts stay byte-exact.
    for (const rule of rules(headers).filter(rule => !rule.startsWith('https://www.example.com/'))) {
      for (const line of rule.split('\n').filter(line => line.includes('Cache-Control:'))) expect(line).toContain('no-transform');
    }
  });

  it('drops no-transform only for text responses on the website host', () => {
    const headers = publicationPagesHeaders({ ...base, transport_compression: { hosts: ['www.example.com'] } });
    const cache = (url: string) => effectiveHeaders(headers, url)['cache-control'];
    const MUTABLE = 'public, no-cache, max-age=0, must-revalidate', IMMUTABLE = 'public, max-age=31536000, immutable';
    // Text: pages, stylesheets, scripts, feeds and SVG are sent compressed.
    for (const path of ['/', '/about/', '/blog/post/', '/sitemap.xml', '/robots.txt', '/index.md', '/media/logo.svg']) expect(cache(`https://www.example.com${path}`)).toBe(MUTABLE);
    for (const path of ['/_astro/site.Ab12.css', '/_astro/page.Cd34.js', '/_assets/apps/x/0123456789abcdef/events.css']) expect(cache(`https://www.example.com${path}`)).toBe(IMMUTABLE);
    // Binary media keep exactly the policy they had before compression: no Cloudflare feature may change their bytes.
    for (const path of ['/media/photo.jpg', '/media/IMG_0001.JPG', '/media/2024/01/clip.mp4', '/files/terms.pdf', '/favicon.ico', '/media/song.mp3', '/media/a.webp'])
      expect(cache(`https://www.example.com${path}`)).toBe(`${MUTABLE}, no-transform`);
    for (const path of ['/_astro/hero.Ef56.avif', '/_astro/photo.Gh78.webp', '/_assets/fonts/inter-latin.woff2', '/_assets/fonts/serif.ttf', '/_assets/icons/icon-192.png'])
      expect(cache(`https://www.example.com${path}`)).toBe(`${IMMUTABLE}, no-transform`);
    // Every other host keeps no-transform on everything, byte-identical to a publication without compression.
    for (const url of ['https://abc.typeroll-x.pages.dev/', 'https://old.example.com/about/', 'https://site.sites.example.net/_astro/site.css', 'https://abc.typeroll-x.pages.dev/media/photo.jpg']) {
      expect(cache(url)).toBe(effectiveHeaders(GOLDEN, url)['cache-control']);
      expect(cache(url)).toMatch(/no-transform$/);
    }
    // The other headers of the website host are unchanged.
    const page = effectiveHeaders(headers, 'https://www.example.com/'), golden = effectiveHeaders(GOLDEN, 'https://www.example.com/');
    expect({ ...page, 'cache-control': undefined }).toEqual({ ...golden, 'cache-control': undefined });
    expect(effectiveHeaders(headers, 'https://www.example.com/media/logo.svg')['content-security-policy']).toContain('sandbox');
  });

  it('keeps every binary media type of the library and stays within the Pages rule limit', () => {
    const library = new Set(Object.entries(MEDIA_EXTENSIONS).filter(([type]) => type !== SVG_MEDIA_TYPE).flatMap(([, extensions]) => extensions));
    for (const extension of library) expect(NO_TRANSFORM_EXTENSIONS).toContain(extension);
    expect(NO_TRANSFORM_EXTENSIONS).not.toContain('svg');
    const headers = publicationPagesHeaders({ ...base, transport_compression: { hosts: ['www.example.com'] } });
    expect(pagesHeaderRuleCount(headers)).toBeLessThanOrEqual(PAGES_HEADER_RULE_LIMIT);
    expect(headers.split('\n').every(line => line.length <= 2000)).toBe(true);
    const patterns = headers.split('\n').filter(line => line && !/^\s/.test(line));
    expect(patterns.every(pattern => (pattern.match(/\*/g) ?? []).length <= 1)).toBe(true);
    // A file that would pass the limit keeps no-transform on the website host instead of losing rules.
    const many = Array.from({ length: 40 }, (_, index) => `old${index}.example.com`);
    const crowded = publicationPagesHeaders({ ...base, previous_website_hosts: many, transport_compression: { hosts: ['www.example.com'] } });
    expect(crowded).toBe(publicationPagesHeaders({ ...base, previous_website_hosts: many }));
    expect(effectiveHeaders(crowded, 'https://www.example.com/')['cache-control']).toMatch(/no-transform$/);
  });

  describe('on the Pages project\'s own addresses', () => {
    const MUTABLE = 'public, no-cache, max-age=0, must-revalidate', IMMUTABLE = 'public, max-age=31536000, immutable';
    const PAGES_DEV = ['https://typeroll-x.pages.dev', 'https://abc123.typeroll-x.pages.dev', 'https://version-spring.typeroll-x.pages.dev'];
    const cacheOf = (headers: string) => (url: string) => effectiveHeaders(headers, url)['cache-control'];

    it.each([['no other host', undefined], ['the website host too', { hosts: ['www.example.com'] }]])('drops no-transform for text and keeps it for binaries, with %s', (_name, transport_compression) => {
      const headers = publicationPagesHeaders({ ...base, transport_compression, pages_dev_compression: true });
      const cache = cacheOf(headers);
      const hosts = [...PAGES_DEV, ...(transport_compression ? ['https://www.example.com'] : [])];
      for (const host of hosts) {
        for (const path of ['/', '/about/', '/sitemap.xml', '/media/logo.svg', '/pagefind/pagefind-ui.js']) expect(cache(`${host}${path}`), `${host}${path}`).toBe(MUTABLE);
        for (const path of ['/_astro/site.Ab12.css', '/_assets/apps/x/0123456789abcdef/events.css']) expect(cache(`${host}${path}`)).toBe(IMMUTABLE);
        for (const path of ['/media/photo.jpg', '/media/IMG_0001.JPG', '/files/terms.pdf']) expect(cache(`${host}${path}`)).toBe(`${MUTABLE}, no-transform`);
        for (const path of ['/_astro/hero.Ef56.avif', '/_assets/fonts/inter-latin.woff2']) expect(cache(`${host}${path}`)).toBe(`${IMMUTABLE}, no-transform`);
      }
      // pages.dev stays out of search, and SVG opened directly stays sandboxed.
      for (const host of PAGES_DEV) expect(effectiveHeaders(headers, `${host}/`)['x-robots-tag']).toContain('noindex');
      expect(effectiveHeaders(headers, `${PAGES_DEV[0]}/media/logo.svg`)['content-security-policy']).toContain('sandbox');
      // Every host without proof keeps no-transform on everything.
      for (const url of ['https://old.example.com/about/', 'https://site.sites.example.net/_astro/site.css', ...(transport_compression ? [] : ['https://www.example.com/']), 'https://pages.dev.example.com/', 'https://a.b.typeroll-x.pages.dev/'])
        expect(cache(url), url).toMatch(/no-transform/);
      const patterns = rules(headers).map(rule => rule.split('\n')[0]);
      expect(new Set(patterns).size).toBe(patterns.length);
      expect(pagesHeaderRuleCount(headers)).toBeLessThanOrEqual(PAGES_HEADER_RULE_LIMIT);
    });

    it('gives up pages.dev before the website host, and both before losing a rule', () => {
      const old = (count: number) => Array.from({ length: count }, (_, index) => `old${index}.example.com`);
      const build = (count: number) => publicationPagesHeaders({ ...base, previous_website_hosts: old(count), transport_compression: { hosts: ['www.example.com'] }, pages_dev_compression: true });
      const compressed = (count: number) => { const cache = cacheOf(build(count)); return [cache('https://www.example.com/') === MUTABLE, cache(`${PAGES_DEV[0]}/`) === MUTABLE]; };
      expect(compressed(8)).toEqual([true, true]);
      expect(compressed(12)).toEqual([true, false]);
      expect(compressed(13)).toEqual([false, false]);
      for (const count of [0, 8, 9, 12, 13, 40]) expect(count > 80 || pagesHeaderRuleCount(build(count)) <= PAGES_HEADER_RULE_LIMIT).toBe(true);
    });

    it('changes nothing without the frozen decision', () => {
      expect(publicationPagesHeaders({ ...base, pages_dev_compression: false })).toBe(GOLDEN);
    });
  });

  it.each([
    [{ hosts: [] }],
    [{ hosts: ['WWW.example.com'] }],
    [{ hosts: ['https://www.example.com'] }],
    [{ hosts: ['www.example.com/*'] }],
    [{ hosts: ['www.example.com:443'] }],
    [{ hosts: ['*.example.com'] }],
    [{ hosts: ['project.pages.dev'] }],
    [{ hosts: ['other.example.com'] }],
    [{ hosts: ['old.example.com'] }],
    [{ hosts: 'www.example.com' }],
    [{}],
  ])('refuses transport compression for anything but the website host: %j', (value) => {
    expect(() => publicationPagesHeaders({ ...base, transport_compression: value as never })).toThrow('Invalid transport compression host');
  });

  it('refuses the website host when it is also a previous host or a pages.dev address', () => {
    expect(() => publicationPagesHeaders({ ...base, website_host: 'site.pages.dev', previous_website_hosts: [], transport_compression: { hosts: ['site.pages.dev'] } })).toThrow('Invalid transport compression host');
    expect(() => publicationPagesHeaders({ ...base, previous_website_hosts: [], transport_compression: { hosts: ['www.example.com'] }, website_host: 'www.example.com' })).not.toThrow();
  });
});
