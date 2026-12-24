// Request shapes and permission classes for the block type tools: authoring
// (write), validation and preview (read: they write nothing), starters,
// usage and .tcblocks packages. Each tool is one REST call.

import { afterEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { buildServer, type BuildServerOptions } from '../src/server.js';
import { TyperollClient } from '../src/client.js';
import { blockTypeTools } from '../src/tools/block-types.js';

interface Recorded { url: string; method: string; body: unknown }

const connections: Client[] = [];
afterEach(async () => { await Promise.all(connections.splice(0).map(client => client.close())); });

async function connect(mode: 'full' | 'compact' = 'full', overrides: Partial<BuildServerOptions> = {}, respond: () => Response = () => Response.json({ ok: true })) {
  const calls: Recorded[] = [];
  const api = new TyperollClient({
    baseUrl: 'https://portal.test', apiKey: 'typeroll_live_x_y',
    fetchImpl: async (url, init) => {
      calls.push({ url: String(url), method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : undefined });
      return respond();
    },
  });
  const server = buildServer({ client: api, fixedSiteId: 'site', toolMode: mode, ...overrides });
  const client = new Client({ name: 'block-types-test', version: '1' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a); await client.connect(b); connections.push(client);
  return { client, calls };
}

const definition = {
  name: 'icon_list', label: 'Icon list',
  schema: [{ name: 'items', type: 'array', label: 'Items', fields: [{ name: 'title', type: 'text', label: 'Title' }, { name: 'link', type: 'link', label: 'Link' }] }],
  composition: [{ id: 'list', type: 'core/repeater', data: { items: '{{props.items}}' }, children: [{ id: 't', type: 'core/text', data: { text: '{{item.title}}' } }] }],
};

const cases: Array<[string, Record<string, unknown>, string, string, unknown?]> = [
  ['list_block_type_starters', {}, 'GET', '/api/v1/sites/site/block-types/starters'],
  ['validate_block_type', { definition }, 'POST', '/api/v1/sites/site/block-types/validate', definition],
  ['validate_block_type', { definition: { label: 'New' }, type_id: 'icon_list', version: 'redesign' }, 'POST', '/api/v1/sites/site/block-types/validate?type_id=icon_list&version=redesign', { label: 'New' }],
  ['preview_block_type', { definition, data: { items: [{ title: 'A' }] }, render_version: 4 }, 'POST', '/api/v1/sites/site/block-types/preview', { definition, data: { items: [{ title: 'A' }] }, render_version: 4 }],
  ['preview_block_type', { type_id: 'icon_list' }, 'POST', '/api/v1/sites/site/block-types/preview', { type_id: 'icon_list', definition: {} }],
  ['create_block_type', { ...definition, description: 'Benefits', styles: ':scope { gap: 1rem }' }, 'POST', '/api/v1/sites/site/block-types?origin=ai', { ...definition, description: 'Benefits', styles: ':scope { gap: 1rem }' }],
  ['update_block_type', { type_id: 'icon_list', schema: definition.schema, renames: { 'items.label': 'title' }, confirm_data_loss: true }, 'PATCH', '/api/v1/sites/site/block-types/icon_list', { schema: definition.schema, renames: { 'items.label': 'title' }, confirm_data_loss: true }],
  ['update_block_type', { type_id: 'card', parts: [{ name: 'title', label: 'Title', selector: '.card-title', target: 'heading' }] }, 'PATCH', '/api/v1/sites/site/block-types/card', { parts: [{ name: 'title', label: 'Title', selector: '.card-title', target: 'heading' }] }],
  ['create_block_type', { name: 'card', label: 'Card', template: '<h3 class="card-title">{{title}}</h3>', parts: [{ name: 'title', label: 'Title', selector: '.card-title', target: 'heading', background: 'surface' }] }, 'POST', '/api/v1/sites/site/block-types?origin=ai', { name: 'card', label: 'Card', template: '<h3 class="card-title">{{title}}</h3>', parts: [{ name: 'title', label: 'Title', selector: '.card-title', target: 'heading', background: 'surface' }] }],
  ['delete_block_type', { type_id: 'icon_list' }, 'DELETE', '/api/v1/sites/site/block-types/icon_list'],
  ['find_pages_using_block_type', { type_id: 'icon_list' }, 'GET', '/api/v1/sites/site/block-types/icon_list/usage'],
  ['import_block_types', { zip_base64: 'UEs=', on_conflict: 'rename' }, 'POST', '/api/v1/sites/site/blocks/import', { zip_base64: 'UEs=', on_conflict: 'rename' }],
  ['import_block_types', { zip_base64: 'UEs=' }, 'POST', '/api/v1/sites/site/blocks/import', { zip_base64: 'UEs=' }],
];

describe('block type tools', () => {
  for (const [name, args, method, path, body] of cases) {
    it(`${name} calls ${method} ${path.split('?')[0]}`, async () => {
      const { client, calls } = await connect();
      const result = await client.callTool({ name, arguments: args });
      expect(result.isError).not.toBe(true);
      expect(calls).toHaveLength(1);
      expect(calls[0]!.method).toBe(method);
      expect(calls[0]!.url).toBe(`https://portal.test${path}`);
      if (body !== undefined) expect(calls[0]!.body).toEqual(body);
    });
  }

  it('classifies authoring as write, validation and preview as read', async () => {
    const { client } = await connect('compact');
    const effect = async (name: string) => JSON.parse((await client.callTool({ name: 'describe_tool', arguments: { name } }) as { content: Array<{ text: string }> }).content[0]!.text).effect;
    for (const name of ['create_block_type', 'update_block_type', 'delete_block_type', 'import_block_types']) expect(await effect(name)).toBe('write');
    for (const name of ['validate_block_type', 'preview_block_type', 'list_block_type_starters', 'list_block_types', 'read_block_type', 'find_pages_using_block_type']) expect(await effect(name)).toBe('read');
  });

  it('refuses authoring on a read-only share before any request, but validates and previews', async () => {
    const { client, calls } = await connect('full', { fixedSiteId: undefined, allowedSites: [{ siteId: 'shared', permission: 'read' }] });
    const denied = await client.callTool({ name: 'create_block_type', arguments: { site_id: 'shared', ...definition } });
    expect(denied.isError).toBe(true);
    expect(calls).toEqual([]);
    for (const name of ['validate_block_type', 'preview_block_type']) {
      expect((await client.callTool({ name, arguments: { site_id: 'shared', definition } })).isError).not.toBe(true);
    }
    expect(calls.map(call => call.url)).toEqual([
      'https://portal.test/api/v1/sites/shared/block-types/validate',
      'https://portal.test/api/v1/sites/shared/block-types/preview',
    ]);
  });

  it('passes validation problems through on a 400', async () => {
    const problems = [{ severity: 'error', path: '/schema/0/fields/1/type', message: 'type must be one of …' }];
    const { client } = await connect('full', {}, () => Response.json({ error: '/schema/0/fields/1/type: type must be one of …', problems }, { status: 400 }));
    const result = await client.callTool({ name: 'create_block_type', arguments: definition }) as { isError: boolean; content: Array<{ text: string }> };
    expect(result.isError).toBe(true);
    expect(JSON.parse(result.content[0]!.text)).toMatchObject({ status: 400, body: { problems } });
  });

  it('describes composed and template types, bindings, sections, link fields, scoped CSS and write permission', () => {
    const text = (name: string) => blockTypeTools.find(tool => tool.name === name)!.description;
    for (const needle of ['{{props.title}}', '{{item.title}}', '{{#each items}}', '{{^field}}', '{{#link field class=', 'link (', ':scope', 'WRITE', 'composition']) {
      expect(text('create_block_type')).toContain(needle);
    }
    expect(text('update_block_type')).toContain('renames');
    expect(text('update_block_type')).toContain('confirm_data_loss');
    expect(text('find_pages_using_block_type')).not.toContain('HTML-mode');
    expect(text('find_pages_using_block_type')).toContain('block_types');
    expect(text('read_block_type')).toContain('parts');
    expect(text('read_block_type')).toContain('part_styles');
  });

  const library = {
    block_types: [
      { id: 'core/hero', name: 'hero', label: 'Hero', icon: 'star', category: 'layout', container: false, origin: 'core', created_at: '2026-01-01',
        parts: [{ name: 'heading', label: 'Heading', selector: '.hero-title', target: 'heading' }],
        schema: [{ name: 'title', type: 'text', label: 'Title', required: true, help: 'x'.repeat(400) }, { name: 'image', type: 'image', label: 'Image' }],
        template: '<section>{{title}}</section>', styles: '.hero{}', render_versions: [{ from: 16, template: '<section class="v16">{{title}}</section>', styles: '.hero{color:red}' }] },
      { id: 'core/columns', name: 'columns', label: 'Two columns', category: 'layout', container: 'slots', slot_count: 2, origin: 'core', schema: [], template: '<div>{{slot:0}}</div>' },
      { ...definition, id: 'icon_list', description: 'Benefits with an icon each.', category: 'custom', container: false, origin: 'ai', styles: 'x', styles_compiled: 'y' },
    ],
  };
  const list = async (args: Record<string, unknown>) => {
    const { client } = await connect('full', {}, () => Response.json(library));
    const result = await client.callTool({ name: 'list_block_types', arguments: args }) as { isError?: boolean; content: Array<{ text: string }> };
    expect(result.isError).not.toBe(true);
    return JSON.parse(result.content[0]!.text) as { block_types: Array<Record<string, unknown>>; total: number; not_found?: string[]; next?: string };
  };

  it('list_block_types names each type in a few fields by default', async () => {
    const body = await list({});
    expect(body.block_types).toEqual([
      { id: 'core/hero', label: 'Hero', category: 'layout', origin: 'core', fields: 2, required: ['title'] },
      { id: 'core/columns', label: 'Two columns', category: 'layout', origin: 'core', slot_count: 2, container: 'slots', fields: 0 },
      { id: 'icon_list', label: 'Icon list', description: 'Benefits with an icon each.', category: 'custom', origin: 'ai', composed: true, fields: 1 },
    ]);
    expect(body.total).toBe(3);
    expect(body.next).toContain('detail "schema"');
    expect(body.next).toContain('read_block_type');
  });

  it('list_block_types stays small for a library of the size of the core set', async () => {
    const big = { block_types: Array.from({ length: 90 }, (_, index) => ({ ...library.block_types[0], id: `core/type_${index}`,
      schema: Array.from({ length: 40 }, (_, field) => ({ name: `field_${field}`, type: 'text', label: `Field ${field}`, help: 'h'.repeat(200) })),
      render_versions: [{ from: 16, template: 't'.repeat(5000), styles: 's'.repeat(5000) }] })) };
    const { client } = await connect('full', {}, () => Response.json(big));
    const size = async (args: Record<string, unknown>) => ((await client.callTool({ name: 'list_block_types', arguments: args })) as { content: Array<{ text: string }> }).content[0]!.text.length;
    expect(JSON.stringify(big).length).toBeGreaterThan(1_000_000);
    expect(await size({})).toBeLessThan(20_000);
    expect(await size({ ids: ['core/type_3'], detail: 'schema' })).toBeLessThan(20_000);
  });

  it('list_block_types returns the fields of chosen types without their markup', async () => {
    const body = await list({ ids: ['core/hero', 'icon_list', 'core/nope'], detail: 'schema' });
    expect(body.block_types.map(type => type.id)).toEqual(['core/hero', 'icon_list']);
    expect(body.not_found).toEqual(['core/nope']);
    expect(body.block_types[0]).toMatchObject({ schema: library.block_types[0]!.schema, parts: library.block_types[0]!.parts });
    expect(body.block_types[1]).toMatchObject({ composed: true, schema: definition.schema });
    for (const type of body.block_types) for (const field of ['template', 'styles', 'styles_compiled', 'script', 'composition', 'render_versions']) expect(type).not.toHaveProperty(field);
    expect(body).not.toHaveProperty('next');
  });

  it('list_block_types filters by category and keeps full definitions on request', async () => {
    expect((await list({ category: 'layout' })).block_types.map(type => type.id)).toEqual(['core/hero', 'core/columns']);
    expect((await list({ category: 'media' })).total).toBe(0);
    const full = await list({ ids: ['core/hero'], full: true });
    expect(full.block_types).toEqual([library.block_types[0]]);
    expect((await list({ ids: ['core/hero'], detail: 'full' })).block_types).toEqual([library.block_types[0]]);
    // `detail` wins over the earlier flag.
    expect((await list({ ids: ['core/hero'], detail: 'summary', full: true })).block_types[0]).not.toHaveProperty('schema');
  });

  it('list_block_types describes the summary, the filters and where the fields are', () => {
    const tool = blockTypeTools.find(candidate => candidate.name === 'list_block_types')!;
    for (const needle of ['SUMMARY', 'no field schema', '`ids`', 'detail "schema"', 'read_block_type']) expect(tool.description).toContain(needle);
    expect(tool.description).not.toContain('full field schema');
    expect(Object.keys(tool.inputSchema!).sort()).toEqual(['category', 'detail', 'full', 'ids', 'include_core', 'version']);
  });
});
