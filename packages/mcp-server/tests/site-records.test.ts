// Site record and notebook tools: their tiers, the REST calls behind them,
// read_site_instructions with the notebook (and without it on an older
// portal), and compact connections reaching them through the call_* tools.

import { afterEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { TyperollClient } from '../src/client.js';
import { notebookTools, siteRecordTools } from '../src/tools/site-records.js';
import { settingsTools } from '../src/tools/settings.js';
import { buildServer, effectFor, SERVER_INSTRUCTIONS, toolAllowed } from '../src/server.js';
import { COMPACT_INSTRUCTIONS } from '../src/compact-tools.js';

interface Recorded { method: string; url: string; body: unknown }

function setup(responder: (req: Recorded) => Response = () => json({ ok: true })) {
  const calls: Recorded[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const call = { method: init?.method ?? 'GET', url: String(input), body: typeof init?.body === 'string' ? JSON.parse(init.body) : null };
    calls.push(call);
    return responder(call);
  };
  return { client: new TyperollClient({ baseUrl: 'https://example.test', apiKey: 'typeroll_live_aaaa_bbbb', fetchImpl }), siteId: 'mysite', calls };
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const tool = (name: string) => [...notebookTools, ...siteRecordTools, ...settingsTools].find(t => t.name === name)!;
const text = (result: { content: Array<{ text: string }> }) => JSON.parse(result.content[0]!.text);
const BASE = 'https://example.test/api/v1/sites/mysite';

const READS = ['list_site_record_types', 'list_site_records', 'read_site_record', 'read_notebook_document', 'list_notebook_entries', 'list_notebook_revisions'];
const WRITES = ['add_site_record', 'update_site_record', 'update_notebook_document', 'add_notebook_entry', 'update_notebook_entry'];

describe('site record and notebook tools', () => {
  it('classifies reads, writes and the admin restore', () => {
    expect(READS.map(effectFor)).toEqual(READS.map(() => 'read'));
    expect(WRITES.map(effectFor)).toEqual(WRITES.map(() => 'write'));
    expect(effectFor('restore_notebook_revision')).toBe('admin');
    // A viewer reads the notebook and cannot write it; an editor writes but does not restore.
    expect(toolAllowed('list_notebook_entries', 'read', 'read')).toBe(true);
    expect(toolAllowed('add_notebook_entry', 'write', 'read')).toBe(false);
    expect(toolAllowed('add_notebook_entry', 'write', 'write')).toBe(true);
    expect(toolAllowed('restore_notebook_revision', 'admin', 'write', true)).toBe(false);
  });

  it('maps every tool onto the records and notebook routes', async () => {
    const { client, siteId, calls } = setup();
    const deps = { client, siteId };
    await tool('list_site_record_types').handler({ namespace: 'notebook' } as never, deps);
    await tool('list_site_records').handler({ namespace: 'com.example.app', type: 'contact', filter: { verified: true }, limit: 10 } as never, deps);
    await tool('read_site_record').handler({ namespace: 'notebook', type: 'rule', record_id: 'r1' } as never, deps);
    await tool('add_site_record').handler({ namespace: 'notebook', type: 'source', data: { title: 'T', url: 'https://example.com' }, page_id: 'home' } as never, deps);
    await tool('update_site_record').handler({ namespace: 'notebook', type: 'question', record_id: 'q1', data: { status: 'answered' }, expected_updated_at: 'T1' } as never, deps);
    await tool('read_notebook_document').handler({ kind: 'voice', section: 'Voice and tone' } as never, deps);
    await tool('list_notebook_entries').handler({ kind: 'question', filter: { status: 'open' }, page_id: 'about', include_superseded: true, cursor: 'c1' } as never, deps);
    await tool('update_notebook_document').handler({ kind: 'brief', section: 'Purpose and audience', content: 'Families' } as never, deps);
    await tool('add_notebook_entry').handler({ kind: 'rule', data: { text: 'No jargon', area: 'writing', approved_by: 'Anna' }, supersedes: 'r0' } as never, deps);
    await tool('update_notebook_entry').handler({ kind: 'rule', entry_id: 'r0', data: { superseded_by: 'r1' } } as never, deps);
    await tool('list_notebook_revisions').handler({ kind: 'brief' } as never, deps);
    await tool('list_notebook_revisions').handler({ kind: 'rule', entry_id: 'r0', revision_id: 'v1' } as never, deps);
    await tool('restore_notebook_revision').handler({ kind: 'brief', revision_id: 'v2' } as never, deps);
    expect(calls).toEqual([
      { method: 'GET', url: `${BASE}/records?namespace=notebook`, body: null },
      { method: 'GET', url: `${BASE}/records/com.example.app/contact?limit=10&filter.verified=true`, body: null },
      { method: 'GET', url: `${BASE}/records/notebook/rule/r1`, body: null },
      { method: 'POST', url: `${BASE}/records/notebook/source`, body: { data: { title: 'T', url: 'https://example.com' }, page_id: 'home' } },
      { method: 'PATCH', url: `${BASE}/records/notebook/question/q1`, body: { data: { status: 'answered' }, expected_updated_at: 'T1' } },
      { method: 'GET', url: `${BASE}/notebook/documents/voice?section=Voice+and+tone`, body: null },
      { method: 'GET', url: `${BASE}/records/notebook/question?page_id=about&cursor=c1&include_superseded=true&filter.status=open`, body: null },
      { method: 'PATCH', url: `${BASE}/notebook/documents/brief`, body: { section: 'Purpose and audience', content: 'Families' } },
      { method: 'POST', url: `${BASE}/records/notebook/rule`, body: { data: { text: 'No jargon', area: 'writing', approved_by: 'Anna' }, supersedes: 'r0' } },
      { method: 'PATCH', url: `${BASE}/records/notebook/rule/r0`, body: { data: { superseded_by: 'r1' } } },
      { method: 'GET', url: `${BASE}/records/notebook/brief/default/revisions`, body: null },
      { method: 'GET', url: `${BASE}/records/notebook/rule/r0/revisions/v1`, body: null },
      { method: 'POST', url: `${BASE}/records/notebook/brief/default/revisions/v2/restore`, body: {} },
    ]);
  });

  it('reports refused writes with their paths and how to recover', async () => {
    const invalid = setup(() => json({ error: 'not saved', code: 'record_invalid', details: { errors: [{ path: 'approved_by', message: 'is required' }] } }, 400));
    const out = await tool('add_notebook_entry').handler({ kind: 'rule', data: { text: 'x', area: 'writing' } } as never, { client: invalid.client, siteId: 'mysite' });
    expect(out.isError).toBe(true);
    expect(text(out as never)).toMatchObject({ status: 400, errors: [{ path: 'approved_by' }] });
    const log = setup(() => json({ error: 'append-only', code: 'record_append_only' }, 409));
    expect(text(await tool('update_notebook_entry').handler({ kind: 'log', entry_id: 'l1', data: { summary: 'x' } } as never, { client: log.client, siteId: 'mysite' }) as never).hint).toMatch(/add a new one/);
  });

  it('returns the notebook with read_site_instructions and keeps the existing fields', async () => {
    const notebook = { index: [{ kind: 'rule', count: 1 }], active_rules: [{ id: 'r1', data: { text: 'No jargon' } }], active_rules_truncated: false, voice: { markdown: '## Voice and tone\n\nWarm.\n', exists: true } };
    const { client, calls } = setup(req => req.url.endsWith('/notebook')
      ? json(notebook)
      : json({ settings: { agent_instructions: 'Be kind', seo_review: { forbidden_markers: ['TODO'] } } }));
    const result = text(await tool('read_site_instructions').handler({ version: 'branch' } as never, { client, siteId: 'mysite' }) as never);
    expect(result).toEqual({
      instructions: 'Be kind', editorial_constraints: { forbidden_markers: ['TODO'] },
      active_rules: notebook.active_rules, active_rules_truncated: false, voice: notebook.voice, notebook: { index: notebook.index },
      page_building: expect.stringContaining('body_html'),
    });
    expect(result.page_building).toContain('approval: { approved_by, reason }');
    const off = setup(req => req.url.endsWith('/notebook') ? json(notebook) : json({ settings: { allow_html_block: false } }));
    expect(text(await tool('read_site_instructions').handler({} as never, { client: off.client, siteId: 'mysite' }) as never).page_building)
      .toContain('turned the raw HTML block (core/html) off');
    // The notebook belongs to the Site, not to a version.
    expect(calls.map(call => call.url)).toEqual([`${BASE}/settings?version=branch`, `${BASE}/notebook`]);
    const older = setup(req => req.url.endsWith('/notebook') ? json({ error: 'Not found' }, 404) : json({ settings: { agent_instructions: 'Be kind' } }));
    expect(text(await tool('read_site_instructions').handler({} as never, { client: older.client, siteId: 'mysite' }) as never)).toMatchObject({ instructions: 'Be kind', active_rules: [], notebook: null });
  });

  it('tells agents to read the instructions first and record what is confirmed in the notebook', () => {
    expect(SERVER_INSTRUCTIONS).toMatch(/read_site_instructions first \(right after\s+select_site\)/);
    expect(SERVER_INSTRUCTIONS).toContain('add_notebook_entry');
    expect(COMPACT_INSTRUCTIONS).toContain('call read_site_instructions after selecting the Site');
    expect(COMPACT_INSTRUCTIONS).toContain('add_notebook_entry');
  });
});

describe('compact connections', () => {
  const connections: Client[] = [];
  afterEach(async () => { await Promise.all(connections.splice(0).map(client => client.close())); });

  async function connect(permission: 'read' | 'write' | 'admin') {
    const { client: api, calls } = setup(() => json({ ok: true }));
    const server = buildServer({ client: api, allowedSites: [{ siteId: 'mysite', permission }], toolMode: 'compact' });
    const client = new Client({ name: 'compact-notebook', version: '1' });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(a); await client.connect(b); connections.push(client);
    return { client, calls };
  }

  it('finds the notebook tools and calls each through the endpoint of its tier', async () => {
    const { client, calls } = await connect('admin');
    const found = JSON.parse((await client.callTool({ name: 'search_tools', arguments: { query: 'notebook', limit: 12 } }) as any).content[0].text);
    expect(found.tools.map((t: { name: string }) => t.name)).toEqual(expect.arrayContaining(['read_notebook_document', 'list_notebook_entries', 'add_notebook_entry', 'restore_notebook_revision']));
    expect((await client.callTool({ name: 'call_read_tool', arguments: { name: 'list_notebook_entries', arguments: { site_id: 'mysite', kind: 'rule' } } })).isError).toBeFalsy();
    expect((await client.callTool({ name: 'call_write_tool', arguments: { name: 'add_notebook_entry', arguments: { site_id: 'mysite', kind: 'log', data: { summary: 'x' } } } })).isError).toBeFalsy();
    expect((await client.callTool({ name: 'call_write_tool', arguments: { name: 'restore_notebook_revision', arguments: { site_id: 'mysite', kind: 'brief', revision_id: 'v1' } } })).isError).toBe(true);
    expect((await client.callTool({ name: 'call_admin_tool', arguments: { name: 'restore_notebook_revision', arguments: { site_id: 'mysite', kind: 'brief', revision_id: 'v1' } } })).isError).toBeFalsy();
    expect((await client.callTool({ name: 'call_read_tool', arguments: { name: 'list_site_record_types', arguments: { site_id: 'mysite' } } })).isError).toBeFalsy();
    expect(calls.map(call => `${call.method} ${new URL(call.url).pathname}`)).toEqual([
      'GET /api/v1/sites/mysite/records/notebook/rule',
      'POST /api/v1/sites/mysite/records/notebook/log',
      'POST /api/v1/sites/mysite/records/notebook/brief/default/revisions/v1/restore',
      'GET /api/v1/sites/mysite/records',
    ]);
  });

  it('lets a viewer read the notebook and refuses its writes before any request', async () => {
    const { client, calls } = await connect('read');
    expect((await client.callTool({ name: 'call_read_tool', arguments: { name: 'read_notebook_document', arguments: { site_id: 'mysite', kind: 'brief' } } })).isError).toBeFalsy();
    expect((await client.callTool({ name: 'call_write_tool', arguments: { name: 'add_notebook_entry', arguments: { site_id: 'mysite', kind: 'log', data: { summary: 'x' } } } })).isError).toBe(true);
    expect(calls).toHaveLength(1);
  });
});
