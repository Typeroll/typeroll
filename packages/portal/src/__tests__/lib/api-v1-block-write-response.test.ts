// Compact answers for single-block writes.
//
// add_block, update_block and duplicate_block answered with the container's
// whole block tree, 68 kB for one add_block on an article page. With
// `response: "summary"` they answer with the changed block, where it sits and
// whether the container has unsaved changes. "tree" stays the HTTP default
// and carries the same fields beside the tree.

import { describe, it, expect, beforeEach } from 'vitest';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { MAIN_VERSION_ID, paths, type Block, type Page, type Site, type SiteVersion } from '@typeroll/shared';
import type { APIRoute } from 'astro';

const ORG = 'orgone';
const SITE = 'mysite';

async function store() {
  return (await import('../../lib/datastore')).getStore();
}

async function setup(): Promise<string> {
  makeTmpFixtures();
  await resetDatastore();
  const s = await store();
  await s.setDoc(paths.site(ORG, SITE), { name: 'My Site', created_at: new Date().toISOString() } satisfies Partial<Site>);
  await s.setDoc(paths.version(ORG, SITE, MAIN_VERSION_ID), {
    name: 'Main', kind: 'main', created_at: new Date().toISOString(), robots_blocked: false,
  } satisfies Partial<SiteVersion>);
  const { createApiKey } = await import('../../lib/api-keys');
  return (await createApiKey({ orgId: ORG, siteId: SITE, name: 'test', createdBy: 'admin@example.com' })).token;
}

const heading = (id: string, text = id): Block => ({ id, type: 'core/heading', data: { text, level: 'h2' } });
const article = (): Block[] => [
  ...Array.from({ length: 40 }, (_, index) => ({ id: `p${index}`, type: 'core/prose', data: { html: `<p>${'Paragraph text. '.repeat(20)}${index}</p>` } })),
  { id: 'cols', type: 'core/columns', data: {}, slots: [[heading('left')], [heading('right-1'), heading('right-2')]] },
  { id: 'sec', type: 'core/section', data: {}, children: [heading('inner')] },
];

async function seedPage(blocks: Block[]): Promise<void> {
  await (await store()).setDoc(`${paths.pages(ORG, SITE, MAIN_VERSION_ID)}/home`, {
    title: 'home', slug: 'home', status: 'published', content_mode: 'blocks', blocks, html_content: '',
  } satisfies Partial<Page>);
}

type Method = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
async function call(route: Promise<Partial<Record<Method, APIRoute>>>, method: Method, url: string, params: Record<string, string>, token: string, body?: unknown) {
  const handler = (await route)[method]!;
  const request = new Request(url, {
    method,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const res = await (handler({ request, params, cookies: { get: () => undefined } as any, locals: {} as any } as any) as Promise<Response>);
  const text = await res.text();
  return { status: res.status, size: text.length, body: JSON.parse(text) as Record<string, any> };
}

const pageRoute = () => import('../../pages/api/v1/sites/[siteId]/pages/[pageId]/blocks/index');
const pageDuplicate = () => import('../../pages/api/v1/sites/[siteId]/pages/[pageId]/blocks/duplicate');
const pageResponsive = () => import('../../pages/api/v1/sites/[siteId]/pages/[pageId]/blocks/responsive');
const containerRoute = () => import('../../pages/api/v1/sites/[siteId]/containers/[kind]/[id]/blocks/index');
const containerDuplicate = () => import('../../pages/api/v1/sites/[siteId]/containers/[kind]/[id]/blocks/duplicate');
const containerResponsive = () => import('../../pages/api/v1/sites/[siteId]/containers/[kind]/[id]/blocks/responsive');
const pageUrl = `http://localhost/api/v1/sites/${SITE}/pages/home/blocks`;
const pageParams = { siteId: SITE, pageId: 'home' };
// A block write leaves an unsaved draft and says how to save it (lib/unsaved-warning.ts).
const unsaved = (kind: string, id: string) => expect.objectContaining({ code: 'working_copy_unsaved', target: { kind, id }, save_with: ['save: true', 'commit_working_copy'] });
const UNSAVED_HOME = unsaved('page', 'home');
const containerUrl = (kind: string, id: string, suffix = '') => `http://localhost/api/v1/sites/${SITE}/containers/${kind}/${id}/blocks${suffix}`;
const containerParams = (kind: string, id: string) => ({ siteId: SITE, kind, id });

describe('page block writes', () => {
  beforeEach(async () => { await resetDatastore(); });

  it('add_block keeps the tree by default and answers compactly on request', async () => {
    const token = await setup();
    await seedPage(article());
    const tree = await call(pageRoute(), 'POST', pageUrl, pageParams, token, { block: heading('a') });
    expect(tree.status).toBe(200);
    expect(tree.body.blocks).toHaveLength(43);
    expect(tree.body).toMatchObject({ added_id: 'a', block: heading('a'), parent_id: null, slot_index: null, position: 42, has_unsaved_changes: true });

    const summary = await call(pageRoute(), 'POST', pageUrl, pageParams, token, {
      block: { type: 'core/heading', data: { text: 'Right 3', level: 'h3' } }, parent_id: 'cols', slot_index: 1, position: 1, response: 'summary',
    });
    expect(summary.status).toBe(200);
    expect(summary.body).toEqual({
      added_id: expect.stringMatching(/^blk_/),
      block: { id: summary.body.added_id, type: 'core/heading', data: { text: 'Right 3', level: 'h3' } },
      parent_id: 'cols', slot_index: 1, position: 1, has_unsaved_changes: true, warnings: [UNSAVED_HOME],
    });
    expect(summary.size * 20).toBeLessThan(tree.size);
  });

  it('accepts the mode as a query parameter and rejects an unknown mode', async () => {
    const token = await setup();
    await seedPage(article());
    const viaQuery = await call(pageRoute(), 'PATCH', `${pageUrl}?response=summary`, pageParams, token, { block_id: 'inner', data: { text: 'Inner 2' } });
    expect(viaQuery.body).toEqual({
      block: { id: 'inner', type: 'core/heading', data: { text: 'Inner 2', level: 'h2', anchor_id: 'inner' } },
      parent_id: 'sec', slot_index: null, position: 0, has_unsaved_changes: true, warnings: [UNSAVED_HOME],
    });
    // The body wins over the query.
    expect((await call(pageRoute(), 'PATCH', `${pageUrl}?response=summary`, pageParams, token, { block_id: 'inner', data: { text: 'x' }, response: 'tree' })).body.blocks).toBeDefined();
    const bad = await call(pageRoute(), 'PATCH', pageUrl, pageParams, token, { block_id: 'inner', data: { text: 'x' }, response: 'compact' });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toContain('response must be "summary" or "tree"');
  });

  it('update_block carries its warnings in the summary', async () => {
    const token = await setup();
    await seedPage(article());
    const res = await call(pageRoute(), 'PATCH', pageUrl, pageParams, token, { block_id: 'left', style_overrides: { class: 'x' }, response: 'summary' });
    expect(res.body).toMatchObject({ parent_id: 'cols', slot_index: 0, position: 0, warnings: [expect.objectContaining({ code: 'unknown_style_override' }), UNSAVED_HOME] });
  });

  it('update_block warns about block CSS declarations outside any rule', async () => {
    const token = await setup();
    await seedPage(article());
    const res = await call(pageRoute(), 'PATCH', pageUrl, pageParams, token, { block_id: 'left', style_overrides: { custom_css: 'color: red; padding: 4px' }, response: 'summary' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ warnings: [expect.objectContaining({ code: 'custom_css_outside_rule', block_id: 'left', path: 'left.style_overrides.custom_css' }), UNSAVED_HOME] });
  });

  it('move_block and remove_block answer with the location', async () => {
    const token = await setup();
    await seedPage(article());
    const moved = await call(pageRoute(), 'PUT', pageUrl, pageParams, token, { block_id: 'left', target_parent_id: 'sec', target_position: 0, response: 'summary' });
    expect(moved.body).toMatchObject({ block: { id: 'left' }, parent_id: 'sec', slot_index: null, position: 0, has_unsaved_changes: true });
    const removed = await call(pageRoute(), 'DELETE', `${pageUrl}?block_id=right-2&response=summary`, pageParams, token);
    expect(removed.body).toEqual({ removed_id: 'right-2', parent_id: 'cols', slot_index: 1, position: 1, has_unsaved_changes: true, warnings: [UNSAVED_HOME] });
    expect((await call(pageRoute(), 'DELETE', `${pageUrl}?block_id=p0`, pageParams, token)).body.blocks).toHaveLength(41);
  });

  it('has_unsaved_changes is false once the draft matches the saved page again', async () => {
    const token = await setup();
    await seedPage([heading('a')]);
    const added = await call(pageRoute(), 'POST', pageUrl, pageParams, token, { block: heading('b'), response: 'summary' });
    expect(added.body.has_unsaved_changes).toBe(true);
    const removed = await call(pageRoute(), 'DELETE', `${pageUrl}?block_id=b&response=summary`, pageParams, token);
    expect(removed.body).toEqual({ removed_id: 'b', parent_id: null, slot_index: null, position: 1, has_unsaved_changes: false });
  });

  it('duplicate_block and set_block_responsive answer compactly', async () => {
    const token = await setup();
    await seedPage(article());
    const copy = await call(pageDuplicate(), 'POST', `${pageUrl}/duplicate`, pageParams, token, { block_id: 'right-1', response: 'summary' });
    expect(copy.body).toMatchObject({ duplicate_id: expect.stringMatching(/^blk_/), parent_id: 'cols', slot_index: 1, position: 1, has_unsaved_changes: true });
    expect(copy.body.block).toMatchObject({ id: copy.body.duplicate_id, type: 'core/heading', data: { text: 'right-1' } });
    expect(copy.body).not.toHaveProperty('blocks');
    expect((await call(pageDuplicate(), 'POST', `${pageUrl}/duplicate`, pageParams, token, { block_id: 'p1' })).body.blocks).toHaveLength(43);

    const responsive = await call(pageResponsive(), 'POST', `${pageUrl}/responsive`, pageParams, token, { block_id: 'inner', field: 'font_size_px', value: { mobile: 20, desktop: 32 }, response: 'summary' });
    expect(responsive.body).toMatchObject({ block: { id: 'inner', data: { font_size_px: { mobile: 20, desktop: 32 } } }, parent_id: 'sec', position: 0 });
    const unknown = await call(pageResponsive(), 'POST', `${pageUrl}/responsive`, pageParams, token, { block_id: 'inner', field: 'font_sise_px', value: 20 });
    expect(unknown.status).toBe(400);
    expect(unknown.body.unknown_fields[0].suggestions).toContain('font_size_px');
  });
});

describe('container block writes', () => {
  beforeEach(async () => { await resetDatastore(); });

  it('a template has no working copy, so it never has unsaved changes', async () => {
    const token = await setup();
    await (await store()).setDoc(paths.pageTemplate(ORG, SITE, 'post', MAIN_VERSION_ID), { name: 'post', label: 'Post', status: 'published', created_at: '', blocks: [heading('t')] });
    const added = await call(containerRoute(), 'POST', containerUrl('template', 'post'), containerParams('template', 'post'), token, { block: heading('u'), position: 0, response: 'summary' });
    expect(added.body).toMatchObject({ added_id: 'u', parent_id: null, slot_index: null, position: 0, has_unsaved_changes: false });
    const copy = await call(containerDuplicate(), 'POST', containerUrl('template', 'post', '/duplicate'), containerParams('template', 'post'), token, { block_id: 't', response: 'summary' });
    expect(copy.body).toMatchObject({ parent_id: null, position: 2, has_unsaved_changes: false });
    const removed = await call(containerRoute(), 'DELETE', `${containerUrl('template', 'post')}?block_id=u&response=summary`, containerParams('template', 'post'), token);
    expect(removed.body).toEqual({ removed_id: 'u', parent_id: null, slot_index: null, position: 0, has_unsaved_changes: false });
  });

  it('a partial reports its working copy', async () => {
    const token = await setup();
    await (await store()).setDoc(paths.partial(ORG, SITE, 'header', MAIN_VERSION_ID), { name: 'Header', kind: 'header', status: 'published', content_mode: 'blocks', blocks: [heading('logo')] });
    const updated = await call(containerRoute(), 'PATCH', containerUrl('partial', 'header'), containerParams('partial', 'header'), token, { block_id: 'logo', data: { text: 'Logo' }, response: 'summary' });
    expect(updated.body).toEqual({ block: { id: 'logo', type: 'core/heading', data: { text: 'Logo', level: 'h2' } }, parent_id: null, slot_index: null, position: 0, has_unsaved_changes: true, warnings: [unsaved('partial', 'header')] });
    const moved = await call(containerRoute(), 'PUT', containerUrl('partial', 'header'), containerParams('partial', 'header'), token, { block_id: 'logo', target_position: 0, response: 'summary' });
    expect(moved.body).toMatchObject({ position: 0, has_unsaved_changes: true });
    const responsive = await call(containerResponsive(), 'POST', containerUrl('partial', 'header', '/responsive'), containerParams('partial', 'header'), token, { block_id: 'logo', field: 'font_size_px', value: 24, response: 'summary' });
    expect(responsive.body).toMatchObject({ block: { id: 'logo', data: { font_size_px: 24 } }, has_unsaved_changes: true });
    // Undoing the edit brings the draft back to the saved header.
    const reverted = await call(containerRoute(), 'PATCH', containerUrl('partial', 'header'), containerParams('partial', 'header'), token, { block_id: 'logo', data: { text: 'logo', font_size_px: null }, response: 'summary' });
    expect(reverted.body.has_unsaved_changes).toBe(false);
  });
});

// Moveria (Core 0.3.27): the REST reference showed `target` as a body key of
// /pages/{id}/blocks and `patch` as a body key of PATCH /partials/{id}, and a
// PATCH answer without `response` lacked the block and has_unsaved_changes.
// Over REST a partial or PageTemplate is addressed by the containers path.
describe('one block in a partial or template over REST', () => {
  beforeEach(async () => { await resetDatastore(); });

  const footer = (): Block[] => [
    { id: 'links', type: 'core/section', data: {}, children: [heading('about', 'About'), heading('contact', 'Contact')] },
    heading('legal', 'Legal'),
  ];
  const partialRoute = () => import('../../pages/api/v1/sites/[siteId]/partials/[partialId]');

  it('PATCH /containers/partial/footer/blocks changes one block and answers with it', async () => {
    const token = await setup();
    await (await store()).setDoc(paths.partial(ORG, SITE, 'footer', MAIN_VERSION_ID), { name: 'Footer', kind: 'footer', status: 'published', content_mode: 'blocks', blocks: footer() });
    const res = await call(containerRoute(), 'PATCH', containerUrl('partial', 'footer'), containerParams('partial', 'footer'), token, { block_id: 'contact', data: { text: 'Contact us' } });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      block: { id: 'contact', type: 'core/heading', data: { text: 'Contact us', level: 'h2' } },
      parent_id: 'links', slot_index: null, position: 1, has_unsaved_changes: true,
    });
    // The rest of the footer is untouched.
    const expected = footer();
    expected[0]!.children![1]!.data.text = 'Contact us';
    expected[0]!.children![1]!.data.anchor_id = 'contact';
    expect(res.body.blocks).toEqual(expected);
    // The change is in the partial's draft; the saved footer is unchanged until it is saved.
    const read = await call(containerRoute(), 'GET', containerUrl('partial', 'footer'), containerParams('partial', 'footer'), token);
    expect(read.body.blocks).toEqual(expected);
    const saved = await (await store()).getDoc<{ blocks: Block[] }>(paths.partial(ORG, SITE, 'footer', MAIN_VERSION_ID));
    expect(saved?.blocks).toEqual(footer());

    const added = await call(containerRoute(), 'POST', containerUrl('partial', 'footer'), containerParams('partial', 'footer'), token, { block: heading('press', 'Press'), parent_id: 'links', response: 'summary' });
    expect(added.body).toMatchObject({ added_id: 'press', parent_id: 'links', position: 2, has_unsaved_changes: true });
  });

  it('PATCH /containers/template/{id}/blocks changes one block of a PageTemplate', async () => {
    const token = await setup();
    await (await store()).setDoc(paths.pageTemplate(ORG, SITE, 'post', MAIN_VERSION_ID), { name: 'post', label: 'Post', status: 'published', created_at: '', blocks: [heading('t', 'Title')] });
    const res = await call(containerRoute(), 'PATCH', containerUrl('template', 'post'), containerParams('template', 'post'), token, { block_id: 't', data: { text: 'Post title' } });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ block: { id: 't', data: { text: 'Post title' } }, position: 0, has_unsaved_changes: false });
    const saved = await (await store()).getDoc<{ blocks: Block[] }>(paths.pageTemplate(ORG, SITE, 'post', MAIN_VERSION_ID));
    expect(saved?.blocks[0]!.data.text).toBe('Post title');
  });

  it('a target sent to /pages/{id}/blocks is refused with the containers address', async () => {
    const token = await setup();
    await seedPage([heading('a')]);
    const patch = await call(pageRoute(), 'PATCH', pageUrl, pageParams, token, { target: { kind: 'partial', id: 'footer' }, block_id: 'contact', data: { text: 'x' } });
    expect(patch.status).toBe(400);
    expect(patch.body.error).toContain(`/api/v1/sites/${SITE}/containers/partial/footer/blocks`);
    const add = await call(pageRoute(), 'POST', pageUrl, pageParams, token, { target: { kind: 'template', id: 'post' }, block: heading('b') });
    expect(add.body.error).toContain('/containers/template/post/blocks');
    const read = await call(pageRoute(), 'GET', `${pageUrl}?target[kind]=partial&target[id]=footer`, pageParams, token);
    expect(read.status).toBe(400);
    expect(read.body.error).toContain('/containers/partial/footer/blocks');
    const remove = await call(pageRoute(), 'DELETE', `${pageUrl}?block_id=a&target=footer`, pageParams, token);
    expect(remove.body.error).toContain('/containers/{kind}/{id}/blocks');
    const copy = await call(pageDuplicate(), 'POST', `${pageUrl}/duplicate`, pageParams, token, { target: { kind: 'partial', id: 'footer' }, block_id: 'a' });
    expect(copy.body.error).toContain('/containers/partial/footer/blocks/duplicate');
    // Nothing was written to the page.
    expect((await call(pageRoute(), 'GET', pageUrl, pageParams, token)).body.blocks).toEqual([heading('a')]);
  });

  it('PATCH /partials/{id} takes its fields at the top level and explains a patch wrapper', async () => {
    const token = await setup();
    await (await store()).setDoc(paths.partial(ORG, SITE, 'footer', MAIN_VERSION_ID), { name: 'Footer', kind: 'footer', status: 'published', content_mode: 'blocks', blocks: footer() });
    const params = { siteId: SITE, partialId: 'footer' };
    const url = `http://localhost/api/v1/sites/${SITE}/partials/footer`;
    const wrapped = await call(partialRoute(), 'PATCH', url, params, token, { patch: { blocks: [heading('only')] }, save: true });
    expect(wrapped.status).toBe(400);
    expect(wrapped.body.error).toContain('top level of the body, not inside "patch"');
    expect(wrapped.body.error).toContain('"blocks"');
    const flat = await call(partialRoute(), 'PATCH', url, params, token, { name: 'Site footer', save: true });
    expect(flat.status).toBe(200);
    const saved = await (await store()).getDoc<{ name: string; blocks: Block[] }>(paths.partial(ORG, SITE, 'footer', MAIN_VERSION_ID));
    expect(saved).toMatchObject({ name: 'Site footer', blocks: footer() });
  });
});
