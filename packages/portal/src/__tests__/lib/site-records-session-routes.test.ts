// The portal's session routes for site records, which the Notebook area and
// the editors' Page notes call: records live in the owner's tree and name
// the signed-in person, viewers read but do not write, only administrators
// restore, documents are read and written by section through the `default`
// record, lists filter and page, and sensitive fields of a registered type
// stay out of lists and reads below the type's role.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { MAIN_VERSION_ID, paths, type SiteRecordTypeDefinition } from '@typeroll/shared';
import type { APIRoute } from 'astro';

const OWNER = 'ownerorg';
const SITE = 'mysite';
let permission: 'read' | 'write' | 'admin' = 'write';

beforeEach(async () => {
  makeTmpFixtures();
  await resetDatastore();
  vi.resetModules();
  permission = 'write';
  const { getStore } = await import('../../lib/datastore');
  await getStore().setDoc(paths.site(OWNER, SITE), { name: 'My Site', created_at: '' });
  vi.doMock('../../lib/access', async () => {
    const actual = await vi.importActual<typeof import('../../lib/access')>('../../lib/access');
    return {
      ...actual,
      requireSiteAccess: vi.fn(async () => ({
        ok: true as const,
        value: {
          session: { orgId: 'partnerorg', userId: 'u1', email: 'editor@example.com' },
          site: { id: SITE, name: 'My Site', hosting_adapter: 'cloudflare', status: 'live', created_at: '' },
          versionId: MAIN_VERSION_ID, owner_org_id: OWNER, permission,
        },
      })),
    };
  });
});
afterEach(() => { vi.doUnmock('../../lib/access'); vi.restoreAllMocks(); });

type Method = 'GET' | 'POST' | 'PATCH';

async function call(method: Method, rest: string, body?: unknown): Promise<{ status: number; json: any }> {
  const [pathname, search = ''] = rest.split('?');
  const segments = pathname!.split('/').filter(Boolean);
  const params: Record<string, string> = { siteId: SITE };
  [params.namespace, params.type, params.recordId, , params.revId] = segments as [string, string, string, string, string];
  for (const key of Object.keys(params)) if (params[key] === undefined) delete params[key];
  const route = segments.length === 0 ? 'index'
    : segments.length === 2 ? '[namespace]/[type]/index'
      : segments.length === 3 ? '[namespace]/[type]/[recordId]'
        : segments.length === 4 ? '[namespace]/[type]/[recordId]/revisions/index'
          : segments.length === 5 ? '[namespace]/[type]/[recordId]/revisions/[revId]'
            : '[namespace]/[type]/[recordId]/revisions/[revId]/restore';
  const mod = (await import(/* @vite-ignore */ `../../pages/api/sites/[siteId]/records/${route}`)) as Partial<Record<Method, APIRoute>>;
  const url = new URL(`http://localhost/api/sites/${SITE}/records/${pathname}${search ? `?${search}` : ''}`);
  const request = new Request(url, { method, headers: { 'content-type': 'application/json' }, body: body != null ? JSON.stringify(body) : undefined });
  const response = await mod[method]!({ request, url, params, cookies: { get: () => undefined }, locals: {} } as never) as Response;
  return { status: response.status, json: await response.json().catch(() => null) };
}

describe('site record session routes', () => {
  it('adds, lists, edits and supersedes notebook entries in the owner tree as the signed-in person', async () => {
    const added = await call('POST', 'notebook/rule', { data: { text: 'Say "you", never "the customer"', area: 'writing', approved_by: 'Anna Berg' } });
    expect(added.status).toBe(201);
    expect(added.json.record).toMatchObject({ created_by: 'editor@example.com', data: { approved_by: 'Anna Berg' } });
    const { getStore } = await import('../../lib/datastore');
    expect(await getStore().getDoc(paths.siteRecord(OWNER, SITE, 'notebook', 'rule', added.json.record.id))).not.toBeNull();

    const refused = await call('POST', 'notebook/rule', { data: { text: 'No approver', area: 'writing' } });
    expect(refused.status).toBe(400);
    expect(refused.json.errors).toEqual([{ path: 'approved_by', message: 'is required' }]);

    const replacement = await call('POST', 'notebook/rule', { data: { text: 'Say "you"', area: 'writing', approved_by: 'Anna Berg' }, supersedes: added.json.record.id });
    expect(replacement.status).toBe(201);
    expect((await call('GET', 'notebook/rule')).json.records.map((record: { data: { text: string } }) => record.data.text)).toEqual(['Say "you"']);
    expect((await call('GET', 'notebook/rule?include_superseded=true')).json.records).toHaveLength(2);

    const question = await call('POST', 'notebook/question', { data: { text: 'Opening hours in summer?' }, page_id: 'contact' });
    await call('POST', 'notebook/question', { data: { text: 'Which logo?' } });
    const forPage = await call('GET', 'notebook/question?page_id=contact&filter.status=open');
    expect(forPage.json.records.map((record: { id: string }) => record.id)).toEqual([question.json.record.id]);
    const answered = await call('PATCH', `notebook/question/${question.json.record.id}`, { data: { status: 'answered', answer: '10–16' }, expected_updated_at: question.json.record.updated_at });
    expect(answered.status).toBe(200);
    expect((await call('PATCH', `notebook/question/${question.json.record.id}`, { data: { answer: 'late' }, expected_updated_at: question.json.record.updated_at })).status).toBe(409);
    expect((await call('GET', 'notebook/question?filter.status=open')).json.records).toHaveLength(1);

    const paged = await call('GET', 'notebook/question?limit=1');
    expect(paged.json.records).toHaveLength(1);
    expect(paged.json.next_cursor).toBeTruthy();
  });

  it('reads and writes a document by section through its default record', async () => {
    const empty = await call('GET', 'notebook/voice/default');
    expect(empty.json.document).toMatchObject({ exists: false, headings: ['Voice and tone', 'Words to use and avoid', 'Examples'] });
    const saved = await call('PATCH', 'notebook/voice/default', { section: 'Voice and tone', content: 'Warm and direct.' });
    expect(saved.status).toBe(200);
    expect(saved.json.document.markdown).toContain('## Voice and tone\n\nWarm and direct.');
    const second = await call('PATCH', 'notebook/voice/default', { section: 'Examples', content: 'Welcome in!', expected_updated_at: saved.json.document.updated_at });
    expect(second.status).toBe(200);
    expect((await call('PATCH', 'notebook/voice/default', { section: 'Examples', content: 'Stale', expected_updated_at: saved.json.document.updated_at })).status).toBe(409);
    expect((await call('GET', 'notebook/voice/other')).status).toBe(404);
    expect((await call('PATCH', 'notebook/voice/default', { section: 'Nope', content: 'x' })).status).toBe(400);

    const history = await call('GET', 'notebook/voice/default/revisions');
    expect(history.json.revisions.map((revision: { action: string }) => revision.action)).toEqual(['update', 'add']);
    const restoreRoute = `notebook/voice/default/revisions/${history.json.revisions[0].id}/restore`;
    expect((await call('POST', restoreRoute)).status).toBe(403);
    permission = 'admin';
    const restored = await call('POST', restoreRoute);
    expect(restored.status).toBe(200);
    expect((await call('GET', 'notebook/voice/default')).json.document.markdown).not.toContain('Welcome in!');
  });

  it('lets viewers read everything and nothing else', async () => {
    await call('POST', 'notebook/log', { data: { summary: 'Imported the brief' } });
    permission = 'read';
    expect((await call('GET', '')).json.types.every((type: { writable: boolean }) => !type.writable)).toBe(true);
    expect((await call('GET', 'notebook/log')).json.records).toHaveLength(1);
    expect((await call('GET', 'notebook/brief/default')).status).toBe(200);
    expect((await call('POST', 'notebook/log', { data: { summary: 'x' } })).status).toBe(403);
    expect((await call('PATCH', 'notebook/brief/default', { section: 'Purpose and audience', content: 'x' })).status).toBe(403);
    expect((await call('GET', 'nothing/here')).status).toBe(404);
  });

  it('keeps sensitive fields of a registered type out of lists and below its role', async () => {
    const contacts: SiteRecordTypeDefinition = {
      namespace: 'com.example.directory', type: 'contact', label: 'Contact', description: 'Who to call at a listed business.', shape: 'entry',
      schema: { type: 'object', required: ['business'], properties: { business: { type: 'string', maxLength: 200 }, phone: { type: 'string', maxLength: 40 } } },
      sensitive: ['phone'], title_field: 'business', page_link: 'none', permissions: { read: 'read', write: 'write', sensitive_read: 'admin' },
      history: 'editable', max_chars: 2_000, max_records: 100,
    };
    const { registerSiteRecordTypeSource } = await import('../../lib/site-records/registry');
    const unregister = registerSiteRecordTypeSource(() => [contacts]);
    try {
      const added = await call('POST', 'com.example.directory/contact', { data: { business: 'Bistro', phone: '+46 70 000 00 00' } });
      expect(added.status).toBe(201);
      const list = await call('GET', 'com.example.directory/contact');
      expect(list.json.records[0].data).toEqual({ business: 'Bistro' });
      expect((await call('GET', `com.example.directory/contact/${added.json.record.id}`)).json.record.hidden_fields).toEqual(['phone']);
      permission = 'admin';
      expect((await call('GET', `com.example.directory/contact/${added.json.record.id}`)).json.record.data.phone).toBe('+46 70 000 00 00');
    } finally { unregister(); }
  });
});
