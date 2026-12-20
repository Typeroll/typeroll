// A removed page stops showing as soon as its publication is live, although
// Cloudflare Pages may keep the old file for up to a week.
import { describe, expect, it } from 'vitest';
import { pagesRedirectsFile, type Page, type Redirect } from '@typeroll/shared';
import { authoredMediaContent } from '../../lib/publishing/media-manifest';
import { freezeRemovedPageRedirects, publishedPagePaths, REMOVED_PAGE_FORWARD_LIMIT, removedPageRedirects, type RemovedPageRedirect } from '../../lib/publishing/removed-page-redirects';

const now = '2026-12-20T10:00:00.000Z';
const day = 86_400_000;
const daysAgo = (days: number) => new Date(Date.parse(now) - days * day).toISOString();
const page = (path: string) => ({ id: path, title: path, status: 'published', path } as unknown as Page);
const site = (paths: string[], redirects: Redirect[] = []) => ({ pages: paths.map(page), contentTypes: [], redirects, settings: { trailing_slash: 'always' as const } });
const rule = (from_path: string, to_path: string): Redirect => ({ id: `own-${from_path}`, from_path, to_path, status_code: 301 });
const forward = (previousPaths: string[], frozen: ReturnType<typeof site>, previous?: RemovedPageRedirect[]) =>
  removedPageRedirects({ previousPaths, previous, frozen, now }).removed.map(item => [item.from_path, item.to_path]);

describe('addresses of removed pages', () => {
  it('reads the page addresses of a publication, with the patterns of its content types', () => {
    const news = { id: 'news', name: 'news', label_singular: '', label_plural: '', fields: [], route_template: '/nyheter/{slug}', created_at: '' };
    expect(publishedPagePaths({ pages: [page('/om/'), { id: 'n', title: 'N', slug: 'test', status: 'published', content_type: 'news' } as unknown as Page], contentTypes: [news] })).toEqual(['/om', '/nyheter/test']);
    expect(publishedPagePaths(null)).toEqual([]);
  });

  it('forwards to the nearest page above, and to the home page at last', () => {
    const left = site(['/', '/nyheter/', '/en/']);
    expect(forward(['/nyheter/test', '/en/news/2026/x', '/om', '/nyheter'], left)).toEqual(expect.arrayContaining([['/nyheter/test/', '/nyheter/'], ['/en/news/2026/x/', '/en/'], ['/om/', '/']]));
    expect(forward(['/nyheter/test', '/en/news/2026/x', '/om', '/nyheter'], left)).toHaveLength(3);
  });

  it('leaves addresses alone that the site forwards itself, also with a pattern', () => {
    expect(forward(['/a', '/blogg/x', '/b'], site(['/'], [rule('/a/', '/c/'), rule('/blogg/*', '/c/')]))).toEqual([['/b/', '/']]);
  });

  it('never hides a page that is published, or published again', () => {
    const earlier = removedPageRedirects({ previousPaths: ['/a'], frozen: site(['/']), now: daysAgo(1) }).removed;
    expect(forward(['/'], site(['/']), earlier)).toEqual([['/a/', '/']]);
    expect(forward(['/'], site(['/', '/a/']), earlier)).toEqual([]);
  });

  it('keeps a rule for as long as an old copy can live, counted from the removal', () => {
    const at = (days: number) => [{ id: 'removed-page-x', from_path: '/a/', to_path: '/', status_code: 302 as const, removed_at: daysAgo(days) }];
    expect(removedPageRedirects({ previousPaths: [], previous: at(7), frozen: site(['/']), now }).removed[0]).toMatchObject({ from_path: '/a/', removed_at: daysAgo(7) });
    expect(forward([], site(['/']), at(9))).toEqual([]);
  });

  it('writes temporary rules for both spellings and the Markdown copy', () => {
    const frozen: any = site(['/', '/nyheter/'], [rule('/gammal/', '/nyheter/')]);
    expect(freezeRemovedPageRedirects(frozen, { previousPaths: ['/nyheter/test'], now })).toEqual([]);
    const lines = pagesRedirectsFile(frozen.redirects, frozen.settings).trim().split('\n');
    expect(lines).toEqual(expect.arrayContaining(['/nyheter/test/ /nyheter/ 302', '/nyheter/test /nyheter/ 302', '/nyheter/test/index.md /nyheter/ 302', '/gammal/ /nyheter/ 301']));
    expect(frozen.removed_page_redirects).toEqual([expect.objectContaining({ from_path: '/nyheter/test/', removed_at: now })]);
    // Freezing the same content again replaces the rules, and they are never the site's own.
    const before = structuredClone(frozen);
    freezeRemovedPageRedirects(frozen, { previousPaths: [], previous: before.removed_page_redirects, now });
    expect(frozen).toEqual(before);
    expect(authoredMediaContent(frozen).redirects).toEqual([rule('/gammal/', '/nyheter/')]);
    expect(authoredMediaContent(frozen)).not.toHaveProperty('removed_page_redirects');
  });

  it('adds nothing to a publication that removes no page', () => {
    const frozen: any = site(['/', '/a/']);
    const before = structuredClone(frozen);
    expect(freezeRemovedPageRedirects(frozen, { previousPaths: ['/', '/a'], now })).toEqual([]);
    expect(frozen).toEqual(before);
  });

  it('stays within the limits of the hosting service and says what it left out, oldest first', () => {
    const many = Array.from({ length: REMOVED_PAGE_FORWARD_LIMIT + 5 }, (_, index) => `/old/${index}`);
    const frozen: any = site(['/']);
    expect(freezeRemovedPageRedirects(frozen, { previousPaths: many, previous: [{ id: 'removed-page-x', from_path: '/first/', to_path: '/', status_code: 302, removed_at: daysAgo(3) }], now })[0]).toMatch(/^6 removed page addresses are not forwarded/);
    expect(frozen.removed_page_redirects.some((item: Redirect) => item.from_path === '/first/')).toBe(false);
    const full: any = site(['/'], Array.from({ length: 990 }, (_, index) => rule(`/r/${index}/`, '/')));
    expect(freezeRemovedPageRedirects(full, { previousPaths: ['/a'], now })).toHaveLength(1);
    expect(() => pagesRedirectsFile(full.redirects, full.settings)).not.toThrow();
  });
});
