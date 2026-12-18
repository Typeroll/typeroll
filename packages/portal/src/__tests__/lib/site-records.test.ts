// Site records and the Site notebook over the v1 API: schema validation,
// permissions per role (a read share stands for a viewer, a write share for
// an editor, the site key for an administrator), supersede instead of delete,
// the append-only log, revisions and restore, limits, sensitive fields of a
// registered namespace, documents and their sections, the notebook summary,
// the content export, the transfer registry, and that no build reads records.
// Nothing reaches the network.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import JSZip from 'jszip';
import type { APIRoute } from 'astro';
import { MAIN_VERSION_ID, NOTEBOOK_LIMITS, paths, type Site, type SiteRecordTypeDefinition } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';

const ORG = 'ownerorg';
const SITE = 'mysite';
let adminToken = '';
let viewerToken = '';
let editorToken = '';

async function store() { return (await import('../../lib/datastore')).getStore(); }

beforeEach(async () => {
  makeTmpFixtures();
  await resetDatastore();
  vi.stubEnv('PORTAL_PUBLIC_URL', 'https://portal.example.test');
  const s = await store();
  await s.setDoc(paths.site(ORG, SITE), { name: 'My Site', created_at: new Date().toISOString() } satisfies Partial<Site>);
  await s.setDoc(paths.version(ORG, SITE, MAIN_VERSION_ID), { name: 'Main', kind: 'main', created_at: new Date().toISOString(), robots_blocked: false });
  await s.setDoc(paths.settings(ORG, SITE), { site_name: 'My Site', language: 'en' });
  const { createApiKey } = await import('../../lib/api-keys');
  const { writeShare } = await import('../../lib/shares');
  adminToken = (await createApiKey({ orgId: ORG, siteId: SITE, name: 'admin', createdBy: 'admin' })).token;
  await writeShare({ id: 'share-r', site_id: SITE, owner_org_id: ORG, shared_with_org_id: 'viewerorg', permission: 'read', created_at: Date.now(), created_by: 'owner@example.com' });
  await writeShare({ id: 'share-w', site_id: SITE, owner_org_id: ORG, shared_with_org_id: 'editororg', permission: 'write', created_at: Date.now(), created_by: 'owner@example.com' });
  viewerToken = (await createApiKey({ orgId: 'viewerorg', siteId: null, name: 'viewer', createdBy: 'viewer' })).token;
  editorToken = (await createApiKey({ orgId: 'editororg', siteId: null, name: 'editor', createdBy: 'editor' })).token;
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE';

/** Call a v1 route module directly, as the router would. */
async function call(method: Method, rest: string, body?: unknown, token = adminToken): Promise<{ status: number; json: any }> {
  const [pathname, search = ''] = rest.split('?');
  const segments = pathname!.split('/').filter(Boolean);
  let route: string;
  const params: Record<string, string> = { siteId: SITE };
  if (segments[0] === 'notebook') {
    if (segments.length === 1) route = 'notebook/index';
    else { route = 'notebook/documents/[kind]'; params.kind = segments[2]!; }
  } else if (segments.length === 1) route = 'records/index';
  else {
    [, params.namespace, params.type, params.recordId, , params.revId] = segments as [string, string, string, string, string, string];
    route = segments.length === 3 ? 'records/[namespace]/[type]/index'
      : segments.length === 4 ? 'records/[namespace]/[type]/[recordId]'
        : segments.length === 5 ? 'records/[namespace]/[type]/[recordId]/revisions/index'
          : segments.length === 6 ? 'records/[namespace]/[type]/[recordId]/revisions/[revId]'
            : 'records/[namespace]/[type]/[recordId]/revisions/[revId]/restore';
    for (const key of Object.keys(params)) if (params[key] === undefined) delete params[key];
  }
  const mod = (await import(/* @vite-ignore */ `../../pages/api/v1/sites/[siteId]/${route}`)) as Partial<Record<Method, APIRoute>>;
  const handler = mod[method];
  if (!handler) return { status: 405, json: null };
  const request = new Request(`http://localhost/api/v1/sites/${SITE}/${pathname}${search ? `?${search}` : ''}`, {
    method, headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: body != null ? JSON.stringify(body) : undefined,
  });
  const response = await handler({ request, params, cookies: { get: () => undefined }, locals: {} } as never) as Response;
  return { status: response.status, json: await response.json().catch(() => null) };
}

const rule = (text: string) => ({ data: { text, area: 'writing', approved_by: 'Anna Berg' } });

describe('notebook permissions', () => {
  it('lets viewers read everything and refuses their writes; editors write documents and entries, rules included', async () => {
    const added = await call('POST', 'records/notebook/rule', rule('Never promise delivery dates'), editorToken);
    expect(added.status).toBe(201);
    expect(added.json.record).toMatchObject({ namespace: 'notebook', type: 'rule', data: { text: 'Never promise delivery dates', area: 'writing', approved_by: 'Anna Berg' } });
    expect(added.json.record.data.approved_at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect((await call('PATCH', 'notebook/documents/brief', { section: 'Purpose and audience', content: 'Families in Uppsala.' }, editorToken)).status).toBe(200);

    const types = await call('GET', 'records', undefined, viewerToken);
    expect(types.status).toBe(200);
    expect(types.json.types.map((type: { type: string }) => type.type)).toEqual(['brief', 'voice', 'seo', 'content_plan', 'rule', 'decision', 'log', 'question', 'source', 'page_note']);
    expect(types.json.types.find((type: { type: string }) => type.type === 'rule')).toMatchObject({ writable: false, count: 1, permissions: { read: 'read', write: 'write', restore: 'admin' } });
    expect((await call('GET', 'records/notebook/rule', undefined, viewerToken)).json.records).toHaveLength(1);
    expect((await call('GET', 'notebook/documents/brief?section=Purpose%20and%20audience', undefined, viewerToken)).json.document.section).toEqual({ heading: 'Purpose and audience', content: 'Families in Uppsala.' });
    expect((await call('GET', 'notebook', undefined, viewerToken)).status).toBe(200);

    expect((await call('POST', 'records/notebook/rule', rule('x'), viewerToken)).status).toBe(403);
    expect((await call('PATCH', 'notebook/documents/voice', { section: 'Voice and tone', content: 'Warm.' }, viewerToken)).status).toBe(403);
    expect((await call('PATCH', `records/notebook/rule/${added.json.record.id}`, { data: { text: 'y' } }, viewerToken)).status).toBe(403);
  });

  it('opens the notebook to site members, viewers included', async () => {
    const { siteMemberSurface } = await import('../../lib/site-member-surface');
    for (const path of ['/api/v1/sites/x/notebook', '/api/v1/sites/x/notebook/documents/brief', '/api/v1/sites/x/records/notebook/rule', '/api/v1/sites/x/records']) {
      expect(siteMemberSurface(path, [])).toEqual({ allowed: true });
    }
  });

  it('keeps restore for site administrators', async () => {
    const added = await call('POST', 'records/notebook/question', { data: { text: 'Opening hours in July?' } }, editorToken);
    const id = added.json.record.id;
    await call('PATCH', `records/notebook/question/${id}`, { data: { status: 'answered', answer: '10–16' } }, editorToken);
    const history = await call('GET', `records/notebook/question/${id}/revisions`, undefined, editorToken);
    const update = history.json.revisions.find((revision: { action: string }) => revision.action === 'update');
    expect((await call('POST', `records/notebook/question/${id}/revisions/${update.id}/restore`, {}, editorToken)).status).toBe(403);
    const restored = await call('POST', `records/notebook/question/${id}/revisions/${update.id}/restore`, {});
    expect(restored.status).toBe(200);
    expect(restored.json.record.data).toEqual({ text: 'Opening hours in July?', status: 'open' });
  });
});

describe('notebook entries', () => {
  it('validates entries against their schema and names every problem', async () => {
    const bad = await call('POST', 'records/notebook/rule', { data: { text: '', area: 'marketing', colour: 'red' } });
    expect(bad.status).toBe(400);
    expect(bad.json.code).toBe('record_invalid');
    expect(bad.json.details.errors.map((error: { path: string }) => error.path).sort()).toEqual(['approved_by', 'area', 'colour', 'text']);
    const source = await call('POST', 'records/notebook/source', { data: { title: 'Price list' } });
    expect(source.status).toBe(400);
    expect(source.json.details.errors[0].message).toMatch(/url or media_id/);
    expect((await call('POST', 'records/notebook/source', { data: { title: 'Price list', url: 'javascript:alert(1)' } })).status).toBe(400);
    expect((await call('POST', 'records/notebook/page_note', { data: { purpose: 'x' } })).json.details.errors[0].path).toBe('page_id');
    expect((await call('POST', 'records/notebook/rule', { ...rule('x'), page_id: 'home' })).status).toBe(400);
    expect((await call('POST', 'records/notebook/nonsense', rule('x'))).status).toBe(404);
  });

  it('reads a date alone in a date and time field as the start of that day in UTC', async () => {
    const added = await call('POST', 'records/notebook/rule', { data: { ...rule('Use the crest only as approved').data, approved_at: '2026-12-12' } });
    expect(added.status).toBe(201);
    expect(added.json.record.data.approved_at).toBe('2026-12-12T00:00:00.000Z');
    const changed = await call('PATCH', `records/notebook/rule/${added.json.record.id}`, { data: { approved_at: '2026-12-13' } });
    expect(changed.json.record.data.approved_at).toBe('2026-12-13T00:00:00.000Z');
    expect((await call('POST', 'records/notebook/rule', { data: { ...rule('x').data, approved_at: '2026-12-12T09:30:00+01:00' } })).json.record.data.approved_at).toBe('2026-12-12T09:30:00+01:00');
    for (const approved_at of ['2026-02-30', '12/12/2026', 'yesterday']) {
      expect((await call('POST', 'records/notebook/rule', { data: { ...rule('x').data, approved_at } })).status).toBe(400);
    }
  });

  it('supersedes rules and decisions instead of deleting them', async () => {
    const first = (await call('POST', 'records/notebook/rule', rule('Use "du"'))).json.record;
    const second = await call('POST', 'records/notebook/rule', { ...rule('Use "ni" in offers'), supersedes: first.id });
    expect(second.status).toBe(201);
    const active = await call('GET', 'records/notebook/rule');
    expect(active.json.records.map((record: { id: string }) => record.id)).toEqual([second.json.record.id]);
    const all = await call('GET', 'records/notebook/rule?include_superseded=true');
    expect(all.json.records.find((record: { id: string }) => record.id === first.id).data.superseded_by).toBe(second.json.record.id);
    expect((await call('POST', 'records/notebook/rule', { ...rule('again'), supersedes: first.id })).status).toBe(409);
    expect((await call('PATCH', `records/notebook/rule/${second.json.record.id}`, { data: { superseded_by: 'missing' } })).status).toBe(400);
    // There is no way to delete a record.
    expect((await call('DELETE', `records/notebook/rule/${first.id}`)).status).toBe(405);
    expect(await (await store()).getDoc(paths.siteRecord(ORG, SITE, 'notebook', 'rule', first.id))).not.toBeNull();
    // A decision supersedes the same way and defaults its date to today.
    const decision = (await call('POST', 'records/notebook/decision', { data: { decision: 'Keep the old URLs' } })).json.record;
    expect(decision.data.date).toBe(new Date().toISOString().slice(0, 10));
  });

  it('keeps the log append-only and sets its time and actor itself', async () => {
    expect((await call('POST', 'records/notebook/log', { data: { summary: 'x', actor: 'someone else' } })).status).toBe(400);
    const entry = (await call('POST', 'records/notebook/log', { data: { summary: 'Rewrote the About page', links: ['/app/sites/mysite/pages/about'] } })).json.record;
    expect(entry.data.actor).toMatch(/^api-key:/);
    expect(entry.data.at).toMatch(/^\d{4}-/);
    const patch = await call('PATCH', `records/notebook/log/${entry.id}`, { data: { summary: 'changed' } });
    expect(patch).toMatchObject({ status: 409, json: { code: 'record_append_only' } });
    const revision = (await call('GET', `records/notebook/log/${entry.id}/revisions`)).json.revisions[0];
    expect((await call('POST', `records/notebook/log/${entry.id}/revisions/${revision.id}/restore`, {})).status).toBe(409);
  });

  it('keeps a revision of every write with the previous value, and a restore is itself undoable', async () => {
    const note = (await call('POST', 'records/notebook/page_note', { page_id: 'about', data: { purpose: 'Who we are' } })).json.record;
    expect(note.page_id).toBe('about');
    const edited = await call('PATCH', `records/notebook/page_note/${note.id}`, { data: { purpose: 'Who we are and why', open_questions: ['Founding year?'] }, expected_updated_at: note.updated_at });
    expect(edited.status).toBe(200);
    expect((await call('PATCH', `records/notebook/page_note/${note.id}`, { data: { purpose: 'stale' }, expected_updated_at: note.updated_at })).json.code).toBe('record_changed');
    const history = (await call('GET', `records/notebook/page_note/${note.id}/revisions`)).json;
    expect(history.revisions.map((revision: { action: string }) => revision.action)).toEqual(['update', 'add']);
    const one = await call('GET', `records/notebook/page_note/${note.id}/revisions/${history.revisions[0].id}`);
    expect(one.json.revision.previous.data).toEqual({ purpose: 'Who we are' });
    expect(one.json.revision.created_by).toMatch(/^api-key:/);
    // A revision that added the record has nothing earlier to restore.
    expect((await call('POST', `records/notebook/page_note/${note.id}/revisions/${history.revisions[1].id}/restore`, {})).json.code).toBe('revision_without_previous');
    await call('POST', `records/notebook/page_note/${note.id}/revisions/${history.revisions[0].id}/restore`, {});
    expect((await call('GET', `records/notebook/page_note/${note.id}`)).json.record.data).toEqual({ purpose: 'Who we are' });
    const after = (await call('GET', `records/notebook/page_note/${note.id}/revisions`)).json.revisions;
    expect(after[0]).toMatchObject({ action: 'restore', restored_from: history.revisions[0].id });
    // Notes of one Page.
    await call('POST', 'records/notebook/page_note', { page_id: 'home', data: { purpose: 'Start' } });
    expect((await call('GET', 'records/notebook/page_note?page_id=home')).json.records.map((r: { page_id: string }) => r.page_id)).toEqual(['home']);
  });

  it('filters questions by status and pages with a cursor', async () => {
    for (let i = 0; i < 5; i++) await call('POST', 'records/notebook/question', { data: { text: `Q${i}`, ...(i % 2 ? { status: 'answered', answer: 'yes' } : {}) } });
    const open = await call('GET', 'records/notebook/question?filter.status=open&limit=2');
    expect(open.json.records.map((r: { data: { text: string } }) => r.data.text)).toEqual(['Q0', 'Q2']);
    const next = await call('GET', `records/notebook/question?filter.status=open&limit=2&cursor=${open.json.next_cursor}`);
    expect(next.json.records.map((r: { data: { text: string } }) => r.data.text)).toEqual(['Q4']);
    expect(next.json.next_cursor).toBeNull();
    expect((await call('GET', 'records/notebook/question?filter.text=Q1')).status).toBe(400);
  });

  it('enforces the limits per entry, per document and per kind', async () => {
    const long = 'x'.repeat(NOTEBOOK_LIMITS.entry_chars + 1);
    expect((await call('POST', 'records/notebook/decision', { data: { decision: long } })).status).toBe(400);
    expect((await call('POST', 'records/notebook/decision', { data: { decision: 'a'.repeat(2_000), reason: 'b'.repeat(2_001) } })).json.details.errors[0].message).toMatch(/at most 4000/);
    expect((await call('PATCH', 'notebook/documents/brief', { section: 'Editorial constraints', content: 'y'.repeat(NOTEBOOK_LIMITS.document_chars) })).status).toBe(400);
    const s = await store();
    await s.setDoc(paths.siteRecordNamespace(ORG, SITE, 'notebook'), { types: { question: { count: NOTEBOOK_LIMITS.entries_per_kind, chars: 0, updated_at: '', updated_by: '' } } });
    expect((await call('POST', 'records/notebook/question', { data: { text: 'One too many' } })).json.code).toBe('record_limit');
  });
});

describe('notebook documents', () => {
  it('answers the template before the first write, replaces sections and checks the fixed headings', async () => {
    const empty = (await call('GET', 'notebook/documents/voice')).json.document;
    expect(empty).toMatchObject({ exists: false, headings: ['Voice and tone', 'Words to use and avoid', 'Examples'] });
    expect(empty.markdown).toBe('## Voice and tone\n\n## Words to use and avoid\n\n## Examples\n');
    await call('PATCH', 'notebook/documents/voice', { section: 'Examples', content: '### Good\n\nWe bake every morning.' });
    const written = (await call('PATCH', 'notebook/documents/voice', { section: 'voice and tone', content: 'Warm and plain.' })).json.document;
    expect(written.markdown).toBe('## Voice and tone\n\nWarm and plain.\n\n## Words to use and avoid\n\n## Examples\n\n### Good\n\nWe bake every morning.\n');
    expect((await call('PATCH', 'notebook/documents/voice', { section: 'Tone', content: 'x' })).status).toBe(400);
    expect((await call('PATCH', 'notebook/documents/voice', { section: 'Examples', content: '## Sneaky\n' })).status).toBe(400);
    const missing = await call('PATCH', 'notebook/documents/voice', { markdown: '## Voice and tone\n\nOnly this.\n' });
    expect(missing.json.details.errors.map((e: { message: string }) => e.message).join(' ')).toMatch(/missing the heading "## Examples"/);
    expect((await call('PATCH', 'notebook/documents/rule', { markdown: 'x' })).status).toBe(400);
    expect((await call('GET', 'notebook/documents/diary')).status).toBe(404);
    // Its history and a restore.
    const history = (await call('GET', 'records/notebook/voice/default/revisions')).json.revisions;
    expect(history.map((r: { action: string }) => r.action)).toEqual(['update', 'add']);
    await call('POST', `records/notebook/voice/default/revisions/${history[0].id}/restore`, {});
    expect((await call('GET', 'notebook/documents/voice?section=Voice%20and%20tone')).json.document.section.content).toBe('');
  });

  it('summarizes the notebook for read_site_instructions', async () => {
    await call('PATCH', 'notebook/documents/voice', { section: 'Voice and tone', content: 'Friendly.' });
    const first = (await call('POST', 'records/notebook/rule', rule('Old'))).json.record;
    await call('POST', 'records/notebook/rule', { ...rule('New'), supersedes: first.id });
    await call('POST', 'records/notebook/log', { data: { summary: 'Started' } });
    const summary = (await call('GET', 'notebook', undefined, viewerToken)).json;
    expect(summary.active_rules.map((r: { data: { text: string } }) => r.data.text)).toEqual(['New']);
    expect(summary.active_rules_truncated).toBe(false);
    expect(summary.voice).toMatchObject({ exists: true });
    expect(summary.voice.markdown).toContain('Friendly.');
    const byKind = Object.fromEntries(summary.index.map((item: { kind: string; count: number }) => [item.kind, item.count]));
    expect(byKind).toMatchObject({ voice: 1, rule: 2, log: 1, question: 0, brief: 0 });
    expect(summary.index.find((item: { kind: string }) => item.kind === 'voice').chars).toBeGreaterThan(0);
  });
});

describe('record types other than the notebook', () => {
  const contacts: SiteRecordTypeDefinition = {
    namespace: 'com.example.directory', type: 'contact', label: 'Contact', description: 'Contact people of listed businesses. Never published.', shape: 'entry',
    schema: { type: 'object', additionalProperties: false, required: ['business'], properties: {
      business: { type: 'string', maxLength: 200 }, person: { type: 'string', maxLength: 200 }, phone: { type: 'string', maxLength: 40 }, verified: { type: 'boolean' },
    } },
    filterable: ['verified'], sensitive: ['person', 'phone'], title_field: 'business', page_link: 'optional',
    permissions: { read: 'read', write: 'write', sensitive_read: 'write' }, history: 'editable', max_chars: 2_000, max_records: 10,
  };

  it('registers through a source and applies its schema, permissions and sensitive fields', async () => {
    const { registerSiteRecordTypeSource } = await import('../../lib/site-records/registry');
    const remove = registerSiteRecordTypeSource(() => [contacts, { ...contacts, type: 'Bad Type' }, { ...contacts, namespace: 'notebook', type: 'rule' }]);
    try {
      const types = (await call('GET', 'records?namespace=com.example.directory')).json.types;
      expect(types.map((type: { type: string }) => type.type)).toEqual(['contact']);
      const added = await call('POST', 'records/com.example.directory/contact', { data: { business: 'Bakery', person: 'Eva', phone: '+46 1', verified: true }, page_id: 'bakery' }, editorToken);
      expect(added.status).toBe(201);
      const audit = await (await store()).listDocs<{ body_preview?: string; bodyPreview?: string }>(paths.apiAudit(ORG, SITE));
      expect(JSON.stringify(audit)).not.toContain('+46 1');
      const listed = (await call('GET', 'records/com.example.directory/contact?filter.verified=true', undefined, editorToken)).json.records[0];
      expect(listed.data).toEqual({ business: 'Bakery', verified: true });
      expect(listed.hidden_fields).toEqual(['person', 'phone']);
      expect((await call('GET', `records/com.example.directory/contact/${added.json.record.id}`, undefined, editorToken)).json.record.data.phone).toBe('+46 1');
      const asViewer = (await call('GET', `records/com.example.directory/contact/${added.json.record.id}`, undefined, viewerToken)).json.record;
      expect(asViewer.data).toEqual({ business: 'Bakery', verified: true });
      expect((await call('POST', 'records/com.example.directory/contact', { data: { business: 'x', invented: 1 } })).status).toBe(400);
    } finally { remove(); }
    expect((await call('GET', 'records/com.example.directory/contact')).status).toBe(404);
  });

  it('refuses app declarations above the per-record limit', async () => {
    const { validateSiteRecordTypeDefinition } = await import('@typeroll/shared');
    expect(validateSiteRecordTypeDefinition({ ...contacts, max_chars: 100_000 })).toContain('max_chars must be at most 16384');
    expect(validateSiteRecordTypeDefinition({ ...contacts, sensitive: ['verified'] })).toContain('sensitive field verified cannot be filterable');
  });
});

describe('records beside the rest of the Site', () => {
  async function seedNotebook() {
    await call('PATCH', 'notebook/documents/brief', { section: 'Purpose and audience', content: 'NOTEBOOK-MARKER families' });
    await call('POST', 'records/notebook/rule', rule('NOTEBOOK-MARKER rule'));
    await (await store()).setDoc(`${paths.pages(ORG, SITE, MAIN_VERSION_ID)}/home`, { title: 'Home', slug: '', status: 'published', content_mode: 'blocks', blocks: [] });
  }

  it('includes every record in the content export at its store path', async () => {
    await seedNotebook();
    const { buildContentExport } = await import('../../lib/export');
    const zip = await JSZip.loadAsync((await buildContentExport(ORG, SITE, MAIN_VERSION_ID)).zip);
    const names = Object.keys(zip.files);
    expect(names).toContain(`${paths.siteRecord(ORG, SITE, 'notebook', 'brief', 'default')}.json`);
    const ruleFile = names.find(name => name.startsWith(`${paths.siteRecords(ORG, SITE, 'notebook', 'rule')}/`) && name.endsWith('.json'))!;
    expect(JSON.parse(await zip.file(ruleFile)!.async('string'))).toMatchObject({ text: 'NOTEBOOK-MARKER rule', approved_by: 'Anna Berg' });
    expect(JSON.parse(await zip.file('export-manifest.json')!.async('string')).site_records).toBe(2);
  });

  it('is never build input: neither the publication source nor the content snapshot reads records', async () => {
    await seedNotebook();
    const { resolvePublicationVersion } = await import('../../lib/publishing/publication-version');
    const { contentSnapshot } = await import('../../lib/export');
    const resolved = await resolvePublicationVersion(ORG, SITE, MAIN_VERSION_ID);
    expect(JSON.stringify(resolved)).not.toContain('NOTEBOOK-MARKER');
    const snapshot = await contentSnapshot(await store(), ORG, SITE, MAIN_VERSION_ID);
    expect([...snapshot.keys()].some(key => key.includes('/records/'))).toBe(false);
    expect(JSON.stringify([...snapshot.values()])).not.toContain('NOTEBOOK-MARKER');
  });

  it('moves with a site transfer, revisions and index included', async () => {
    const { collectionHandling } = await import('../../lib/site-transfer/registry');
    for (const relative of ['records/notebook', 'records/notebook/rule/abc', 'records/notebook/rule/abc/revisions/1-x', 'records/com.example.app/contact/x']) {
      expect(collectionHandling(relative, 'follow')).toBe('move');
    }
  });

  it('copies the documents and active rules only', async () => {
    await seedNotebook();
    const first = (await call('POST', 'records/notebook/rule', rule('Superseded'))).json.record;
    await call('POST', 'records/notebook/rule', { ...rule('Replacement'), supersedes: first.id });
    await call('POST', 'records/notebook/decision', { data: { decision: 'Stay' } });
    await call('POST', 'records/notebook/question', { data: { text: 'Open?' } });
    const { notebookCopy, applyNotebookCopy, listSiteRecords } = await import('../../lib/site-records/store');
    const copy = await notebookCopy({ orgId: ORG, siteId: SITE });
    expect(copy.documents.map(document => document.kind)).toEqual(['brief']);
    expect(copy.rules.map(r => r.text).sort()).toEqual(['NOTEBOOK-MARKER rule', 'Replacement']);
    await applyNotebookCopy({ orgId: ORG, siteId: 'copy' }, copy, 'maker@example.com');
    const { NOTEBOOK_RECORD_TYPES } = await import('@typeroll/shared');
    const type = (name: string) => NOTEBOOK_RECORD_TYPES.find(item => item.type === name)!;
    const rules = await listSiteRecords({ orgId: ORG, siteId: 'copy' }, type('rule'), 'admin', { include_superseded: true });
    expect(rules.records.map(r => r.data.text).sort()).toEqual(['NOTEBOOK-MARKER rule', 'Replacement']);
    expect(rules.records[0]!.data.approved_by).toBe('Anna Berg');
    expect((await listSiteRecords({ orgId: ORG, siteId: 'copy' }, type('decision'), 'admin')).records).toEqual([]);
    expect((await listSiteRecords({ orgId: ORG, siteId: 'copy' }, type('question'), 'admin')).records).toEqual([]);
  });
});
