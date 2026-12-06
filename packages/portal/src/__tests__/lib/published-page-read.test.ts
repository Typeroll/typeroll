import { beforeEach, expect, it, vi } from 'vitest';
const state = vi.hoisted(() => ({ baseline: null as any, failure: false, read: vi.fn(async (_path: string) => ({ last_publication: 'verified-one' }) as unknown) }));
vi.mock('../../lib/datastore', () => ({ getStore: () => ({ getDoc: state.read }) }));
vi.mock('../../lib/publishing/impact-preview', () => ({ verifiedBaseline: async () => { if (state.failure) throw Error('Corrupt snapshot; PRIVATE diagnostic'); return state.baseline; } }));
vi.mock('../../lib/api-auth', async load => ({ ...await load<object>(), requireApiKey: async (request: Request) => ({ ok: true, value: {
  orgId: 'org', siteId: 'site', versionId: 'main', permission: 'read', request, path: new URL(request.url).pathname,
} }) }));
import { GET } from '../../pages/api/v1/sites/[siteId]/pages/[pageId]/published';
beforeEach(() => { vi.clearAllMocks(); state.failure = false; state.baseline = { snapshot: {}, publication_id: 'verified-one', publication: {
  site_url: 'https://site.example.test', pages: [{ id: 'company', title: 'Verified published title', status: 'published', slug: 'company', fields: { pending_contact: 'PRIVATE' } }],
} }; });
const call = (query = '') => GET({ request: new Request(`https://cms.example.test/api/v1/sites/site/pages/company/published${query}`), params: { siteId: 'site', pageId: 'company' } } as never);
it('reads the verified frozen source without fetching current Pages or working copies', async () => {
  const response = await call(); expect(response.status).toBe(200); const data = await response.json();
  expect(data).toMatchObject({ publication_id: 'verified-one', page: { title: 'Verified published title', fields: {} } });
  expect(JSON.stringify(data)).not.toContain('PRIVATE');
  expect(state.read.mock.calls).toEqual([['organizations/org/sites/site/publishing_targets/main']]);
});
it('refuses a missing or corrupt verified baseline instead of substituting draft facts', async () => {
  state.baseline.snapshot = null; expect((await call()).status).toBe(404);
  state.failure = true; const response = await call(); expect(response.status).toBe(503); expect(await response.text()).not.toContain('PRIVATE');
});
it('returns the body of the verified publication, not of a later draft edit', async () => {
  // The verified publication holds the published body. The store's page and
  // working copy hold a later draft edit; the route never reads them.
  state.baseline.publication.pages[0] = { ...state.baseline.publication.pages[0], content_mode: 'blocks', blocks: [
    { id: 'p', type: 'core/prose', data: { html: '<p>Published body text</p>' } },
  ] };
  state.read.mockImplementationOnce(async (path: string) => path.endsWith('/publishing_targets/main') ? { last_publication: 'verified-one' }
    : { id: 'company', title: 'DRAFT title', blocks: [{ id: 'p', type: 'core/prose', data: { html: '<p>DRAFT edit after publishing</p>' } }] });
  const data = await (await call()).json();
  expect(Object.keys(data)).toEqual(['page', 'revision', 'body', 'publication_id']);
  expect(data.page).toEqual({ id: 'company', title: 'Verified published title', content_type: 'page', status: 'published', fields: {}, url: 'https://site.example.test/company' });
  expect(data.body).toEqual({ text: expect.stringContaining('Published body text'), truncated: false, next_offset: null });
  expect(JSON.stringify(data)).not.toMatch(/DRAFT|PRIVATE/);
  expect(state.read.mock.calls).toEqual([['organizations/org/sites/site/publishing_targets/main']]);
});
it('pages the body and adds HTML only when asked', async () => {
  state.baseline.publication.pages[0] = { ...state.baseline.publication.pages[0], content_mode: 'blocks', blocks: Array.from({ length: 30 }, (_, index) => (
    { id: `p${index}`, type: 'core/prose', data: { html: `<p>Paragraph ${index} with enough words to fill a part.</p>` } })) };
  const first = await (await call('?max_chars=200')).json();
  expect(first.body).toMatchObject({ truncated: true, next_offset: expect.any(Number) });
  expect(first.body).not.toHaveProperty('html');
  expect(first.body.text.length).toBeLessThanOrEqual(200);
  const second = await (await call(`?max_chars=200&offset=${first.body.next_offset}&include_html=true`)).json();
  expect(second.body.text).not.toBe(first.body.text);
  expect(second.body.html).toMatch(/^<p>Paragraph \d+/);
  expect(second.publication_id).toBe('verified-one');
});
it('refuses out-of-range body arguments before reading anything', async () => {
  for (const query of ['?max_chars=100001', '?max_chars=10', '?offset=-5', '?include_html=1']) expect((await call(query)).status).toBe(400);
  expect(state.read).not.toHaveBeenCalled();
});
it('keeps 404 for a page without a verified publication, whatever the body arguments', async () => {
  state.baseline = { snapshot: null, reason: 'not_published' };
  expect((await call('?include_html=true&max_chars=500')).status).toBe(404);
});
