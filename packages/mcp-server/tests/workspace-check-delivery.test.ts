import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
import http from 'node:http';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

// Offline checks of the pre-delivery check (scripts/typeroll/check_delivery.cjs): its rules,
// and its plain requests against a loopback server. No browser is started here.
const SCRIPTS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../workspace-templates/scripts/typeroll');
process.env.TYPEROLL_PROFILE_SHOWN = '1';
process.env.TYPEROLL_REQUEST_PROFILE = 'cloud';
const delivery = createRequire(import.meta.url)(path.join(SCRIPTS, 'check_delivery.cjs'));

describe('check_delivery.cjs rules', () => {
  it('fails the own HTML, CSS and JavaScript sent uncompressed, and ignores small files and pictures', () => {
    expect(delivery.encodingCheck({ url: '/', type: 'text/html; charset=utf-8', size: 351_000, encoding: undefined }))
      .toMatchObject({ status: 'fail', value: 'none', note: '343 kB sent uncompressed' });
    expect(delivery.encodingCheck({ url: '/a.js', type: 'text/javascript', size: 120_000, encoding: 'br' })).toMatchObject({ status: 'pass' });
    expect(delivery.encodingCheck({ url: '/a.css', type: 'text/css', size: 5000, encoding: 'gzip' })).toMatchObject({ status: 'pass' });
    expect(delivery.encodingCheck({ url: '/tiny.css', type: 'text/css', size: 300 })).toBeNull();
    expect(delivery.encodingCheck({ url: '/p.jpg', type: 'image/jpeg', size: 300_000 })).toBeNull();
  });

  it('states the size and LCP limits with their outcome', () => {
    expect(delivery.sizeCheck('html', '/', 351 * 1024)).toMatchObject({ status: 'fail', value: '351 kB', limit: '100 kB' });
    expect(delivery.sizeCheck('html', '/', 56 * 1024)).toMatchObject({ status: 'pass' });
    expect(delivery.sizeCheck('page', '/', 2000 * 1024)).toMatchObject({ status: 'fail', limit: '1600 kB' });
    expect(delivery.lcpCheck('/', 1800).status).toBe('pass');
    expect(delivery.lcpCheck('/', 3000).status).toBe('warn');
    expect(delivery.lcpCheck('/', 5200, 'img https://x.example/hero.jpg')).toMatchObject({ status: 'fail', note: 'largest element: img https://x.example/hero.jpg' });
    expect(delivery.lcpCheck('/', null).status).toBe('not_checked');
  });

  it('fails a logo or hero file far larger than shown: 3x on a phone, 2x on a computer', () => {
    const phone = { width: 390, dpr: 3 }, computer = { width: 1280, dpr: 1 };
    const logo = { role: 'logo', src: 'https://cdn.example/logo-1013.png', naturalWidth: 1013, cssWidth: 74, loading: null };
    expect(delivery.pictureCheck(logo, phone, '/')).toMatchObject({
      status: 'fail', subject: '/: logo at 390 px, https://cdn.example/logo-1013.png', value: '1013 px file shown 74 px wide (13.7x)', note: 'a file of at most about 222 px is needed',
    });
    expect(delivery.pictureCheck({ ...logo, naturalWidth: 222 }, phone).status).toBe('pass');
    expect(delivery.pictureCheck({ ...logo, naturalWidth: 222, loading: 'lazy' }, phone)).toMatchObject({ status: 'warn', note: expect.stringMatching(/loaded lazily/) });
    expect(delivery.pictureCheck({ ...logo, naturalWidth: 222 }, computer).status).toBe('fail');
    expect(delivery.pictureCheck({ ...logo, naturalWidth: 148 }, computer).status).toBe('pass');
    const hero = { role: 'hero', src: 'https://cdn.example/hero-1280.jpg', naturalWidth: 1280, cssWidth: 390 };
    expect(delivery.pictureCheck(hero, phone).status).toBe('pass');
    expect(delivery.pictureCheck({ ...hero, naturalWidth: 2560 }, phone).status).toBe('fail');
    expect(delivery.pictureCheck({ ...logo, src: 'https://cdn.example/logo.svg' }, phone)).toMatchObject({ status: 'pass', value: 'vector' });
    expect(delivery.pictureCheck({ ...hero, naturalWidth: 0 }, phone)).toMatchObject({ status: 'warn', value: 'not loaded' });
  });

  it('reads X-Frame-Options and frame-ancestors for the address being checked', () => {
    const site = 'https://test-site.example.dev', embed = 'https://banner.example/top';
    expect(delivery.frameAncestors("default-src 'self'; frame-ancestors 'self' https://a.example")).toEqual(["'self'", 'https://a.example']);
    expect(delivery.frameAncestors("default-src 'self'")).toBeNull();
    expect(delivery.frameRules({}, site, embed)).toMatchObject({ blocked: null, onlySome: null });
    expect(delivery.frameRules({ 'x-frame-options': 'DENY' }, site, embed).blocked).toBe('X-Frame-Options DENY');
    expect(delivery.frameRules({ 'x-frame-options': 'SAMEORIGIN' }, site, embed).blocked).toBe('X-Frame-Options SAMEORIGIN');
    expect(delivery.frameRules({ 'x-frame-options': 'SAMEORIGIN' }, site, `${site}/embed`).blocked).toBeNull();
    const some = { 'content-security-policy': "frame-ancestors 'self' https://club.example *.partner.example" };
    expect(delivery.frameRules(some, site, embed)).toMatchObject({
      blocked: 'frame-ancestors allows only https://club.example, *.partner.example', onlySome: ['https://club.example', '*.partner.example'],
    });
    expect(delivery.frameRules(some, 'https://www.partner.example', embed)).toMatchObject({ blocked: null, onlySome: ['https://club.example', '*.partner.example'] });
    expect(delivery.frameRules(some, 'https://club.example', embed).blocked).toBeNull();
    expect(delivery.frameRules(some, 'http://club.example', embed).blocked).not.toBeNull();
    // frame-ancestors replaces X-Frame-Options.
    expect(delivery.frameRules({ 'x-frame-options': 'DENY', 'content-security-policy': 'frame-ancestors *' }, site, embed).blocked).toBeNull();
    expect(delivery.frameRules({ 'content-security-policy': "frame-ancestors 'none'" }, site, embed).blocked).toBe("frame-ancestors 'none'");
  });

  it('reports every embed with its answer and says when only some domains may show it', () => {
    const site = 'https://test-site.example.dev';
    const only = delivery.embedCheck('/', { src: 'https://b.example/x', url: 'https://b.example/x', status: 200, headers: { 'content-security-policy': 'frame-ancestors https://test-site.example.dev https://final.example' } }, site);
    expect(only).toMatchObject({ status: 'warn', value: 'HTTP 200; X-Frame-Options none; frame-ancestors https://test-site.example.dev https://final.example' });
    expect(only.note).toMatch(/only allowed on certain domains .*final domain must be listed/);
    expect(delivery.embedCheck('/', { src: 'https://b.example/x', url: 'https://b.example/x', status: 404, headers: {} }, site).status).toBe('fail');
    expect(delivery.embedCheck('/', { src: 'https://b.example/x', error: 'no answer within 30 s' }, site)).toMatchObject({ status: 'fail', value: 'no answer within 30 s' });
    expect(delivery.blankCheck('/', { src: 'https://b.example/x', height: 0, content: true }, 'webkit, iPhone').status).toBe('fail');
    expect(delivery.blankCheck('/', { src: 'https://b.example/x', height: 40, content: false }, 'webkit, iPhone')).toMatchObject({ status: 'fail', value: 'blank' });
    expect(delivery.blankCheck('/', { src: 'https://b.example/x', height: 40, content: null }, 'webkit, iPhone').status).toBe('warn');
    expect(delivery.blankCheck('/', { src: 'https://b.example/x', height: 40, content: true }, 'webkit, iPhone').status).toBe('pass');
  });

  it('picks the start page and the heaviest pages, and is not ready while anything failed or was not checked', () => {
    const sizes = [{ url: 'https://s.example/a/', bytes: 10 }, { url: 'https://s.example/', bytes: 5 }, { url: 'https://s.example/b/', bytes: 90 }, { url: 'https://s.example/c/', bytes: 50 }];
    expect(delivery.pickPages(sizes, 2)).toEqual(['https://s.example/', 'https://s.example/b/', 'https://s.example/c/']);
    expect(delivery.pickPages(sizes, 0)).toEqual(['https://s.example/']);
    expect(delivery.verdict([{ status: 'pass' }, { status: 'warn' }, { status: 'manual' }])).toMatchObject({ status: 'passed', exitCode: 0, warnings: 1 });
    expect(delivery.verdict([{ status: 'pass' }, { status: 'not_checked' }])).toMatchObject({ status: 'not ready', exitCode: 1 });
    expect(delivery.verdict([{ status: 'fail' }])).toMatchObject({ status: 'not ready', exitCode: 1, failed: 1 });
    const report = delivery.markdown('https://s.example', [{ check: 'html size', subject: '/', value: '351 kB', limit: '100 kB', status: 'fail' }, { check: 'x', subject: 'a|b', status: 'pass' }],
      delivery.verdict([{ status: 'fail' }]), '2026-12-15T00:00:00Z');
    expect(report).toMatch(/Result: \*\*not ready\*\*/);
    expect(report).toMatch(/\| fail \| html size \|  \| \/ \| 351 kB \| 100 kB \|  \|/);
    expect(report).toMatch(/a\\\|b/);
  });

  it('needs the published address and keeps --pages small', () => {
    expect(delivery.parseArgs(['https://s.example/some/page', '/,/a/', '--pages', '3'])).toMatchObject({ origin: 'https://s.example', paths: ['/', '/a/'], pages: 3 });
    expect(() => delivery.parseArgs([])).toThrow(/published address/);
    expect(() => delivery.parseArgs(['https://s.example', '--pages', '50'])).toThrow(/0 to 10/);
  });
});

describe('check_delivery.cjs plain requests', () => {
  it('measures transferred bytes, decodes the body, follows redirects and reads the sitemap', async () => {
    const html = '<p>' + 'word '.repeat(5000) + '</p>';
    const agents: (string | undefined)[] = [];
    const server = http.createServer((request, response) => {
      agents.push(request.headers['user-agent']);
      const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
      if (request.url === '/sitemap.xml') response.writeHead(200, { 'content-type': 'application/xml' }).end(`<sitemapindex><sitemap><loc>${base}/pages.xml</loc></sitemap></sitemapindex>`);
      else if (request.url === '/pages.xml') response.writeHead(200).end(`<urlset><url><loc>${base}/</loc></url><url><loc>${base}/a/?x=1&amp;y=2</loc></url><url><loc>https://elsewhere.example/</loc></url></urlset>`);
      else if (request.url === '/old/') response.writeHead(301, { location: '/' }).end();
      else if (request.url === '/') response.writeHead(200, { 'content-type': 'text/html', 'content-encoding': 'gzip' }).end(zlib.gzipSync(html));
      else response.writeHead(404).end();
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    try {
      const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
      const answer = await delivery.rawGet(`${base}/old/`);
      expect(answer).toMatchObject({ url: `${base}/`, status: 200, size: html.length, body: html });
      expect(answer.bytes).toBeLessThan(html.length / 10);
      expect(answer.headers['content-encoding']).toBe('gzip');
      expect(await delivery.sitemapPages(base)).toEqual([`${base}/`, `${base}/a/?x=1&y=2`]);
      expect(new Set(agents)).toEqual(new Set(['Mozilla/5.0 (compatible; Typeroll-Starter/1.0; +https://typeroll.com/docs/)']));
    } finally {
      server.close();
    }
  });
});
