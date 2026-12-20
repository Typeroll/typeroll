// The published file list (list_published_files) and the changed pages a
// publication records: read from the list the publication saved, never from
// the live site.
import { describe, expect, it } from 'vitest';
import type { StaticCheck } from '../../lib/builds/verification';
import { isPagePath, publishedFilesPage, publishedFilesQuery, publishedFilesUnavailable, redirectRuleCount, summarizePublishedFiles, MAX_CHANGED_PAGES } from '../../lib/publishing/published-files';
import { ConnectionError } from '../../lib/publishing/connections';

const hash = (n: number) => n.toString(16).padStart(64, '0');
const previous: StaticCheck[] = [
  { route: '/', status: 200, sha256: hash(1), size: 100 },
  { route: '/about/', status: 200, sha256: hash(2), size: 200 },
  { route: '/old-page/', status: 200, sha256: hash(3), size: 300 },
  { route: '/media/a.webp', status: 200, sha256: hash(4), size: 4000 },
  { route: '/media/gone.webp', status: 200, sha256: hash(5), size: 5000 },
  { route: '/.well-known/typeroll/publication.json', status: 200, sha256: hash(6), size: 60 },
];
const current: StaticCheck[] = [
  { route: '/', status: 200, sha256: hash(1), size: 100 },
  { route: '/about/', status: 200, sha256: hash(22), size: 210 },
  { route: '/new-page/', status: 200, sha256: hash(7), size: 70 },
  { route: '/media/a.webp', status: 200, sha256: hash(4), size: 4000 },
  { route: '/media/b.webp', status: 200, sha256: hash(8), size: 800 },
  { route: '/old-image.jpg', status: 200, sha256: hash(8), size: 800, redirect_target: '/media/b.webp' },
  { route: '/old-page/', status: 404 },
  { route: '/media/gone.webp', status: 404 },
  { route: '/.well-known/typeroll/publication.json', status: 200, sha256: hash(66), size: 61 },
];

describe('page paths', () => {
  it('treats HTML addresses as pages and everything with an extension or the marker as files', () => {
    expect(['/', '/about/', '/about', '/blog/2026/post'].every(isPagePath)).toBe(true);
    expect(['/media/a.webp', '/robots.txt', '/sitemap.xml', '/_assets/site.css', '/.well-known/typeroll/publication.json', '/pagefind/fragment/sv_01ea5ea.pf_fragment', '/pagefind/index/sv_0a1b.pf_index', '/pagefind/pagefind.sv_1234.pf_meta'].some(isPagePath)).toBe(false);
  });

  it('counts the rules of a _redirects file and leaves comments, overflow markers and blank lines out', () => {
    expect(redirectRuleCount('/a /b 301\n\n# comment\n# typeroll-bulk-redirect-v1 {"from_path":"/x"}\n/c /d 302\n')).toBe(2);
    expect(redirectRuleCount(undefined)).toBe(0);
  });
});

describe('summarizePublishedFiles', () => {
  it('counts a removed page whose address a redirect answers, and lists it as removed', () => {
    const forwarded = current.filter(check => check.route !== '/old-page/');
    expect(summarizePublishedFiles(forwarded, previous).changed_pages).toEqual(summarizePublishedFiles(current, previous).changed_pages);
    expect(summarizePublishedFiles(forwarded, previous).published_files.removed).toBe(2);
    expect(publishedFilesPage(forwarded, previous, { kind: 'removed' }).files.map(file => file.path)).toEqual(['/media/gone.webp', '/old-page/']);
    expect(publishedFilesPage(forwarded, null).files.some(file => file.path === '/old-page/')).toBe(false);
  });

  it('counts the files and marks the pages added, changed and removed since the previous publication', () => {
    const { published_files, changed_pages } = summarizePublishedFiles(current, previous, { previousPublicationId: 'pub-1', redirectRules: 3, candidateChecks: 6, publicProbes: 4, now: '2026-12-16T10:00:00.000Z' });
    expect(published_files).toEqual({ format: 1, recorded_at: '2026-12-16T10:00:00.000Z', pages: 3, files: 3, bytes: 100 + 210 + 70 + 4000 + 800 + 61, file_redirects: 1, redirect_rules: 3, removed: 2,
      previous_publication_id: 'pub-1', candidate_checks: 6, public_probes: 4,
      changes: { added_pages: 1, changed_pages: 1, removed_pages: 1, added_files: 1, changed_files: 0, removed_files: 1 } });
    expect(changed_pages).toEqual({ compared: true, previous_publication_id: 'pub-1', total: 3, added: 1, changed: 1, removed: 1, truncated: false,
      pages: [{ path: '/about/', change: 'changed' }, { path: '/new-page/', change: 'added' }, { path: '/old-page/', change: 'removed' }] });
  });

  it('marks nothing as changed on a first publication, and says so', () => {
    const { published_files, changed_pages } = summarizePublishedFiles(current, null, { previousPublicationId: 'ignored' });
    expect(published_files.changes).toBeNull();
    expect(published_files.previous_publication_id).toBeNull();
    expect(changed_pages).toMatchObject({ compared: false, total: 0, pages: [], previous_publication_id: null });
  });

  it('keeps an unknown total size unknown instead of adding what an older engine reported', () => {
    expect(summarizePublishedFiles([{ route: '/', status: 200, sha256: hash(1) }], null).published_files.bytes).toBeNull();
  });

  it('stores at most 200 changed pages and says the list is cut', () => {
    const many = Array.from({ length: MAX_CHANGED_PAGES + 5 }, (_, index) => ({ route: `/p${index}/`, status: 200 as const, sha256: hash(index + 1), size: 1 }));
    const { changed_pages } = summarizePublishedFiles(many, [], {});
    expect(changed_pages.total).toBe(MAX_CHANGED_PAGES + 5);
    expect(changed_pages.pages).toHaveLength(MAX_CHANGED_PAGES);
    expect(changed_pages.truncated).toBe(true);
  });
});

describe('publishedFilesPage', () => {
  it('pages through the list by path with a cursor until every file was returned once', () => {
    const seen: string[] = [];
    let cursor: string | null = null, pages = 0;
    do {
      const page = publishedFilesPage(current, previous, { limit: 4, cursor });
      expect(page.total).toBe(current.length);
      seen.push(...page.files.map(file => file.path));
      cursor = page.next_cursor; pages++;
    } while (cursor);
    expect(pages).toBe(3);
    expect(seen).toEqual([...current.map(check => check.route)].sort());
  });

  it('returns size, checksum, kind and change for every entry', () => {
    const page = publishedFilesPage(current, previous, {});
    const by = new Map(page.files.map(file => [file.path, file]));
    expect(by.get('/about/')).toEqual({ path: '/about/', kind: 'page', sha256: hash(22), size: 210, change: 'changed' });
    expect(by.get('/')).toMatchObject({ change: 'unchanged' });
    expect(by.get('/old-image.jpg')).toEqual({ path: '/old-image.jpg', kind: 'redirect', sha256: hash(8), size: 800, redirect_target: '/media/b.webp', change: 'added' });
    expect(by.get('/old-page/')).toEqual({ path: '/old-page/', kind: 'removed', sha256: null, size: null, change: 'removed' });
  });

  it('filters by change, kind and prefix', () => {
    expect(publishedFilesPage(current, previous, { changed_only: true, kind: 'page' }).files.map(file => `${file.change} ${file.path}`)).toEqual(['changed /about/', 'added /new-page/']);
    expect(publishedFilesPage(current, previous, { prefix: '/media/' }).files.map(file => file.path)).toEqual(['/media/a.webp', '/media/b.webp', '/media/gone.webp']);
    expect(publishedFilesPage(current, previous, { kind: 'removed' }).total).toBe(2);
  });

  it('omits change without a previous list and refuses changed_only then', () => {
    expect(publishedFilesPage(current, null, {}).files.every(file => file.change === undefined)).toBe(true);
    expect(() => publishedFilesPage(current, null, { changed_only: true })).toThrow(expect.objectContaining({ code: 'published_files_not_compared', status: 409 }));
  });

  it('caps the page size and refuses a cursor it did not return', () => {
    const many = Array.from({ length: 2500 }, (_, index) => ({ route: `/f/${String(index).padStart(5, '0')}.txt`, status: 200 as const, sha256: hash(index + 1), size: 1 }));
    expect(publishedFilesPage(many, null, { limit: 100000 }).files).toHaveLength(2000);
    expect(publishedFilesPage(many, null, {}).files).toHaveLength(500);
    expect(() => publishedFilesPage(many, null, { cursor: 'not a cursor' })).toThrow(ConnectionError);
  });
});

describe('the file list query and availability', () => {
  it('reads the query parameters and refuses unknown values', () => {
    expect(publishedFilesQuery(new URLSearchParams('limit=50&changed_only=true&kind=page&prefix=/blog/&cursor=abc')))
      .toEqual({ cursor: 'abc', limit: 50, changed_only: true, kind: 'page', prefix: '/blog/' });
    expect(() => publishedFilesQuery(new URLSearchParams('kind=images'))).toThrow(expect.objectContaining({ code: 'invalid_kind' }));
    expect(() => publishedFilesQuery(new URLSearchParams('limit=-1'))).toThrow(expect.objectContaining({ code: 'invalid_limit' }));
    expect(() => publishedFilesQuery(new URLSearchParams('prefix=blog'))).toThrow(expect.objectContaining({ code: 'invalid_prefix' }));
  });

  it('says why a job has no list', () => {
    const base = { id: 'j', version_id: 'main', environment: 'production' as const, started_at: '2026-12-16T09:00:00.000Z' };
    expect(publishedFilesUnavailable({ ...base, status: 'succeeded', dry_run: true })?.message).toMatch(/dry run/);
    expect(publishedFilesUnavailable({ ...base, status: 'running' })?.code).toBe('published_files_pending');
    expect(publishedFilesUnavailable({ ...base, status: 'succeeded', git_publication: { static_checks_key: '../elsewhere' } })?.code).toBe('published_files_unavailable');
    expect(publishedFilesUnavailable({ ...base, status: 'succeeded', git_publication: { static_checks_key: `builds/org/checks/${hash(9)}.json` } })).toBeNull();
  });
});
