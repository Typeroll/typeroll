// Demo sites through MCP: create_site sends the kind, list_sites filters by
// it on the server, and promote_demo_site posts to the promote route with the
// same (admin) effect as archive_site. Every call is a recorded fetch.

import { describe, expect, it } from 'vitest';
import { TyperollClient } from '../src/client.js';
import { siteTools } from '../src/tools/sites.js';
import { effectFor } from '../src/server.js';

interface Recorded { method: string; url: string; body: string | null }

function setup(response: unknown, status = 200) {
  const calls: Recorded[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    calls.push({ method: init?.method ?? 'GET', url, body: typeof init?.body === 'string' ? init.body : null });
    return new Response(JSON.stringify(response), { status, headers: { 'content-type': 'application/json' } });
  };
  return { client: new TyperollClient({ baseUrl: 'https://example.test', apiKey: 'typeroll_live_aaaa_bbbb', fetchImpl }), siteId: 'pitch', calls };
}

const tool = (name: string) => siteTools.find(item => item.name === name)!;

describe('demo sites tools', () => {
  it('create_site sends kind "demo" and leaves it out when not given', async () => {
    const { client, siteId, calls } = setup({ id: 'pitch', site: { id: 'pitch', kind: 'demo' } }, 201);
    await tool('create_site').handler({ name: 'Pitch', kind: 'demo' } as never, { client, siteId });
    await tool('create_site').handler({ name: 'Copy', kind: 'demo', from_site_id: 'client-a' } as never, { client, siteId });
    await tool('create_site').handler({ name: 'Real' } as never, { client, siteId });
    expect(calls.map(call => JSON.parse(String(call.body)))).toEqual([
      { name: 'Pitch', kind: 'demo' },
      { name: 'Copy', kind: 'demo', from: { site_id: 'client-a' } },
      { name: 'Real' },
    ]);
    expect(tool('create_site').description).toContain('promote_demo_site');
  });

  it('list_sites filters by kind on the server and pages the result', async () => {
    const sites = [{ id: 'a', kind: 'demo' }, { id: 'b', kind: 'demo' }, { id: 'c', kind: 'demo' }];
    const { client, siteId, calls } = setup({ sites });
    const result = await tool('list_sites').handler({ offset: 0, limit: 2, kind: 'demo' } as never, { client, siteId });
    await tool('list_sites').handler({ offset: 0, limit: 20 } as never, { client, siteId });
    expect(calls.map(call => call.url)).toEqual(['https://example.test/api/v1/sites?kind=demo', 'https://example.test/api/v1/sites']);
    expect(JSON.parse(result.content[0].text)).toEqual({ sites: sites.slice(0, 2), total: 3, next_offset: 2 });
    expect(tool('list_sites').description).toContain('kind');
  });

  it('list_sites passes on where the caller may create a Site', async () => {
    const sites = [{ id: 'a', kind: 'site', can: { write: true, publish: false, media: true, assistant: false } }];
    const organizations = [{ id: 'org', can_create_sites: true }];
    const { client, siteId } = setup({ sites, organizations });
    const result = await tool('list_sites').handler({ offset: 0, limit: 20 } as never, { client, siteId });
    expect(JSON.parse(result.content[0].text)).toEqual({ sites, total: 1, next_offset: null, organizations });
    expect(tool('list_sites').description).toContain('can_create_sites');
  });

  it('promote_demo_site posts to the promote route and needs admin, like archive_site', async () => {
    const { client, siteId, calls } = setup({ site: 'pitch', kind: 'site', promoted: true });
    const result = await tool('promote_demo_site').handler({} as never, { client, siteId });
    expect(result.isError).toBeFalsy();
    expect(calls).toEqual([{ method: 'POST', url: 'https://example.test/api/v1/sites/pitch/promote', body: null }]);
    expect(effectFor('promote_demo_site')).toBe(effectFor('archive_site'));
    expect(effectFor('promote_demo_site')).toBe('admin');
    expect(tool('promote_demo_site').description).toMatch(/cannot be undone/);
  });

  it('get_site documents the kind it reports', () => {
    expect(tool('get_site').description).toContain('kind (site|demo)');
  });
});
