// The preview serves the numbered pages of a paginated list (/<page>/page/N/)
// as the build generates them: a list in the page, and from render version
// 37 a list inside a composed block type. A page the build would not
// generate is not found.

import { describe, it, expect } from 'vitest';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { MAIN_VERSION_ID, paths } from '@typeroll/shared';
import type { Block, ContentType, Site, SiteVersion } from '@typeroll/shared';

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
  await store.setDoc(paths.settings(ORG, SITE), { render_version: renderVersion });
  await store.setDoc(paths.contentType(ORG, SITE, 'news'), { name: 'news', label_singular: 'News', label_plural: 'News', route_template: '/news/{slug}', fields: [], created_at: now } satisfies Partial<ContentType>);
  for (let i = 1; i <= 5; i++) {
    await store.setDoc(paths.page(ORG, SITE, `n${i}`, MAIN_VERSION_ID), {
      content_type: 'news', title: `Story ${i}`, slug: `n${i}`, content_mode: 'blocks', blocks: [], status: 'published',
      date_published: `2026-01-0${i}`, created_at: now, updated_at: now,
    });
  }
  // A custom block type whose composition holds the paginated list, per page from a prop.
  await store.setDoc(paths.blockType(ORG, SITE, 'news_list', MAIN_VERSION_ID), {
    id: 'news_list', name: 'news_list', label: 'News list', category: 'custom', container: false, origin: 'user', created_at: now,
    schema: [{ name: 'per_page', type: 'number', label: 'Per page', default: 2 }, { name: 'show', type: 'boolean', label: 'Show', default: true }],
    composition: [{ id: 'if', type: 'core/show_if', data: { condition: '{{props.show}}' }, children: [
      { id: 'list', type: 'core/repeater', data: { source_type: 'pages', content_type: 'news', item_block: 'core/post_card', sort_by: 'date_published', sort_order: 'asc', paginate: '{{props.per_page}}' } },
    ] }],
  });
  const page = (id: string, slug: string, blocks: Block[]) => store.setDoc(paths.page(ORG, SITE, id, MAIN_VERSION_ID), {
    title: id, slug, content_mode: 'blocks', status: 'published', blocks, created_at: now, updated_at: now,
  });
  await page('archive', 'archive', [{ id: 'b1', type: 'news_list', data: {} }]);
  await page('hidden', 'hidden', [{ id: 'b1', type: 'news_list', data: { show: false } }]);
  await page('direct', 'direct', [{ id: 'b1', type: 'core/repeater', data: { source_type: 'pages', content_type: 'news', item_block: 'core/post_card', sort_by: 'date_published', sort_order: 'asc', paginate: 4 } }]);
}

const render = async (slug: string) => {
  const { renderPreviewBySlug } = await import('../../lib/render-preview');
  return renderPreviewBySlug(ORG, SITE, slug.split('/'), MAIN_VERSION_ID, {});
};

describe('preview of numbered pages', () => {
  it('serves the pages of a list inside a composed block type on render version 37', async () => {
    await setup(37);
    const second = await render('archive/page/2');
    expect(second).toBeTypeOf('string');
    expect(second).toContain('Story 3');
    expect(second).toContain('Story 4');
    expect(second).not.toContain('Story 1<');
    expect(second).toContain('data-page-number="2"');
    expect(await render('archive/page/3')).toContain('Story 5');
    // Five records, two per page: no fourth page, and no page 1 under /page/.
    expect(await render('archive/page/4')).toBeNull();
    expect(await render('archive/page/1')).toBeNull();
    // A list its show-if hides has no numbered pages.
    expect(await render('hidden/page/2')).toBeNull();
  });

  it('serves a list in the page on any render version, and no composed list before 37', async () => {
    await setup(36);
    expect(await render('direct/page/2')).toContain('Story 5');
    expect(await render('direct/page/3')).toBeNull();
    expect(await render('archive/page/2')).toBeNull();
    expect(await render('archive')).toContain('Story 1');
  });
});
