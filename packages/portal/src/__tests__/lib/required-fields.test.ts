import { describe, expect, it } from 'vitest';
import { MAIN_VERSION_ID, paths, type ContentType } from '@typeroll/shared';
import type { APIRoute } from 'astro';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { requiredFieldNotices, requiredFieldsWarning } from '../../lib/required-fields';

const ORG = 'orgone', SITE = 'mysite';
const news = { id: 'news', name: 'news', label_singular: 'Nyhet', label_plural: 'Nyheter', fields: [
  { name: 'category', label: 'Kategori', type: 'select', required: true, options: ['Herr', 'Akademi'], writable_by: ['portal', 'agent'] },
  { name: 'byline', label: 'Byline', type: 'text' },
  { name: 'show', label: 'Visa', type: 'boolean', required: true },
  { name: 'answer', label: 'Svar', type: 'text', required: true, writable_by: ['owner'] },
] } as unknown as ContentType;

describe('required fields a page leaves empty', () => {
  it('names the field and its choices for an agent', () => {
    const warning = requiredFieldsWarning(news, { fields: { category: ' ', show: false } });
    expect(warning).toMatchObject({ code: 'required_fields_empty', fields: [{ name: 'category', label: 'Kategori', type: 'select', options: ['Herr', 'Akademi'] }] });
    expect(warning!.message).toContain('"Kategori" (fields.category): Herr, Akademi');
  });
  it('is silent when the agent has nothing to set', () => {
    expect(requiredFieldsWarning(news, { fields: { category: 'Herr', show: true } })).toBeNull();
    expect(requiredFieldsWarning({ ...news, fields: [] }, {})).toBeNull();
  });
  it('tells a person in the editor', () => {
    expect(requiredFieldNotices(news, { fields: { category: '', show: true, answer: 'x' } })).toEqual(['Kategori is empty. Fill it in under Details.']);
  });
});

describe('page writes through the API', () => {
  it('report an empty required field until it is set, and refuse nothing', async () => {
    makeTmpFixtures();
    await resetDatastore();
    const store = (await import('../../lib/datastore')).getStore();
    await store.setDoc(paths.site(ORG, SITE), { name: 'My Site', created_at: new Date().toISOString() });
    await store.setDoc(paths.version(ORG, SITE, MAIN_VERSION_ID), { name: 'Main', kind: 'main', created_at: new Date().toISOString(), robots_blocked: false });
    await store.setDoc(paths.contentType(ORG, SITE, 'news', MAIN_VERSION_ID), { ...news, route_template: '/news/{slug}' });
    const { token } = await (await import('../../lib/api-keys')).createApiKey({ orgId: ORG, siteId: SITE, name: 'test', createdBy: 'admin@example.com' });
    const call = async (handler: APIRoute | undefined, method: string, params: Record<string, string>, body: unknown) => {
      const request = new Request(`https://portal.test/api/v1/sites/${SITE}`, { method, headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
      const response = await handler!({ request, params: { siteId: SITE, ...params }, cookies: { get: () => undefined }, locals: {} } as never) as Response;
      expect(response.ok).toBe(true);
      return await response.json() as { page: { id: string }; warnings?: Array<{ code: string }>; results?: Array<{ warnings?: Array<{ code: string }> }> };
    };
    const pages = await import('../../pages/api/v1/sites/[siteId]/pages/index');
    const pageRoute = await import('../../pages/api/v1/sites/[siteId]/pages/[pageId]');
    const batch = await import('../../pages/api/v1/sites/[siteId]/pages/batch-write');
    const draft = await import('../../pages/api/v1/sites/[siteId]/working-copy/[...target]');
    const missing = expect.arrayContaining([expect.objectContaining({ code: 'required_fields_empty' })]);

    const created = await call(pages.POST, 'POST', {}, { title: 'Signed', content_type: 'news', fields: { show: true } });
    expect(created.warnings).toEqual(missing);
    const pageId = created.page.id;
    expect((await call(pageRoute.PATCH, 'PATCH', { pageId }, { excerpt: 'A' })).warnings).toEqual(missing);
    expect((await call(draft.POST, 'POST', { target: `page/${pageId}` }, {})).warnings).toEqual(missing);
    const entries = async (patch: unknown, save: boolean) => (await call(batch.POST, 'POST', {}, [{ page_id: pageId, patch, save }])).results![0]!.warnings;
    expect(await entries({ excerpt: 'B' }, true)).toEqual(missing);
    expect(await entries({ fields: { category: 'Herr' } }, false)).toBeUndefined();
    expect((await call(draft.POST, 'POST', { target: `page/${pageId}` }, {})).warnings).toBeUndefined();
    expect((await call(pageRoute.PATCH, 'PATCH', { pageId }, { excerpt: 'C' })).warnings).toBeUndefined();
  });
});
