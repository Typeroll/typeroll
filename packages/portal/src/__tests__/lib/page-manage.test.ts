// The portal's page actions: change a page's address (with the automatic 301),
// duplicate a page and delete it, plus the publication date. They go through
// the same write paths as the editor Save, the REST API and MCP.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MAIN_VERSION_ID, paths, type Page } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';

const access = vi.hoisted(() => vi.fn());
vi.mock('../../lib/access', () => ({
  requireSiteAccess: access,
  requirePermission: () => ({ ok: true }),
  json: (body: unknown, status = 200) => Response.json(body, { status }),
}));

import { getStore } from '../../lib/datastore';
import { vstore } from '../../lib/version-store';
import { createPage } from '../../lib/page-create';
import { changePageAddress, duplicatePage } from '../../lib/page-manage';
import { pageAddressInfo, slugError } from '../../lib/page-address';
import { mergeWorkingCopy, readWorkingCopy } from '../../lib/working-copy';
import { DEFAULT_CONTENT_TYPE } from '@typeroll/shared';

const ctx = { orgId: 'org', siteId: 'site', versionId: MAIN_VERSION_ID };
const NEWS = { id: 'news', name: 'news', label_singular: 'News post', label_plural: 'News', fields: [{ name: 'lead', label: 'Lead', type: 'text' }], route_template: '/news/{slug}', created_at: '2026-01-01T00:00:00Z' };

beforeEach(async () => {
  makeTmpFixtures();
  await resetDatastore();
  access.mockResolvedValue({ ok: true, value: { session: { email: 'editor@example.com', userId: 'u1' }, site: { id: 'site' }, versionId: MAIN_VERSION_ID, owner_org_id: 'org', design: true } });
  await getStore().setDoc(paths.version('org', 'site', MAIN_VERSION_ID), { name: 'Main', kind: 'main' });
  await getStore().setDoc(`${paths.contentTypes('org', 'site', MAIN_VERSION_ID)}/news`, NEWS);
});

async function seed(id: string, doc: Partial<Page>): Promise<void> {
  await getStore().setDoc(`${paths.pages('org', 'site', MAIN_VERSION_ID)}/${id}`, { title: id, slug: id, status: 'published', content_mode: 'blocks', blocks: [], ...doc });
}

describe('new page content', () => {
  it('starts a block page with an empty Text block instead of literal placeholder text', async () => {
    const { page } = await createPage(ctx, { title: 'Opening hours' }, 'portal', 'u1');
    const body = page.blocks?.find(block => block.type === 'core/prose');
    expect(body?.data).toEqual({ html: '' });
    expect(JSON.stringify(page)).not.toContain('Start writing');
  });

  it('refuses a new whole-page HTML page, saying to send blocks or body_html', async () => {
    await expect(createPage(ctx, { title: 'Opening hours', content_mode: 'html' }, 'portal', 'u1'))
      .rejects.toMatchObject({ status: 400, code: 'html_mode_removed' });
    await expect(createPage(ctx, { title: 'Opening hours', html_content: '<p>Mon-Fri</p>' }, 'portal', 'u1'))
      .rejects.toMatchObject({ status: 400, code: 'html_mode_removed', message: expect.stringContaining('body_html') });
    expect(await vstore.pages('org', 'site', MAIN_VERSION_ID)).toHaveLength(0);
  });

  it('keeps an HTML page only when it copies existing content (site copy)', async () => {
    const source = { id: 'old', title: 'Old', slug: 'old', status: 'published', content_mode: 'html', html_content: '<p>Kept</p>' } as unknown as Page;
    const { page } = await createPage(ctx, { title: 'Old', slug: 'old', content_mode: 'html', html_content: '<p>Kept</p>' }, 'portal', 'u1', source);
    expect(page.content_mode).toBe('html');
    expect(page.html_content).toBe('<p>Kept</p>');
  });
});

describe('page address', () => {
  it('says where an address comes from', () => {
    expect(pageAddressInfo({ id: 'a', title: 'A', slug: 'about', status: 'draft' } as Page, DEFAULT_CONTENT_TYPE)).toEqual({ address: '/about', source: 'slug', pattern: '/{slug}' });
    expect(pageAddressInfo({ id: 'n', title: 'N', slug: 'hello', status: 'draft' } as Page, NEWS as never)).toEqual({ address: '/news/hello', source: 'slug', pattern: '/news/{slug}' });
    expect(pageAddressInfo({ id: 'p', title: 'P', slug: 'team', path: '/about/team', status: 'draft' } as Page, DEFAULT_CONTENT_TYPE).source).toBe('path');
    expect(pageAddressInfo({ id: 'h', title: 'H', slug: '', path: '/', status: 'draft' } as Page, DEFAULT_CONTENT_TYPE).source).toBe('home');
    expect(pageAddressInfo({ id: 'r', title: 'R', slug: 'r', status: 'draft' } as Page, { ...NEWS, route_template: '' } as never).source).toBe('none');
    expect(pageAddressInfo({ id: 'f', title: 'F', slug: 'f', fields: { lead: 'x' }, status: 'draft' } as unknown as Page, { ...NEWS, route_template: '/news/{lead}' } as never).source).toBe('fields');
  });

  it('checks slugs like the server does', () => {
    expect(slugError('nu-oppnar-vi')).toBeNull();
    expect(slugError('')).toBe('Enter a slug.');
    expect(slugError('Nu öppnar vi')).toContain('“nu-oppnar-vi”');
    expect(slugError('a/b')).toContain('without slashes');
    expect(slugError('home')).toContain('homepage');
  });

  it('changes the slug, keeps the content-type prefix and adds a 301 from the old address', async () => {
    await seed('news-hello', { title: 'Hello', slug: 'hello', content_type: 'news', fields: { lead: 'Hi' } });
    const result = await changePageAddress(ctx, 'news-hello', { slug: 'hello-world' }, 'editor@example.com');
    expect(result.address).toBe('/news/hello-world');
    expect(result.auto_redirects).toEqual([{ from_path: '/news/hello', to_path: '/news/hello-world', status_code: 301 }]);
    expect((await vstore.page('org', 'site', MAIN_VERSION_ID, 'news-hello'))?.slug).toBe('hello-world');
    expect(await readWorkingCopy(ctx, { kind: 'page', id: 'news-hello' })).toBeNull();
  });

  it('refuses an address another page holds, naming it', async () => {
    await seed('about', { title: 'About us' });
    await seed('team', { title: 'Team' });
    await expect(changePageAddress(ctx, 'team', { slug: 'about' }, 'e')).rejects.toMatchObject({ status: 409, code: 'slug_in_use', details: { page_id: 'about', path: '/about' } });
    expect((await vstore.page('org', 'site', MAIN_VERSION_ID, 'team'))?.slug).toBe('team');
  });

  it('refuses an invalid slug, the homepage and a page with unsaved changes', async () => {
    await seed('team', {});
    await seed('home', { slug: '', path: '/' });
    await expect(changePageAddress(ctx, 'team', { slug: 'Our Team' }, 'e')).rejects.toMatchObject({ status: 400, code: 'invalid_slug' });
    await expect(changePageAddress(ctx, 'home', { slug: 'start' }, 'e')).rejects.toMatchObject({ status: 400, code: 'homepage_address' });
    await mergeWorkingCopy(ctx, { kind: 'page', id: 'team' }, { title: 'Our team' });
    await expect(changePageAddress(ctx, 'team', { slug: 'people' }, 'e')).rejects.toMatchObject({ status: 409, code: 'unsaved_changes' });
  });

  it('changes an explicit path', async () => {
    await seed('team', { path: '/about/team' });
    const result = await changePageAddress(ctx, 'team', { path: '/about/people' }, 'e');
    expect(result.address).toBe('/about/people');
    await expect(changePageAddress(ctx, 'team', { path: 'about' }, 'e')).rejects.toMatchObject({ status: 400, code: 'invalid_path' });
  });

  it('answers the address route with the slug pattern', async () => {
    await seed('news-hello', { title: 'Hello', slug: 'hello', content_type: 'news' });
    const { GET, POST } = await import('../../pages/api/sites/[siteId]/pages/[pageId]/address');
    const read = await GET({ params: { siteId: 'site', pageId: 'news-hello' }, cookies: {}, locals: {} } as never);
    expect(await read.json()).toMatchObject({ address: '/news/hello', source: 'slug', pattern: '/news/{slug}', slug: 'hello' });
    const request = new Request('http://localhost/x', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ slug: 'Bad Slug' }) });
    const refused = await POST({ request, params: { siteId: 'site', pageId: 'news-hello' }, cookies: {}, locals: {} } as never);
    expect(refused.status).toBe(400);
    expect((await refused.json()).code).toBe('invalid_slug');
  });
});

describe('duplicate page', () => {
  it('copies the body, fields and SEO into a draft under a new title and slug', async () => {
    await seed('news-hello', {
      title: 'Hello', slug: 'hello', content_type: 'news', fields: { lead: 'Hi' }, seo_description: 'Desc', canonical_url: 'https://example.com/x',
      date_published: '2026-01-02T00:00:00.000Z', blocks: [{ id: 'b1', type: 'core/heading', data: { text: 'Body', level: 'h1' } }],
    });
    const { page } = await duplicatePage(ctx, 'news-hello', {}, 'portal', 'u1');
    expect(page).toMatchObject({ title: 'Hello (copy)', slug: 'hello-copy', status: 'draft', content_type: 'news', fields: { lead: 'Hi' }, seo_description: 'Desc' });
    expect(page.blocks?.[0]).toMatchObject({ type: 'core/heading', data: { text: 'Body' } });
    expect(page.canonical_url).toBeUndefined();
    expect(page.date_published).toBeUndefined();
    const again = await duplicatePage(ctx, 'news-hello', {}, 'portal', 'u1');
    expect(again.page.slug).toBe('hello-copy-2');
  });

  it('refuses to copy a record whose address comes from its fields, saying why', async () => {
    await getStore().setDoc(`${paths.contentTypes('org', 'site', MAIN_VERSION_ID)}/event`, { ...NEWS, id: 'event', name: 'event', label_singular: 'Event', route_template: '/events/{lead}' });
    await seed('event-1', { title: 'Launch', content_type: 'event', fields: { lead: 'launch' } });
    await expect(duplicatePage(ctx, 'event-1', {}, 'portal', 'u1')).rejects.toMatchObject({ status: 409, code: 'address_from_fields' });
  });

  it('keeps an explicit path directory and numbers a taken address', async () => {
    await seed('team', { title: 'Team', path: '/about/team' });
    expect((await duplicatePage(ctx, 'team', {}, 'portal', 'u1')).page.path).toBe('/about/team-copy');
    expect((await duplicatePage(ctx, 'team', {}, 'portal', 'u1')).page.path).toBe('/about/team-copy-2');
  });

  it('refuses to duplicate an HTML page, since new pages are built with blocks', async () => {
    await seed('legacy', { title: 'Legacy', content_mode: 'html', html_content: '<p>Old</p>' });
    await expect(duplicatePage(ctx, 'legacy', {}, 'portal', 'u1')).rejects.toMatchObject({ status: 400, code: 'html_mode_removed' });
  });

  it('opens the copy in the editor after a form post', async () => {
    await seed('team', { title: 'Team' });
    const { POST } = await import('../../pages/api/sites/[siteId]/pages/[pageId]/duplicate');
    const request = new Request('http://localhost/x', { method: 'POST', body: new FormData() });
    const redirect = (location: string) => new Response(null, { status: 302, headers: { location } });
    const response = await POST({ request, params: { siteId: 'site', pageId: 'team' }, cookies: {}, locals: {}, redirect } as never);
    expect(response.headers.get('location')).toBe('/app/sites/site/pages/team-copy');
  });
});

describe('page route', () => {
  const route = () => import('../../pages/api/sites/[siteId]/pages/[pageId]');
  const put = async (pageId: string, body: unknown) => (await route()).PUT!({ request: new Request('http://localhost/x', { method: 'PUT', body: JSON.stringify(body) }), params: { siteId: 'site', pageId }, cookies: {}, locals: {} } as never);

  it('dates a page the first time it is published and keeps a set date', async () => {
    await seed('post', { status: 'draft' });
    expect((await put('post', { status: 'published' })).status).toBe(200);
    const dated = (await vstore.page('org', 'site', MAIN_VERSION_ID, 'post'))?.date_published;
    expect(dated).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    await put('post', { status: 'draft' });
    await put('post', { status: 'published' });
    expect((await vstore.page('org', 'site', MAIN_VERSION_ID, 'post'))?.date_published).toBe(dated);
  });

  it('sets, validates and clears the publication date', async () => {
    await seed('post', {});
    expect((await put('post', { date_published: '2026-03-01T00:00:00.000Z' })).status).toBe(200);
    expect((await vstore.page('org', 'site', MAIN_VERSION_ID, 'post'))?.date_published).toBe('2026-03-01T00:00:00.000Z');
    expect((await put('post', { date_published: 'next tuesday' })).status).toBe(400);
    expect((await put('post', { date_published: '' })).status).toBe(200);
    expect((await vstore.page('org', 'site', MAIN_VERSION_ID, 'post'))?.date_published ?? null).toBeNull();
  });

  it('deletes a page with its unsaved draft and answers 404 for a missing page', async () => {
    await seed('old', {});
    await mergeWorkingCopy(ctx, { kind: 'page', id: 'old' }, { title: 'Draft title' });
    const del = (pageId: string) => route().then(module => module.DELETE!({ params: { siteId: 'site', pageId }, cookies: {}, locals: {} } as never));
    const response = await del('old');
    expect(response.status).toBe(200);
    expect(await vstore.page('org', 'site', MAIN_VERSION_ID, 'old')).toBeNull();
    expect(await readWorkingCopy(ctx, { kind: 'page', id: 'old' })).toBeNull();
    expect((await del('old')).status).toBe(404);
  });
});

describe('agent writes (REST, MCP, chat)', () => {
  it('refuses a slug or path another page holds', async () => {
    const { applyContentWrite } = await import('../../lib/content-write');
    await seed('a', { title: 'A', slug: 'taken' });
    await seed('b', { title: 'B', slug: 'free' });
    await expect(applyContentWrite(ctx, { kind: 'page', id: 'b' }, { slug: 'taken' }, { updatedBy: 'u1' }))
      .rejects.toMatchObject({ status: 409, code: 'slug_in_use', details: { page_id: 'a', path: '/taken' } });
    await expect(applyContentWrite(ctx, { kind: 'page', id: 'b' }, { path: '/taken' }, { updatedBy: 'u1' }))
      .rejects.toMatchObject({ status: 409, code: 'path_in_use' });
    // Its own address, or a free one, is fine.
    await expect(applyContentWrite(ctx, { kind: 'page', id: 'b' }, { slug: 'free' }, { updatedBy: 'u1' })).resolves.toBeDefined();
    await expect(applyContentWrite(ctx, { kind: 'page', id: 'b' }, { slug: 'other' }, { updatedBy: 'u1' })).resolves.toBeDefined();
  });

  it('dates a page the first time it is published, and keeps a set date', async () => {
    const { applyContentWrite } = await import('../../lib/content-write');
    await seed('draft', { title: 'Draft', status: 'draft' });
    const result = await applyContentWrite(ctx, { kind: 'page', id: 'draft' }, { status: 'published' }, { updatedBy: 'u1' });
    const page = await getStore().getDoc<Page>(`${paths.pages('org', 'site', MAIN_VERSION_ID)}/draft`);
    expect(page?.date_published).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(result.applied_immediately).toContain('date_published');
    await seed('dated', { title: 'Dated', status: 'draft', date_published: '2020-01-01T00:00:00.000Z' });
    await applyContentWrite(ctx, { kind: 'page', id: 'dated' }, { status: 'published' }, { updatedBy: 'u1' });
    expect((await getStore().getDoc<Page>(`${paths.pages('org', 'site', MAIN_VERSION_ID)}/dated`))?.date_published).toBe('2020-01-01T00:00:00.000Z');
  });
});
