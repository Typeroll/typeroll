// The preview serves a taxonomy term's archive pages (render version 37) as
// the build generates them: the list Page over the field, titled by the
// term, with the term's own blocks above and below the list on page 1.

import { describe, it, expect } from 'vitest';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { MAIN_VERSION_ID, paths } from '@typeroll/shared';
import type { ContentType, Site, SiteVersion } from '@typeroll/shared';

const ORG = 'orgone';
const SITE = 'mysite';

async function setup(renderVersion: number): Promise<void> {
  makeTmpFixtures();
  await resetDatastore();
  const { getStore } = await import('../../lib/datastore');
  const store = getStore();
  const now = new Date().toISOString();
  await store.setDoc(paths.site(ORG, SITE), { name: 'My Site', created_at: now } satisfies Partial<Site>);
  await store.setDoc(paths.version(ORG, SITE, MAIN_VERSION_ID), { name: 'Main', kind: 'main', created_at: now, robots_blocked: false } satisfies Partial<SiteVersion>);
  const taxonomy = { id: 'topics', label: 'Topics', archive_path: '/news/{term}/', terms: [
    { id: 'sport', label: 'Sport', slug: 'sport', heading: 'All about sport',
      blocks_before: [{ id: 'above', type: 'core/prose', data: { html: '<p>Above the sport list</p>' } }],
      blocks_after: [{ id: 'below', type: 'core/prose', data: { html: '<p>Below the sport list</p>' } }] },
    { id: 'culture', label: 'Culture', slug: 'culture' },
  ] };
  await store.setDoc(paths.settings(ORG, SITE), { render_version: renderVersion, taxonomies: [taxonomy] });
  await store.setDoc(paths.contentType(ORG, SITE, 'news'), { name: 'news', label_singular: 'News', label_plural: 'News', route_template: '/news/{slug}', created_at: now,
    fields: [{ name: 'category', type: 'select', label: 'Category', options: ['sport', 'culture'], option_labels: ['Sport', 'Culture'], taxonomy: 'topics' }] } satisfies Partial<ContentType>);
  for (let i = 1; i <= 3; i++) {
    await store.setDoc(paths.page(ORG, SITE, `n${i}`, MAIN_VERSION_ID), {
      content_type: 'news', title: `Story ${i}`, slug: `n${i}`, content_mode: 'blocks', blocks: [], status: 'published', fields: { category: 'sport' },
      date_published: `2026-01-0${i}`, created_at: now, updated_at: now,
    });
  }
  await store.setDoc(paths.page(ORG, SITE, 'news', MAIN_VERSION_ID), { title: 'News', slug: 'news', content_mode: 'blocks', status: 'published', created_at: now, updated_at: now,
    blocks: [{ id: 'crumbs', type: 'template/page_breadcrumbs', data: {} }, { id: 'list', type: 'core/page_list', data: { content_type: 'news', sort_by: 'date_published', sort_order: 'asc', paginate: 2, category_field: 'category' } }] });
}

const render = async (slug: string, opts: { showBanner?: boolean } = {}) => {
  const { renderPreviewBySlug } = await import('../../lib/render-preview');
  return renderPreviewBySlug(ORG, SITE, slug.split('/'), MAIN_VERSION_ID, { liveBase: 'https://example.test', ...opts });
};
/** The address the preview banner names. */
const bannerPath = (html: string | null) => /<span class="tr-banner__meta">([^<]*) · published · main<\/span>/.exec(html ?? '')?.[1];

describe('preview of term archive pages', () => {
  it('shows the term’s own blocks around the list on its first page only', async () => {
    await setup(37);
    const sport = (await render('news/sport'))!;
    expect(sport).toBeTypeOf('string');
    expect(sport).toMatch(/<title>News: Sport/);
    const above = sport.indexOf('Above the sport list'), below = sport.indexOf('Below the sport list');
    expect(above).toBeGreaterThan(0);
    expect(above).toBeLessThan(sport.indexOf('Story 1'));
    // As published: the list Page's trail, then the term as the current item.
    expect(sport).toMatch(/<li><a href="[^"]*\/news\/">News<\/a><\/li><li><span aria-current="page">Sport<\/span><\/li><\/ol>/);
    expect(below).toBeGreaterThan(sport.indexOf('Story 2'));
    const second = (await render('news/sport/page/2'))!;
    expect(second).toContain('Story 3');
    expect(second).not.toContain('Above the sport list');
    // As published: a numbered page has its own title and no meta description.
    expect(second).toMatch(/<title>News: Sport – Page 2/);
    expect(second).not.toContain('<meta name="description"');
    // Each archive page is its own canonical address, as the build's route pathname.
    expect(sport).toContain('<link rel="canonical" href="https://example.test/news/sport/" />');
    expect(second).toContain('<link rel="canonical" href="https://example.test/news/sport/page/2/" />');
    expect((await render('news/page/2'))!).toContain('<link rel="canonical" href="https://example.test/news/page/2/" />');
    expect(sport).toContain('<meta name="description"');
    expect(await render('news/sport/page/3')).toBeNull();
    const news = (await render('news'))!;
    expect(news).not.toContain('Above the sport list');
    const culture = (await render('news/culture'))!;
    expect(culture).toBeTypeOf('string');
    expect(culture).not.toContain('Above the sport list');
    // A term no Page has is noindex; one with Pages is not.
    expect(culture).toMatch(/<meta name="robots" content="[^"]*noindex/);
    expect(sport).not.toMatch(/<meta name="robots" content="[^"]*noindex/);
  });

  it('names the previewed address in the banner, not the list Page’s', async () => {
    await setup(37);
    expect(bannerPath(await render('news/sport', { showBanner: true }))).toBe('/news/sport/');
    expect(bannerPath(await render('news/sport/page/2', { showBanner: true }))).toBe('/news/sport/page/2/');
    expect(bannerPath(await render('news/page/2', { showBanner: true }))).toBe('/news/page/2/');
    expect(bannerPath(await render('news', { showBanner: true }))).toBe('/news/');
    expect(bannerPath(await render('news/n1', { showBanner: true }))).toBe('/news/n1/');
  });

  it('has no term archive pages before render version 37', async () => {
    await setup(36);
    expect(await render('news/sport')).toBeNull();
  });
});
