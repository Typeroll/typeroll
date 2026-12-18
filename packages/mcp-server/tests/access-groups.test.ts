// Access groups over MCP: listing the Organization's groups, reading a Site's
// group and moving it each map to one REST call; moving needs admin effect
// (the REST route checks admin on the Site and in both groups again), and
// every site-creating tool passes `access_group` through.

import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { TyperollClient } from '../src/client.js';
import { accessTools } from '../src/tools/access.js';
import { siteTools } from '../src/tools/sites.js';
import { workflowTools } from '../src/tools/workflows.js';
import { effectFor, toolAllowed } from '../src/server.js';

interface Recorded { method: string; url: string; body: string | null }

function setup() {
  const calls: Recorded[] = [];
  const client = new TyperollClient({
    baseUrl: 'https://example.test',
    apiKey: 'typeroll_live_aaaa_bbbb',
    fetchImpl: async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      calls.push({ method: init?.method ?? 'GET', url, body: typeof init?.body === 'string' ? init.body : null });
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } });
    },
  });
  return { client, calls, siteId: 'shop' };
}

const find = (name: string) => {
  const found = [...accessTools, ...siteTools, ...workflowTools].find(item => item.name === name);
  if (!found) throw new Error(`Tool ${name} not found`);
  return found;
};
const route = (call: Recorded) => `${call.method} ${new URL(call.url).pathname}`;

describe('access group tools', () => {
  it('call the access group API', async () => {
    const { client, calls, siteId } = setup();
    await find('list_access_groups').handler({} as never, { client, siteId });
    await find('get_site_access_group').handler({} as never, { client, siteId });
    await find('move_site_access_group').handler({ access_group: 'client-acme', reason: 'Client portal' } as never, { client, siteId });
    await find('move_site_access_group').handler({ access_group: null } as never, { client, siteId });
    expect(calls.map(route)).toEqual([
      'GET /api/v1/organization/access-groups',
      'GET /api/v1/sites/shop/access-group',
      'POST /api/v1/sites/shop/access-group',
      'POST /api/v1/sites/shop/access-group',
    ]);
    expect(JSON.parse(calls[2].body!)).toEqual({ access_group: 'client-acme', reason: 'Client portal' });
    expect(JSON.parse(calls[3].body!)).toEqual({ access_group: null });
  });

  it('accept a group id or null and nothing else when moving', () => {
    const schema = z.object(find('move_site_access_group').inputSchema!).strict();
    expect(schema.safeParse({ access_group: 'client-acme' }).success).toBe(true);
    expect(schema.safeParse({ access_group: null }).success).toBe(true);
    expect(schema.safeParse({}).success).toBe(false);
    expect(schema.safeParse({ access_group: '../other' }).success).toBe(false);
    expect(schema.safeParse({ access_group: 'a', reason: 'x'.repeat(501) }).success).toBe(false);
  });

  it('read with read effect and move with admin effect', () => {
    expect(effectFor('list_access_groups')).toBe('read');
    expect(effectFor('get_site_access_group')).toBe('read');
    expect(effectFor('move_site_access_group')).toBe('admin');
    expect(toolAllowed('move_site_access_group', 'admin', 'write', true)).toBe(false);
    expect(toolAllowed('move_site_access_group', 'admin', 'admin')).toBe(true);
  });

  it('pass access_group through every site-creating tool', async () => {
    const { client, calls, siteId } = setup();
    await find('create_site').handler({ name: 'Acme', access_group: 'client-acme' } as never, { client, siteId });
    await find('create_site_and_plan').handler({ name: 'Acme', business_description: 'Bakery', access_group: 'client-acme' } as never, { client, siteId });
    await find('create_site_and_migrate').handler({ name: 'Acme', wp_url: 'https://old.example.test', access_group: null } as never, { client, siteId });
    await find('create_site').handler({ name: 'Plain' } as never, { client, siteId });
    expect(calls.map(route)).toEqual(['POST /api/v1/sites', 'POST /api/v1/sites/create-and-plan', 'POST /api/v1/sites/create-and-migrate', 'POST /api/v1/sites']);
    expect(JSON.parse(calls[0].body!)).toEqual({ name: 'Acme', access_group: 'client-acme' });
    expect(JSON.parse(calls[1].body!)).toMatchObject({ access_group: 'client-acme' });
    expect(JSON.parse(calls[2].body!)).toMatchObject({ access_group: null });
    expect(JSON.parse(calls[3].body!)).toEqual({ name: 'Plain' });
  });
});
