// Page bodies after the 2026-12-21 incident: new pages are always blocks in
// their template, body_html becomes one Text block, a raw HTML block needs the
// editor's approval (and the site and template must allow it), and an agent is
// told when the body repeats the template's H1 or the template's featured
// image will not show.

import { beforeEach, describe, expect, it } from 'vitest';
import { MAIN_VERSION_ID, paths, TEMPLATE_CONTENT_SLOT_TYPE_ID, type Block, type Page } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { getStore } from '../../lib/datastore';
import { createPage } from '../../lib/page-create';
import { mergeWorkingCopy, readWorkingCopy } from '../../lib/working-copy';
import { applyContentWrite } from '../../lib/content-write';
import { bodyHtmlBlocks, checkNewHtmlBlocks, featuredImageWarnings, newHtmlBlocks } from '../../lib/page-body-policy';

const ctx = { orgId: 'org', siteId: 'site', versionId: MAIN_VERSION_ID };
const templateTitle: Block = { id: 't-title', type: 'template/page_title', data: {} };
const featured: Block = { id: 't-image', type: 'template/page_featured_image', data: {} };
const slot = (allow = false): Block => ({ id: 't-slot', type: TEMPLATE_CONTENT_SLOT_TYPE_ID, data: allow ? { allow_html_block: true } : {} });
const html = (id: string, markup: string, approval?: Block['approval']): Block => ({ id, type: 'core/html', data: { html: markup }, ...(approval ? { approval } : {}) });

async function seedNewsType(options: { allowHtml?: boolean } = {}): Promise<void> {
  await getStore().setDoc(`${paths.pageTemplates('org', 'site', MAIN_VERSION_ID)}/news-tpl`, { name: 'news-tpl', label: 'News', status: 'published', created_at: '2026-01-01T00:00:00Z', blocks: [templateTitle, featured, slot(options.allowHtml)] });
  await getStore().setDoc(`${paths.contentTypes('org', 'site', MAIN_VERSION_ID)}/news`, {
    name: 'news', label_singular: 'News post', label_plural: 'News', route_template: '/news/{slug}', template: 'news-tpl', created_at: '2026-01-01T00:00:00Z',
    fields: [{ name: 'hero', label: 'Hero', type: 'image' }],
  });
}

async function seedPage(id: string, doc: Partial<Page>): Promise<void> {
  await getStore().setDoc(paths.page('org', 'site', id, MAIN_VERSION_ID), { title: id, slug: id, status: 'published', content_mode: 'blocks', blocks: [], ...doc });
}

beforeEach(async () => {
  makeTmpFixtures();
  await resetDatastore();
  await getStore().setDoc(paths.site('org', 'site'), { name: 'Synthetic' });
  await getStore().setDoc(paths.version('org', 'site', MAIN_VERSION_ID), { kind: 'main' });
});

describe('new pages are blocks', () => {
  it('refuses content_mode html and html_content alone, without writing', async () => {
    for (const input of [{ content_mode: 'html' as const }, { html_content: '<h1>News</h1><p>Body</p>' }, { content_mode: 'html' as const, html_content: '<p>x</p>' }]) {
      await expect(createPage(ctx, { title: 'News', ...input }, 'api', 'key')).rejects.toMatchObject({
        status: 400, code: 'html_mode_removed', details: { content_mode: 'blocks', accepted_body_fields: ['blocks', 'body_html'] },
      });
    }
    expect(await getStore().listDocs(paths.pages('org', 'site', MAIN_VERSION_ID))).toHaveLength(0);
  });

  it('puts body_html in the template content area and removes the H1 the template shows (duplicate_h1)', async () => {
    await seedNewsType();
    const { page, warnings } = await createPage(ctx, { title: 'Big news', content_type: 'news', body_html: '<h1>Big news</h1><p>Lead</p><h1>Details</h1>' }, 'api', 'key');
    expect(page.content_mode).toBe('blocks');
    expect(page.html_content).toBeUndefined();
    expect(page.blocks).toEqual([{ id: 'body', type: 'core/prose', data: { html: '<p>Lead</p><h2>Details</h2>' } }]);
    expect(warnings).toContainEqual(expect.objectContaining({ code: 'duplicate_h1', removed: 1, demoted: 1 }));
  });

  it('gives a page without a template its title as H1 when body_html has none', () => {
    expect(bodyHtmlBlocks('<p>x</p>', { title: 'About', templateBlocks: null })).toEqual({
      blocks: [{ id: 'title', type: 'core/heading', data: { text: 'About', level: 'h1' } }, { id: 'body', type: 'core/prose', data: { html: '<p>x</p>' } }],
      warnings: [],
    });
    expect(bodyHtmlBlocks('<h1>Own</h1><p>x</p>', { title: 'About', templateBlocks: null }).blocks).toHaveLength(1);
  });

  it('refuses blocks and body_html together', async () => {
    await expect(createPage(ctx, { title: 'Both', body_html: '<p>x</p>', blocks: [] }, 'api', 'key')).rejects.toMatchObject({ status: 400 });
  });
});

describe('existing HTML pages', () => {
  it('still take html_content edits', async () => {
    await seedPage('legacy', { content_mode: 'html', html_content: '<p>Old</p>' });
    const result = await applyContentWrite(ctx, { kind: 'page', id: 'legacy' }, { html_content: '<p>New</p>' }, { updatedBy: 'api-key:abc', actor: 'api' });
    expect(result).toBeTruthy();
    expect((await readWorkingCopy(ctx, { kind: 'page', id: 'legacy' }))?.fields?.html_content).toBe('<p>New</p>');
  });
});

describe('raw HTML block (core/html)', () => {
  it('treats a block with an existing id or identical HTML as existing and carries its approval', () => {
    const approval = { approved_by: 'Anna', reason: 'Campaign embed' };
    const { tree, added } = newHtmlBlocks(
      [html('a', '<p>edited</p>'), { id: 'cols', type: 'core/columns', data: {}, slots: [[html('b-new-id', '<p>same</p>')]] }, html('c', '<p>new</p>')],
      [[html('a', '<p>old</p>', approval), html('b', '<p>same</p>')]],
    );
    expect(added.map(block => block.id)).toEqual(['c']);
    expect(tree[0].approval).toEqual(approval);
  });

  it('needs approval, stamps it, and names the refused blocks', () => {
    const ok = html('ok', '<p>x</p>', { approved_by: 'Anna', reason: 'Map embed the editor asked for' });
    const missing = html('missing', '<p>y</p>');
    expect(() => checkNewHtmlBlocks([ok, missing], { settings: null, template: null, writer: 'api-key:abc' }))
      .toThrow(expect.objectContaining({ status: 400, code: 'html_block_requires_approval', details: { block_ids: ['missing'] } }));
    checkNewHtmlBlocks([ok], { settings: null, template: null, writer: 'api-key:abc', now: '2026-12-21T10:00:00.000Z' });
    expect(ok.approval).toEqual({ approved_by: 'Anna', reason: 'Map embed the editor asked for', approved_at: '2026-12-21T10:00:00.000Z', recorded_by: 'api-key:abc' });
    // In the portal the signed-in editor is the approver; only the reason is asked.
    const portal = html('p', '<p>z</p>', { reason: 'Embed' } as never);
    checkNewHtmlBlocks([portal], { settings: null, template: null, writer: 'editor@example.com', approver: 'editor@example.com' });
    expect(portal.approval?.approved_by).toBe('editor@example.com');
  });

  it('is refused when the site turned it off, or the template content area does not allow it', () => {
    const block = html('x', '<p>x</p>', { approved_by: 'Anna', reason: 'Why' });
    expect(() => checkNewHtmlBlocks([block], { settings: { allow_html_block: false }, template: null, writer: 'w' }))
      .toThrow(expect.objectContaining({ code: 'html_block_disabled' }));
    expect(() => checkNewHtmlBlocks([block], { settings: null, template: { id: 'news-tpl', blocks: [slot(false)] }, writer: 'w' }))
      .toThrow(expect.objectContaining({ code: 'html_block_not_in_template', details: { block_ids: ['x'], template_id: 'news-tpl' } }));
    expect(() => checkNewHtmlBlocks([block], { settings: null, template: { id: 'news-tpl', blocks: [slot(true)] }, writer: 'w' })).not.toThrow();
  });

  it('applies on create and on draft writes, and never re-checks blocks the page already holds', async () => {
    await expect(createPage(ctx, { title: 'Embed', blocks: [html('h', '<p>x</p>')] }, 'api', 'key'))
      .rejects.toMatchObject({ status: 400, code: 'html_block_requires_approval' });
    const { page } = await createPage(ctx, { title: 'Embed', blocks: [html('h', '<p>x</p>', { approved_by: 'Anna', reason: 'Embed' })] }, 'api', 'api-key:abc');
    expect(page.blocks?.[0].approval).toMatchObject({ approved_by: 'Anna', reason: 'Embed', recorded_by: 'api-key:abc' });

    // A page that already holds an unapproved HTML block (made before this rule) stays editable.
    await seedPage('old', { blocks: [html('legacy', '<p>legacy</p>'), { id: 'p', type: 'core/prose', data: { html: '<p>a</p>' } }] });
    await getStore().setDoc(paths.settings('org', 'site', MAIN_VERSION_ID), { allow_html_block: false });
    await mergeWorkingCopy(ctx, { kind: 'page', id: 'old' }, { blocks: [html('legacy', '<p>legacy</p>'), { id: 'p', type: 'core/prose', data: { html: '<p>b</p>' } }] });
    await expect(mergeWorkingCopy(ctx, { kind: 'page', id: 'old' }, { blocks: [html('legacy', '<p>legacy</p>'), html('another', '<p>new</p>', { approved_by: 'Anna', reason: 'Why' })] }))
      .rejects.toMatchObject({ code: 'html_block_disabled' });
  });

  it('is refused in a record whose template does not make room for it', async () => {
    await seedNewsType();
    await expect(createPage(ctx, { title: 'Post', content_type: 'news', blocks: [html('h', '<p>x</p>', { approved_by: 'Anna', reason: 'Why' })] }, 'api', 'key'))
      .rejects.toMatchObject({ code: 'html_block_not_in_template' });
  });

  it('is allowed in a record whose template content area allows approved HTML blocks', async () => {
    await seedNewsType({ allowHtml: true });
    const { page } = await createPage(ctx, { title: 'Post', content_type: 'news', blocks: [html('h', '<p>x</p>', { approved_by: 'Anna', reason: 'Why' })] }, 'api', 'key');
    expect(page.blocks?.[0].approval?.approved_by).toBe('Anna');
  });
});

describe('featured_image_not_rendered', () => {
  it('warns when the image is in another field than the one the template shows', async () => {
    await seedNewsType();
    const { warnings } = await createPage(ctx, { title: 'Post', content_type: 'news', fields: { hero: 'https://images.example/hero.jpg' } }, 'api', 'key');
    expect(warnings).toContainEqual(expect.objectContaining({ code: 'featured_image_not_rendered', reason: 'other_image_field', field: 'og_image', image_field: 'hero', template_id: 'news-tpl' }));
    const shown = await createPage(ctx, { title: 'Shown', content_type: 'news', og_image: 'https://images.example/og.jpg' }, 'api', 'key');
    expect(shown.warnings ?? []).not.toContainEqual(expect.objectContaining({ code: 'featured_image_not_rendered' }));
  });

  it('warns for an existing HTML page, which skips its template', async () => {
    await seedNewsType();
    const page = { id: 'legacy', title: 'Legacy', slug: 'legacy', status: 'published', content_type: 'news', content_mode: 'html', html_content: '<p>x</p>', og_image: 'https://images.example/og.jpg' } as Page;
    expect(await featuredImageWarnings(ctx, page)).toEqual([expect.objectContaining({ code: 'featured_image_not_rendered', reason: 'html_mode', field: 'og_image', image_field: 'og_image' })]);
  });
});
