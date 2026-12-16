// Taxonomy tools: each maps onto the v1 taxonomy routes with the term id
// encoded, and only list_/read_ tools are reads.

import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { TyperollClient } from '../src/client.js';
import { taxonomyTools } from '../src/tools/taxonomies.js';
import { menuTools } from '../src/tools/menus.js';
import { effectFor } from '../src/server.js';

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
const tool = (name: string) => taxonomyTools.find(t => t.name === name)!;
const BASE = 'https://example.test/api/v1/sites/mysite';

describe('taxonomy tools', () => {
  it('map onto the taxonomy routes', async () => {
    const { client, siteId, calls } = setup();
    const field = { taxonomy: 'topics', content_type: 'news', field: 'category' };
    await tool('list_taxonomies').handler({ content_type: 'news' } as never, { client, siteId });
    await tool('read_taxonomy').handler({ taxonomy: 'topics', version: 'redesign' } as never, { client, siteId });
    await tool('create_taxonomy').handler({ label: 'Topics', archive_path: '/topics/{term}/' } as never, { client, siteId });
    await tool('create_taxonomy').handler({ content_type: 'news', field: 'category', dry_run: true } as never, { client, siteId });
    await tool('configure_taxonomy').handler({ taxonomy: 'topics', archive_path: '/subjects/{term}/', dry_run: true } as never, { client, siteId });
    await tool('remove_taxonomy').handler({ taxonomy: 'topics' } as never, { client, siteId });
    await tool('link_taxonomy_field').handler({ ...field, content_type: 'events', dry_run: true, add_missing_terms: true } as never, { client, siteId });
    await tool('unlink_taxonomy_field').handler(field as never, { client, siteId });
    await tool('create_taxonomy_term').handler({ taxonomy: 'topics', label: 'Sport', intro: 'Matches.' } as never, { client, siteId });
    await tool('update_taxonomy_term').handler({ taxonomy: 'topics', term_id: 'Sport & games', slug: 'sport', seo_description: null } as never, { client, siteId });
    await tool('delete_taxonomy_term').handler({ taxonomy: 'topics', term_id: 'Sport & games' } as never, { client, siteId });
    await tool('reorder_taxonomy_terms').handler({ taxonomy: 'topics', term_ids: ['b', 'a'] } as never, { client, siteId });
    expect(calls.map(call => [call.method, call.url.replace(BASE, ''), call.body])).toEqual([
      ['GET', '/taxonomies?content_type=news', null],
      ['GET', '/taxonomies/topics?version=redesign', null],
      ['POST', '/taxonomies', { label: 'Topics', archive_path: '/topics/{term}/' }],
      ['POST', '/taxonomies', { content_type: 'news', field: 'category', dry_run: true }],
      ['PATCH', '/taxonomies/topics', { archive_path: '/subjects/{term}/', dry_run: true }],
      ['DELETE', '/taxonomies/topics', null],
      ['PUT', '/taxonomies/topics/fields/events/category', { dry_run: true, add_missing_terms: true }],
      ['DELETE', '/taxonomies/topics/fields/news/category', null],
      ['POST', '/taxonomies/topics/terms', { label: 'Sport', intro: 'Matches.' }],
      ['PATCH', '/taxonomies/topics/terms/Sport%20%26%20games', { slug: 'sport', seo_description: null }],
      ['DELETE', '/taxonomies/topics/terms/Sport%20%26%20games', null],
      ['PUT', '/taxonomies/topics/order', { term_ids: ['b', 'a'] }],
    ]);
    expect(calls[0]!.url.startsWith(BASE)).toBe(true);
  });
  it('report a refused delete with its code and the Pages that use the term', async () => {
    const { client, siteId } = setup(() => json({ error: 'In use', code: 'term_in_use', details: { total: 1, pages: [{ page_id: 'p1', title: 'Match' }] } }, 409));
    const result = await tool('delete_taxonomy_term').handler({ taxonomy: 'topics', term_id: 'Sport' } as never, { client, siteId }) as { isError?: boolean; content: Array<{ text: string }> };
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain('term_in_use');
    expect(result.content[0]!.text).toContain('p1');
  });
  it('are reads only when they list or read', () => {
    expect(taxonomyTools.map(t => [t.name, effectFor(t.name)])).toEqual([
      ['list_taxonomies', 'read'], ['read_taxonomy', 'read'], ['create_taxonomy', 'write'], ['configure_taxonomy', 'write'], ['remove_taxonomy', 'write'],
      ['link_taxonomy_field', 'write'], ['unlink_taxonomy_field', 'write'],
      ['create_taxonomy_term', 'write'], ['update_taxonomy_term', 'write'], ['delete_taxonomy_term', 'write'], ['reorder_taxonomy_terms', 'write'],
    ]);
  });
  it('send a term\'s own blocks and accept null to clear them', async () => {
    const { client, siteId, calls } = setup();
    const target = { taxonomy: 'topics' };
    const blocks = [{ type: 'core/heading', data: { text: 'Sport' } }];
    const create = z.object(tool('create_taxonomy_term').inputSchema!);
    const update = z.object(tool('update_taxonomy_term').inputSchema!);
    expect(create.parse({ ...target, label: 'Sport', blocks_before: blocks }).blocks_before).toEqual(blocks);
    expect(update.parse({ ...target, term_id: 'sport', blocks_after: null }).blocks_after).toBeNull();
    expect(() => update.parse({ ...target, term_id: 'sport', blocks_before: 'text' })).toThrow();
    await tool('create_taxonomy_term').handler({ ...target, label: 'Sport', blocks_before: blocks } as never, { client, siteId });
    await tool('update_taxonomy_term').handler({ ...target, term_id: 'sport', blocks_before: null, blocks_after: blocks } as never, { client, siteId });
    expect(calls.map(call => call.body)).toEqual([{ label: 'Sport', blocks_before: blocks }, { blocks_before: null, blocks_after: blocks }]);
  });
  it('let menus hold a terms item', () => {
    const schema = z.object(menuTools.find(t => t.name === 'add_menu_item')!.inputSchema!);
    const input = { menu_id: 'main', item: { type: 'terms', taxonomy: 'topics' } };
    expect(schema.parse(input)).toMatchObject(input);
  });
});
