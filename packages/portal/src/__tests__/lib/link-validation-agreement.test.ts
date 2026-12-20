// The link checks agree: check_internal_links, the pre-build publication gate
// (which the dry run runs too) and the post-build publication validator give
// the same blocking answer for the same content. A pre-build pass implies the
// post-build link validation passes.

import { describe, expect, it, vi } from 'vitest';
import type { Page, Partial as PartialDoc, Redirect, Site, SiteSettings } from '@typeroll/shared';
// @ts-ignore -- the validator is plain JavaScript shared with the frozen publication build.
import { validatePublication as validateArtifact } from '../../../../site-template/src/lib/publication-validation.mjs';
import { linkReport, pageLinkSyntaxIssues } from '../../lib/internal-link-check';
import { publicationGate, publicationLinkReport } from '../../lib/publishing/publication-link-gate';
import { sanitizeBody } from '../../lib/sanitize';

const validatePublication = validateArtifact as unknown as (input: Record<string, unknown>) => { passed: boolean; errors: Array<{ code: string; message: string }>; warnings: Array<{ code: string; message: string }> };
const SITE_URL = 'https://www.example.com';
const site = { id: 'site', name: 'Site', domain: 'www.example.com', hosting_adapter: 'cloudflare', created_at: '2026-12-01T00:00:00Z' } as Site;
const page = (id: string, path: string, html: string): Page => ({ id, title: id, slug: id, path, status: 'published', content_mode: 'html', html_content: html } as Page);

/** Tolerated by the build: malformed or fragile, but nothing it refuses. */
const tolerated = [
  page('home', '/', '<h1>Home</h1><h2 id="intro">Intro</h2>'),
  // Same-page year anchors written as links to the homepage: they open / instead of the heading.
  page('history', '/history', '<h1>History</h1><h2 id="ar-1900">1900</h2><a href="/#ar-1900">1900</a><a href="#ar-1900">1900</a>'),
  page('old-post', '/news/old-post', '<h1>Old post</h1>'
    + '<a href="http://Http://shop.example">doubled scheme</a><a href="https://shop">host without a dot</a>'
    + '<a href="htp://example.org">unknown scheme</a><a href="">empty</a><a href="../../history/">relative</a>'
    + '<a href="https://partner.example/a b">space in an external path</a><a href="/old">redirected</a>'),
];
/** Refused by the build. */
const refused = [
  ...tolerated,
  page('older-post', '/news/older-post', '<h1>Older post</h1><a href="http:// www.example.com">space after the scheme</a>'
    + '<a href="/gone/">deleted page</a><a href="www.example.org">missing scheme</a><a href="/loop-a">loop</a>'),
];
const partials: PartialDoc[] = [{ id: 'footer', kind: 'footer', status: 'published', content_mode: 'html', html_content: '<a href="/history/">History</a>' } as PartialDoc];
const moved = { id: 'old', from_path: '/old', to_path: '/history', status_code: 301 } as Redirect;
// A redirect loop also fails the build on its own (redirect_loop); only the refused content has one.
const loop = [{ id: 'loop-a', from_path: '/loop-a', to_path: '/loop-b', status_code: 301 }, { id: 'loop-b', from_path: '/loop-b', to_path: '/loop-a', status_code: 301 }] as Redirect[];
const redirectsOf = (pages: Page[]) => pages === refused ? [moved, ...loop] : [moved];

const content = (pages: Page[]) => ({ pages, partials, pageTemplates: [], redirects: redirectsOf(pages), menus: [], contentTypes: [], settings: { trailing_slash: 'always' } as SiteSettings });

/** The artifact the build would validate: each page's sanitized body under its route, plus `_redirects`. */
function artifact(pages: Page[]) {
  const files: Record<string, string> = { '_redirects': redirectsOf(pages).map(rule => `${rule.from_path} ${rule.to_path} ${rule.status_code}`).join('\n') };
  for (const entry of pages) {
    const route = entry.path === '/' ? '/' : `${entry.path}/`;
    files[route === '/' ? 'index.html' : `${route.slice(1)}index.html`] = `<!doctype html><html><head><title>${entry.title}</title><meta name="description" content="${entry.id}">`
      + `<link rel="canonical" href="${SITE_URL}${route}"></head><body>${sanitizeBody(entry.html_content ?? '')}${partials[0].html_content}</body></html>`;
  }
  return files;
}

function postBuild(pages: Page[]) {
  const report = validatePublication({ files: artifact(pages), publication: { site_url: SITE_URL, publication_id: 'p' } });
  const links = (list: Array<{ code: string; message: string }>, code: string) => list.filter(issue => issue.code === code).map(issue => issue.message.replace(/^[^:]*: /, '')).sort();
  return { passed: report.passed as boolean, errors: links(report.errors, 'internal_target_missing'), redirects: links(report.warnings, 'internal_redirect') };
}

function preBuild(pages: Page[]) {
  const links = publicationLinkReport({ host: 'www.example.com', site, resolved: content(pages) });
  const gate = publicationGate({ frozenPages: pages as Array<Record<string, any>>, links });
  return { links, gate, errors: links.issues.filter(issue => issue.severity === 'error').map(issue => issue.href).sort() };
}

describe('link checks agree before and after the build', () => {
  it('passes content the build tolerates, and reports its malformed links as warnings', () => {
    const after = postBuild(tolerated);
    const before = preBuild(tolerated);
    expect(after.errors).toEqual([]);
    expect(after.passed).toBe(true);
    expect(before.gate.errors).toEqual([]);
    expect(before.links.issues.map(issue => [issue.code, issue.href])).toEqual([
      ['link_scheme_doubled', 'http://Http://shop.example'], ['link_host_invalid', 'https://shop'], ['link_scheme_unknown', 'htp://example.org'],
      ['link_empty', ''], ['link_relative', '../../history/'], ['link_whitespace', 'https://partner.example/a b'], ['link_redirected', '/old'],
    ]);
    // The build reports the same redirect as a warning.
    expect(after.redirects).toEqual(['/old']);
    expect(before.gate.warnings).toEqual([expect.stringContaining('1 with a doubled scheme (link_scheme_doubled)')]);
    expect(before.gate.job.link_warnings_total).toBe(7);
    // What the check read is recorded for the publication receipt, warnings or not.
    expect(before.gate.check).toEqual({ checked_at: expect.any(String), checked_links: before.links.checked_links, unique_internal_links: before.links.unique_internal_links,
      routes: before.links.routes, errors: 0, warnings: 7 });
    // check_internal_links (with media read and fragments checked) gives the same blocking answer and adds the anchor warnings.
    const checked = linkReport({ ...content(tolerated), templates: [], media: [], site }, { anchorsOf: target => new Set(target.id === 'history' ? ['ar-1900'] : ['intro']) });
    expect(checked.error_count).toBe(0);
    expect(checked.issues.filter(issue => issue.code === 'link_fragment_missing')).toEqual([expect.objectContaining({
      href: '/#ar-1900', page_id: 'history', path: '/history/', resolved_path: '/', fragment: 'ar-1900', severity: 'warning', message: expect.stringContaining('Write #ar-1900'),
    })]);
  });

  it('refuses exactly the links the build refuses, all at once, with where they are', () => {
    const after = postBuild(refused);
    const before = preBuild(refused);
    expect(after.passed).toBe(false);
    expect(before.errors).toEqual(after.errors);
    expect(before.errors).toEqual(['/gone/', '/loop-a', 'http:// www.example.com', 'www.example.org']);
    expect(before.gate.errors.map(issue => [issue.code, issue.page_id, issue.page_title, issue.path, issue.field])).toEqual([
      ['link_invalid', 'older-post', 'older-post', '/news/older-post/', 'html_content'],
      ['link_target_missing', 'older-post', 'older-post', '/news/older-post/', 'html_content'],
      ['link_target_missing', 'older-post', 'older-post', '/news/older-post/', 'html_content'],
      ['link_redirect_loop', 'older-post', 'older-post', '/news/older-post/', 'html_content'],
    ]);
    // The missing scheme is also reported as what it is.
    expect(before.links.issues.find(issue => issue.href === 'www.example.org' && issue.code === 'link_relative')).toMatchObject({ severity: 'warning' });
    const checked = linkReport({ ...content(refused), templates: [], media: [], site });
    expect(checked.issues.filter(issue => issue.severity === 'error').map(issue => issue.href).sort()).toEqual(before.errors);
  });

  it('a link to a media file by its portal address passes before the build on a site, which rewrites it', () => {
    const pages = [page('home', '/', '<h1>Home</h1><a href="/api/sites/site/media/m1/content">Minutes (PDF)</a>'
      + '<a href="https://www.example.com/api/sites/site/media/m2/content/">Photo</a>'), page('history', '/history', '<h1>History</h1>')];
    const before = preBuild(pages);
    expect(before.errors).toEqual([]);
    expect(before.gate.errors).toEqual([]);
  });

  it('a link to the portal, such as its sign-up page, leaves the site and passes', () => {
    vi.stubEnv('PORTAL_PUBLIC_URL', 'https://app.example.net');
    try {
      const pages = [page('home', '/', '<h1>Home</h1><a href="https://app.example.net/login?mode=signup">Start free</a>'), page('history', '/history', '<h1>History</h1>')];
      const before = preBuild(pages);
      expect(before.errors).toEqual([]);
      expect(before.gate.errors).toEqual([]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('a demo site publishes links to pages not built yet, before and after the build', () => {
    const demo = { ...site, kind: 'demo' } as Site;
    const pages = [page('home', '/', '<h1>Home</h1><a href="/matches/">Matches</a>'), page('history', '/history', '<h1>History</h1>')];
    const links = publicationLinkReport({ host: 'www.example.com', site: demo, resolved: content(pages) });
    expect(links.issues.map(issue => [issue.code, issue.severity])).toEqual([['link_target_planned', 'warning']]);
    const report = validatePublication({ files: artifact(pages), publication: { site_url: SITE_URL, publication_id: 'p', site: { kind: 'demo' } } });
    expect(report.errors.filter(issue => issue.code === 'internal_target_missing')).toEqual([]);
  });

  it('a link in a value that may not render as a link never blocks', () => {
    const pages = [page('home', '/', '<h1>Home</h1><link rel="alternate" href="/gone-feed/">'), page('history', '/history', '<h1>History</h1>')];
    const links = publicationLinkReport({ host: 'www.example.com', site, resolved: content(pages) });
    expect(links.issues.map(issue => [issue.code, issue.severity])).toEqual([['link_target_missing', 'warning']]);
  });

  it('a template blocks only when a published Page uses it, as only those are published', () => {
    const template = { id: 'article', name: 'Article', status: 'published', blocks: [{ id: 't1', type: 'core/button', data: { href: '/gone/', label: 'Gone' } }] };
    const report = (pages: Page[]) => publicationLinkReport({ host: 'www.example.com', site, resolved: { ...content(pages), pageTemplates: [template] as never } });
    const pages = [page('home', '/', '<h1>Home</h1>'), page('history', '/history', '<h1>History</h1>')];
    expect(report(pages).error_count).toBe(0);
    expect(report([pages[0], { ...pages[1], template: 'article' } as Page]).issues.filter(issue => issue.severity === 'error').map(issue => [issue.from, issue.block_id, issue.field]))
      .toEqual([['template:article', 't1', 'href']]);
  });

  it('the importer reports malformed URLs in a written page with block and field, without rewriting them', () => {
    const written = { id: 'news-1', title: 'News', path: '/news/1/', content_mode: 'blocks' as const, blocks: [
      { id: 'p1', type: 'core/prose', data: { html: '<p><a href="http:// www.example.com">Partner</a></p>' } },
      { id: 'b1', type: 'core/button', data: { href: 'http://Http://shop.example', label: 'Shop' } },
    ] } as unknown as Page;
    expect(pageLinkSyntaxIssues(written).map(issue => [issue.code, issue.severity, issue.block_id, issue.block_type, issue.field])).toEqual([
      ['link_invalid', 'error', 'p1', 'core/prose', 'html'],
      ['link_scheme_doubled', 'warning', 'b1', 'core/button', 'href'],
    ]);
    expect((written.blocks as any)[0].data.html).toContain('http:// www.example.com');
  });
});

describe('savedLinkWarnings', () => {
  it('gives the editor one line per malformed link a save reports', async () => {
    const { savedLinkWarnings } = await import('../../lib/saved-link-warnings');
    expect(savedLinkWarnings([{ message: 'Malformed link: "http:// www.example.com" is not a valid URL.', severity: 'error' }, { message: 'Relative link.', severity: 'warning' }, null])).toEqual([
      'Malformed link: "http:// www.example.com" is not a valid URL. Publishing is refused until this link is fixed.', 'Relative link.',
    ]);
    expect(savedLinkWarnings(undefined)).toEqual([]);
  });
});
