// Incident 2026-12-21: an agent's update_page without save left the change in
// the page's draft, and another agent left a title-only page behind. API write
// answers now say both: `working_copy_unsaved` when a write leaves an unsaved
// draft, and `page_looks_empty` when an API create makes a title-only page.

import { beforeEach, describe, expect, it } from 'vitest';
import type { APIRoute } from 'astro';
import { MAIN_VERSION_ID, paths, type Page, type Site, type SiteVersion } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { draftTargetFromPath, withUnsavedWorkingCopyWarnings } from '../../lib/unsaved-warning';
import { pageLooksEmptyWarnings } from '../../lib/page-body-policy';

const ORG = 'orgone';
const SITE = 'mysite';
const root = `http://localhost/api/v1/sites/${SITE}`;
let token = '';

beforeEach(async () => {
  makeTmpFixtures();
  await resetDatastore();
  const { getStore } = await import('../../lib/datastore');
  await getStore().setDoc(paths.site(ORG, SITE), { name: 'My Site', created_at: new Date().toISOString() } satisfies Partial<Site>);
  await getStore().setDoc(paths.version(ORG, SITE, MAIN_VERSION_ID), { name: 'Main', kind: 'main', created_at: new Date().toISOString(), robots_blocked: false } satisfies Partial<SiteVersion>);
  const { createApiKey } = await import('../../lib/api-keys');
  ({ token } = await createApiKey({ orgId: ORG, siteId: SITE, name: 'test', createdBy: 'admin@example.com' }));
});

type Route = Promise<Partial<Record<string, APIRoute>>>;
async function call(route: Route, method: string, url: string, params: Record<string, string>, body?: unknown): Promise<{ status: number; body: Record<string, any> }> {
  const handler = (await route)[method]!;
  const request = new Request(url, { method, headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const response = await handler({ request, params: { siteId: SITE, ...params }, cookies: { get: () => undefined }, locals: {} } as never) as Response;
  return { status: response.status, body: await response.json() };
}

const pageRoute = () => import('../../pages/api/v1/sites/[siteId]/pages/[pageId]');
const pagesRoute = () => import('../../pages/api/v1/sites/[siteId]/pages/index');
const codes = (warnings: unknown): string[] => ((warnings as Array<{ code: string }> | undefined) ?? []).map(warning => warning.code);

async function seedPage(id: string, doc: Partial<Page> = {}): Promise<void> {
  const { getStore } = await import('../../lib/datastore');
  await getStore().setDoc(paths.page(ORG, SITE, id, MAIN_VERSION_ID), { title: 'Home', slug: id, status: 'published', content_mode: 'blocks', blocks: [{ id: 'p', type: 'core/prose', data: { html: '<p>Old <a href="/wrong">link</a></p>' } }], ...doc });
}

describe('working_copy_unsaved', () => {
  it('tells an update without save what is unsaved and how to save it, and stays quiet when the write saved', async () => {
    await seedPage('home');
    const patch = (body: unknown) => call(pageRoute(), 'PATCH', `${root}/pages/home`, { pageId: 'home' }, body);
    const draft = await patch({ blocks: [{ id: 'p', type: 'core/prose', data: { html: '<p>Old link</p>' } }] });
    expect(draft.status).toBe(200);
    expect(draft.body.saved).toBe(false);
    const warning = draft.body.warnings.find((item: { code: string }) => item.code === 'working_copy_unsaved');
    expect(warning).toMatchObject({ target: { kind: 'page', id: 'home' }, save_with: ['save: true', 'commit_working_copy'] });
    expect(warning.message).toContain('(blocks)');
    expect(warning.message).toContain('commit_working_copy');
    expect(warning.message).toContain('Saving does not publish');

    const saved = await patch({ blocks: [{ id: 'p', type: 'core/prose', data: { html: '<p>Old link</p>' } }], save: true });
    expect(saved.body.saved).toBe(true);
    expect(codes(saved.body.warnings)).not.toContain('working_copy_unsaved');

    // Committing the draft answers without it, and saving is never automatic.
    await patch({ title: 'Home page' });
    const { readWorkingCopy } = await import('../../lib/working-copy');
    expect(await readWorkingCopy({ orgId: ORG, siteId: SITE, versionId: MAIN_VERSION_ID }, { kind: 'page', id: 'home' })).not.toBeNull();
    const committed = await call(import('../../pages/api/v1/sites/[siteId]/working-copy/[...target]'), 'POST', `${root}/working-copy/page/home`, { target: 'page/home' }, {});
    expect(committed.status).toBe(200);
    expect(codes(committed.body.warnings)).not.toContain('working_copy_unsaved');
  });

  it('marks unsaved rows of a batch and a staged working-copy write', async () => {
    await seedPage('home');
    await seedPage('about');
    const batch = await call(import('../../pages/api/v1/sites/[siteId]/pages/batch-write'), 'POST', `${root}/pages/batch-write`, {}, [
      { page_id: 'home', patch: { seo_title: 'Home' } },
      { page_id: 'about', patch: { seo_title: 'About' }, save: true },
    ]);
    expect(batch.status).toBe(200);
    expect(codes(batch.body.results[0].warnings)).toContain('working_copy_unsaved');
    expect(batch.body.results[0].warnings.find((item: { code: string }) => item.code === 'working_copy_unsaved').target).toEqual({ kind: 'page', id: 'home' });
    expect(codes(batch.body.results[1].warnings)).not.toContain('working_copy_unsaved');

    const staged = await call(import('../../pages/api/v1/sites/[siteId]/working-copy/[...target]'), 'PUT', `${root}/working-copy/page/about`, { target: 'page/about' }, { fields: { seo_title: 'x' } });
    expect(staged.body).toMatchObject({ ok: true, has_unsaved_changes: true });
    expect(staged.body.warnings).toEqual([expect.objectContaining({ code: 'working_copy_unsaved', target: { kind: 'page', id: 'about' } })]);
  });

  it('reads the write answer: reads, saved writes, dry runs and other answers are left alone', () => {
    const write = { method: 'PATCH', path: '/pages/home/blocks' };
    expect(withUnsavedWorkingCopyWarnings({ has_unsaved_changes: true }, { method: 'GET' })).toEqual({ has_unsaved_changes: true });
    expect(withUnsavedWorkingCopyWarnings({ has_unsaved_changes: true, saved: true }, write)).toEqual({ has_unsaved_changes: true, saved: true });
    expect(withUnsavedWorkingCopyWarnings({ has_unsaved_changes: false }, write)).toEqual({ has_unsaved_changes: false });
    expect(withUnsavedWorkingCopyWarnings({ dry_run: true, has_unsaved_changes: true }, write)).toEqual({ dry_run: true, has_unsaved_changes: true });
    expect(withUnsavedWorkingCopyWarnings({ has_unsaved_changes: true, warnings: [{ code: 'x' }] }, write))
      .toEqual({ has_unsaved_changes: true, warnings: [{ code: 'x' }, expect.objectContaining({ code: 'working_copy_unsaved', target: { kind: 'page', id: 'home' } })] });
    expect(withUnsavedWorkingCopyWarnings({ partial: { id: 'footer', has_unsaved_changes: true } }, { method: 'PUT', path: '/partials/footer' }))
      .toMatchObject({ warnings: [{ code: 'working_copy_unsaved', target: { kind: 'partial', id: 'footer' } }] });
    expect(draftTargetFromPath('/api/v1/sites/s/containers/partial/header/blocks')).toEqual({ kind: 'partial', id: 'header' });
    expect(draftTargetFromPath('/pages/batch-write')).toBeNull();
  });
});

describe('page_looks_empty', () => {
  it('warns an API create that leaves only the title, naming delete_page', async () => {
    const created = await call(pagesRoute(), 'POST', `${root}/pages`, {}, { title: 'Isac' });
    expect(created.status).toBe(201);
    const warning = created.body.warnings.find((item: { code: string }) => item.code === 'page_looks_empty');
    expect(warning).toMatchObject({ page_id: created.body.page.id });
    expect(warning.message).toContain('delete_page');
    expect(warning.message).toContain('update_page');
    // Created pages are saved, so no unsaved-draft warning.
    expect(codes(created.body.warnings)).not.toContain('working_copy_unsaved');
  });

  it('stays quiet for a page with a body, a template or a content type of its own', async () => {
    expect(codes((await call(pagesRoute(), 'POST', `${root}/pages`, {}, { title: 'About', body_html: '<p>Who we are.</p>' })).body.warnings)).not.toContain('page_looks_empty');
    const { getStore } = await import('../../lib/datastore');
    await getStore().setDoc(`${paths.contentTypes(ORG, SITE, MAIN_VERSION_ID)}/news`, { name: 'news', label_singular: 'News post', label_plural: 'News', fields: [], route_template: '/news/{slug}', created_at: '2026-01-01T00:00:00Z' });
    expect(codes((await call(pagesRoute(), 'POST', `${root}/pages`, {}, { title: 'Isac', content_type: 'news' })).body.warnings)).not.toContain('page_looks_empty');
  });

  it('counts only a repeated title heading and empty Text blocks as empty', async () => {
    const ctx = { orgId: ORG, siteId: SITE, versionId: MAIN_VERSION_ID };
    const page = (blocks: Page['blocks'], extra: Partial<Page> = {}) => ({ id: 'isac', title: 'Isac', slug: 'isac', status: 'draft', content_mode: 'blocks', blocks, ...extra }) as Page;
    const heading = { id: 'title', type: 'core/heading', data: { text: 'Isac', level: 'h1' } };
    const empty = { id: 'body', type: 'core/prose', data: { html: '<p>&nbsp;</p>' } };
    expect(codes(await pageLooksEmptyWarnings(ctx, page([heading, empty])))).toEqual(['page_looks_empty']);
    expect(codes(await pageLooksEmptyWarnings(ctx, page([])))).toEqual(['page_looks_empty']);
    expect(await pageLooksEmptyWarnings(ctx, page([heading, { ...empty, data: { html: '<p><img src="/a.jpg" alt="A"></p>' } }]))).toEqual([]);
    expect(await pageLooksEmptyWarnings(ctx, page([heading, { ...empty, data: { html: '<p>Text</p>' } }]))).toEqual([]);
    expect(await pageLooksEmptyWarnings(ctx, page([{ ...heading, data: { text: 'Another heading', level: 'h1' } }]))).toEqual([]);
    expect(await pageLooksEmptyWarnings(ctx, page([heading], { template: 'article' }))).toEqual([]);
  });

  it('is not part of the portal New page answer', async () => {
    const { createPage } = await import('../../lib/page-create');
    const { warnings } = await createPage({ orgId: ORG, siteId: SITE, versionId: MAIN_VERSION_ID }, { title: 'New page' }, 'portal', 'u1');
    expect(codes(warnings)).not.toContain('page_looks_empty');
  });
});
