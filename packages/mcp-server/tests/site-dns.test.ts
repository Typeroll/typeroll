// Site DNS records over MCP: each tool maps to one REST call, the record
// version travels as record_version (never the site's `version` parameter),
// configuration needs admin effect, and records follow the `dns` capability
// when the connection reports capabilities.

import { describe, expect, it } from 'vitest';
import { TyperollClient } from '../src/client.js';
import { dnsTools } from '../src/tools/dns.js';
import { effectFor, toolAllowed, TOOL_CAPABILITY } from '../src/server.js';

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

const tool = (name: string) => {
  const found = dnsTools.find(item => item.name === name);
  if (!found) throw new Error(`Tool ${name} not found`);
  return found;
};
const ID = 'a'.repeat(32);

describe('site DNS tools', () => {
  it('call the site DNS API', async () => {
    const { client, calls, siteId } = setup();
    await tool('read_site_dns').handler({} as never, { client, siteId });
    await tool('list_site_dns_records').handler({} as never, { client, siteId });
    await tool('create_site_dns_record').handler({ type: 'TXT', name: '_dmarc', content: 'v=DMARC1; p=none' } as never, { client, siteId });
    await tool('update_site_dns_record').handler({ record_id: ID, record_version: 'v1', type: 'TXT', name: '_dmarc', content: 'v=DMARC1; p=reject' } as never, { client, siteId });
    await tool('delete_site_dns_record').handler({ record_id: ID, record_version: 'v2' } as never, { client, siteId });
    await tool('read_site_dns_audit').handler({ limit: 20 } as never, { client, siteId });
    await tool('configure_site_dns').handler({ revision: 'r', enabled: true } as never, { client, siteId });
    await tool('list_organization_site_dns').handler({} as never, { client, siteId });
    await tool('set_organization_dns_protection').handler({ revision: 'r', apply_preset: 'email' } as never, { client, siteId });
    expect(calls.map(call => `${call.method} ${new URL(call.url).pathname}${new URL(call.url).search}`)).toEqual([
      'GET /api/v1/sites/shop/dns',
      'GET /api/v1/sites/shop/dns/records',
      'POST /api/v1/sites/shop/dns/records',
      `PATCH /api/v1/sites/shop/dns/records/${ID}`,
      `DELETE /api/v1/sites/shop/dns/records/${ID}?record_version=v2`,
      'GET /api/v1/sites/shop/dns/audit?limit=20',
      'PUT /api/v1/sites/shop/dns/settings',
      'GET /api/v1/organization/dns',
      'PUT /api/v1/organization/dns',
    ]);
    expect(JSON.parse(calls[3].body!)).toEqual({ record_version: 'v1', type: 'TXT', name: '_dmarc', content: 'v=DMARC1; p=reject' });
  });

  it('configuration and the organization overview need admin effect; records read and write', () => {
    for (const name of ['configure_site_dns', 'list_organization_site_dns', 'set_organization_dns_protection']) expect(effectFor(name), name).toBe('admin');
    for (const name of ['read_site_dns', 'list_site_dns_records', 'read_site_dns_audit']) expect(effectFor(name), name).toBe('read');
    for (const name of ['create_site_dns_record', 'update_site_dns_record', 'delete_site_dns_record']) expect(effectFor(name), name).toBe('write');
  });

  it('records follow `dns` when the connection reports capabilities', () => {
    for (const name of ['read_site_dns', 'list_site_dns_records', 'create_site_dns_record', 'update_site_dns_record', 'delete_site_dns_record', 'read_site_dns_audit']) {
      expect(TOOL_CAPABILITY[name], name).toBe('dns');
    }
    expect(toolAllowed('create_site_dns_record', effectFor('create_site_dns_record'), 'read', false, ['dns'])).toBe(true);
    expect(toolAllowed('create_site_dns_record', effectFor('create_site_dns_record'), 'admin', false, ['publish', 'forms'])).toBe(false);
    expect(toolAllowed('list_site_dns_records', effectFor('list_site_dns_records'), 'read')).toBe(true);
    expect(toolAllowed('configure_site_dns', effectFor('configure_site_dns'), 'write', false, ['dns'])).toBe(false);
  });
});
