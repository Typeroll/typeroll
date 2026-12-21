import { beforeEach, describe, expect, it } from 'vitest';
import { MAIN_VERSION_ID, paths, type ContentType, type Page } from '@typeroll/shared';
import type { APIRoute } from 'astro';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { emptyFieldNotices, emptyFieldsWarnings, requiredFieldsRefusal } from '../../lib/required-fields';

const ORG = 'orgone', SITE = 'mysite';
const news = { id: 'news', name: 'news', label_singular: 'Nyhet', label_plural: 'Nyheter', fields: [
  { name: 'category', label: 'Kategori', type: 'select', required: true, options: ['Herr', 'Akademi'], writable_by: ['portal', 'agent', 'import'] },
  { name: 'byline', label: 'Byline', type: 'text', recommended: true },
  { name: 'show', label: 'Visa', type: 'boolean', required: true, writable_by: ['portal', 'agent', 'import'] },
  { name: 'answer', label: 'Svar', type: 'text', required: true, writable_by: ['owner'] },
] } as unknown as ContentType;
const complete = { category: 'Herr', show: true, byline: 'Red.' };

describe('empty required and recommended fields', () => {
  it('names the fields and their choices for an agent, required first', () => {
    const warnings = emptyFieldsWarnings(news, { fields: { category: ' ', show: false } });
    expect(warnings).toMatchObject([
      { code: 'required_fields_empty', fields: [{ name: 'category', label: 'Kategori', type: 'select', options: ['Herr', 'Akademi'] }] },
      { code: 'recommended_fields_empty', fields: [{ name: 'byline' }] },
    ]);
    expect(warnings[0]!.message).toContain('"Kategori" (fields.category): Herr, Akademi');
  });
  it('is silent about what only the owner may write', () => {
    expect(emptyFieldsWarnings(news, { fields: complete })).toEqual([]);
    expect(emptyFieldsWarnings({ ...news, fields: [] }, {})).toEqual([]);
  });
  it('tells a person in the editor', () => {
    expect(emptyFieldNotices(news, { fields: { show: true } })).toEqual([
      'Kategori is empty. It is required before the page can be published. Fill it in under Details.',
      'Byline is empty. Fill it in under Details if it applies.',
    ]);
  });
  it('reads a default as the value', () => {
    const type = { ...news, fields: [{ name: 'kind', label: 'Kind', type: 'text', required: true, default: 'news' }] } as unknown as ContentType;
    expect(requiredFieldsRefusal(type, { status: 'published' }, null)).toBeNull();
    expect(requiredFieldsRefusal(type, { status: 'published', fields: { kind: '' } }, null)).not.toBeNull();
  });
});

describe('a page visitors can reach', () => {
  const incomplete = { show: true };
  it.each([['published', {}], ['unlisted', {}], ['draft', { publish_at: '2030-01-01T00:00:00Z' }]] as const)('is refused without a required value (%s)', (status, extra) => {
    expect(requiredFieldsRefusal(news, { status, ...extra, fields: incomplete }, { status: 'draft', fields: incomplete })).toMatchObject({ code: 'required_fields_empty', details: { fields: [{ name: 'category' }] } });
    expect(requiredFieldsRefusal(news, { status, ...extra, fields: complete }, null)).toBeNull();
  });
  it('may lack it as a draft, or when it was already live without it', () => {
    expect(requiredFieldsRefusal(news, { status: 'draft', fields: {} }, null)).toBeNull();
    expect(requiredFieldsRefusal(news, { status: 'published', fields: incomplete }, { status: 'published', fields: incomplete })).toBeNull();
    expect(requiredFieldsRefusal(news, { status: 'published', fields: incomplete }, { status: 'published', fields: complete })).not.toBeNull();
  });
  it('is checked inside list rows, where only a new gap is refused', () => {
    const team = { ...news, fields: [{ name: 'staff', label: 'Staff', type: 'array', fields: [{ name: 'name', label: 'Name', type: 'text', required: true }] }] } as unknown as ContentType;
    const page = (...names: string[]) => ({ status: 'published', fields: { staff: names.map(name => ({ name })) } }) as unknown as Page;
    expect(requiredFieldsRefusal(team, page('A', ''), page('A'))).toMatchObject({ details: { fields: [{ name: 'staff.name', label: 'Staff: Name' }] } });
    expect(requiredFieldsRefusal(team, page('', 'B'), page('A', ''))).toBeNull();
    expect(requiredFieldsRefusal(team, page('', ''), page('A', ''))).not.toBeNull();
  });
});

describe('page writes through the API', () => {
  let token: string;
  beforeEach(async () => {
    makeTmpFixtures();
    await resetDatastore();
    const store = (await import('../../lib/datastore')).getStore();
    await store.setDoc(paths.site(ORG, SITE), { name: 'My Site', created_at: new Date().toISOString() });
    await store.setDoc(paths.version(ORG, SITE, MAIN_VERSION_ID), { name: 'Main', kind: 'main', created_at: new Date().toISOString(), robots_blocked: false });
    await store.setDoc(paths.contentType(ORG, SITE, 'news', MAIN_VERSION_ID), { ...news, route_template: '/news/{slug}' });
    ({ token } = await (await import('../../lib/api-keys')).createApiKey({ orgId: ORG, siteId: SITE, name: 'test', createdBy: 'admin@example.com' }));
  });
  type Reply = { status: number; code?: string; error?: string; page: Page; warnings?: Array<{ code: string }>; results?: Array<{ ok: boolean; code?: string; warnings?: Array<{ code: string }> }> };
  const call = async (handler: APIRoute | undefined, method: string, params: Record<string, string>, body: unknown): Promise<Reply> => {
    const request = new Request(`https://portal.test/api/v1/sites/${SITE}`, { method, headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
    const response = await handler!({ request, params: { siteId: SITE, ...params }, cookies: { get: () => undefined }, locals: {} } as never) as Response;
    return { status: response.status, ...await response.json() as object } as Reply;
  };
  const create = async (body: object) => call((await import('../../pages/api/v1/sites/[siteId]/pages/index')).POST, 'POST', {}, { title: 'Signed', content_type: 'news', ...body });
  const patch = async (pageId: string, body: object) => call((await import('../../pages/api/v1/sites/[siteId]/pages/[pageId]')).PATCH, 'PATCH', { pageId }, body);
  const batch = async (page_id: string, change: object, save = true) => (await call((await import('../../pages/api/v1/sites/[siteId]/pages/batch-write')).POST, 'POST', {}, [{ page_id, patch: change, save }])).results![0]!;
  const commit = async (pageId: string) => call((await import('../../pages/api/v1/sites/[siteId]/working-copy/[...target]')).POST, 'POST', { target: `page/${pageId}` }, {});
  const stored = async (pageId: string) => (await import('../../lib/version-store')).vstore.page(ORG, SITE, MAIN_VERSION_ID, pageId);
  const codes = (reply: { warnings?: Array<{ code: string }> }) => (reply.warnings ?? []).map(warning => warning.code);

  it('report empty fields on a draft until they are set', async () => {
    const created = await create({ fields: { show: true } });
    expect(created.status).toBe(201);
    expect(codes(created)).toEqual(['required_fields_empty', 'recommended_fields_empty']);
    const id = created.page.id;
    expect(codes(await patch(id, { excerpt: 'A' }))).toContain('required_fields_empty');
    expect(codes(await commit(id))).toContain('required_fields_empty');
    expect(codes(await batch(id, { fields: { category: 'Herr' } }, false))).toEqual(['recommended_fields_empty', 'working_copy_unsaved']);
    expect(codes(await commit(id))).toEqual(['recommended_fields_empty']);
    expect(codes(await patch(id, { fields: { byline: 'Red.' }, save: true }))).toEqual([]);
  });

  it('refuse to create a live page without a required value, and create nothing', async () => {
    expect(await create({ status: 'published', fields: { show: true } })).toMatchObject({ status: 400, code: 'required_fields_empty' });
    expect(await create({ publish_at: '2030-01-01T00:00:00Z', fields: { show: true } })).toMatchObject({ status: 400 });
    expect(await create({ status: 'published', write_mode: 'import', fields: { show: true } })).toMatchObject({ status: 400 });
    const created = await create({ status: 'published', fields: { show: true, category: 'Herr' } });
    expect(created).toMatchObject({ status: 201 });
    expect(codes(created)).toEqual(['recommended_fields_empty']);
  });

  it('refuse to publish a draft without it, whole: nothing in the write is kept', async () => {
    const { page: { id } } = await create({ fields: { show: true } });
    const refused = await patch(id, { title: 'Changed', status: 'published', save: true });
    expect(refused).toMatchObject({ status: 400, code: 'required_fields_empty' });
    expect(refused.error).toContain('Herr, Akademi');
    expect(await batch(id, { status: 'unlisted' })).toMatchObject({ ok: false, code: 'required_fields_empty' });
    expect(await stored(id)).toMatchObject({ title: 'Signed', status: 'draft' });
    const { readWorkingCopy } = await import('../../lib/working-copy');
    expect(await readWorkingCopy({ orgId: ORG, siteId: SITE, versionId: MAIN_VERSION_ID }, { kind: 'page', id })).toBeNull();
  });

  it('publish with the value in the same write, and say when it is only in the draft', async () => {
    const { page: { id } } = await create({ fields: { show: true } });
    const unsaved = await patch(id, { status: 'published', fields: { category: 'Herr' } });
    expect(unsaved).toMatchObject({ status: 400 });
    expect(unsaved.error).toContain('save: true');
    expect((await patch(id, { status: 'published', fields: { category: 'Herr' }, save: true })).status).toBe(200);
    expect(await stored(id)).toMatchObject({ status: 'published', fields: { category: 'Herr' }, date_published: expect.any(String) });
  });

  it('refuse to empty it on a live page, in one write or by saving a draft', async () => {
    const { page: { id } } = await create({ status: 'published', fields: complete });
    expect(await patch(id, { fields: { category: null }, save: true })).toMatchObject({ status: 400, code: 'required_fields_empty' });
    expect((await patch(id, { fields: { category: null } })).status).toBe(200);
    expect(await commit(id)).toMatchObject({ status: 400, code: 'required_fields_empty' });
    expect(await stored(id)).toMatchObject({ fields: { category: 'Herr' } });
    // Taking the page down in the same write is fine.
    expect((await patch(id, { status: 'draft', save: true })).status).toBe(200);
    expect(await stored(id)).toMatchObject({ status: 'draft' });
  });

  it('let a page that was live before the field became required be edited', async () => {
    const store = (await import('../../lib/datastore')).getStore();
    await store.setDoc(paths.page(ORG, SITE, 'old', MAIN_VERSION_ID), { title: 'Old', slug: 'old', content_type: 'news', content_mode: 'blocks', blocks: [], status: 'published', fields: {} });
    const edited = await patch('old', { title: 'Old, corrected', save: true });
    expect(edited.status).toBe(200);
    expect(codes(edited)).toContain('required_fields_empty');
    expect(await stored('old')).toMatchObject({ title: 'Old, corrected', status: 'published' });
  });

  it('accept recommended on a content type field, but not beside required', async () => {
    const { PATCH } = await import('../../pages/api/v1/sites/[siteId]/content-types/[name]');
    const field = { name: 'category', label: 'Kategori', type: 'select', options: ['Herr', 'Akademi'] };
    expect(await call(PATCH, 'PATCH', { name: 'news' }, { fields: [{ ...field, recommended: true }] })).toMatchObject({ status: 200, content_type: { fields: [{ recommended: true }] } });
    expect(await call(PATCH, 'PATCH', { name: 'news' }, { fields: [{ ...field, required: true, recommended: true }] })).toMatchObject({ status: 400 });
    expect(await call(PATCH, 'PATCH', { name: 'news' }, { fields: [{ ...field, required: 'yes' }] })).toMatchObject({ status: 400 });
    const published = await create({ status: 'published' });
    expect(published.status).toBe(201);
    expect(codes(published)).toEqual(['recommended_fields_empty']);
  });
});
