// A preview that shows drafts in lists shows draft backlinks too, as it shows
// draft Pages in a list of Pages.
import { describe, it, expect, beforeEach } from 'vitest';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { MAIN_VERSION_ID, paths, type Page, type Site, type SiteVersion } from '@typeroll/shared';

const ORG = 'orgone';
const SITE = 'mysite';

describe('backlinks in a preview with drafts in lists', () => {
  beforeEach(async () => {
    makeTmpFixtures();
    await resetDatastore();
    const store = (await import('../../lib/datastore')).getStore();
    const now = new Date().toISOString();
    await store.setDoc(paths.site(ORG, SITE), { name: 'My Site', created_at: now } satisfies Partial<Site>);
    await store.setDoc(paths.version(ORG, SITE, MAIN_VERSION_ID), { name: 'Main', kind: 'main', created_at: now, robots_blocked: false } satisfies Partial<SiteVersion>);
    await store.setDoc(paths.contentType(ORG, SITE, 'companies', MAIN_VERSION_ID), { name: 'companies', label_singular: 'Company', label_plural: 'Companies', fields: [], route_template: '/companies/{slug}', created_at: now });
    await store.setDoc(paths.contentType(ORG, SITE, 'articles', MAIN_VERSION_ID), { name: 'articles', label_singular: 'Article', label_plural: 'Articles',
      fields: [{ name: 'company', label: 'Company', type: 'page_ref', ref_content_type: 'companies' }], route_template: '/articles/{slug}', created_at: now });
    const page = (id: string, over: Partial<Page>) => store.setDoc(`${paths.pages(ORG, SITE, MAIN_VERSION_ID)}/${id}`, {
      title: id, slug: id, status: 'published', content_mode: 'blocks', html_content: '', blocks: [], ...over } satisfies Partial<Page>);
    await page('acme', { content_type: 'companies', blocks: [{ id: 'list', type: 'core/repeater', data: {
      source_type: 'backlinks', content_type: 'articles', item_block: 'core/post_card' } }] });
    await page('Published-article', { slug: 'published-article', content_type: 'articles', fields: { company: 'acme' } });
    await page('Draft-article', { slug: 'draft-article', content_type: 'articles', status: 'draft', fields: { company: 'acme' } });
  });

  it('lists draft backlinks only when the preview shows drafts in lists', async () => {
    const { renderPreview } = await import('../../lib/render-preview');
    const plain = (await renderPreview(ORG, SITE, 'acme', MAIN_VERSION_ID, {}))!;
    expect(plain).toContain('Published-article');
    expect(plain).not.toContain('Draft-article');
    const drafts = (await renderPreview(ORG, SITE, 'acme', MAIN_VERSION_ID, { draftsInLists: true }))!;
    expect(drafts).toContain('Published-article');
    expect(drafts).toContain('Draft-article');
  });
});
