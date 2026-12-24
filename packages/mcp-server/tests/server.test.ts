// Regression guard for the delivery of server-level instructions.
//
// The MCP `instructions` string is the one channel that reaches EVERY
// consumer automatically (Claude Code stdio + the hosted connector) at
// connect time. If buildServer stops setting it, agents silently lose the
// operating manual — so we assert it's wired and carries the key directives.

import { describe, it, expect } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ALL_TOOLS, buildServer, SERVER_INSTRUCTIONS } from '../src/server.js';
import { COMPACT_INSTRUCTIONS } from '../src/compact-tools.js';
import { TyperollClient } from '../src/client.js';

const client = new TyperollClient({ baseUrl: 'https://unused.test', apiKey: 'typeroll_live_x_y' });

function instructionsOf(server: unknown): string | undefined {
  // McpServer.server is public; _instructions is private — reach it for the
  // assertion (this is a regression guard, not production code).
  const inner = (server as { server?: unknown }).server as { _instructions?: string } | undefined;
  return inner?._instructions;
}

describe('server instructions delivery', () => {
  it('buildServer attaches the operating manual (single-site)', () => {
    const server = buildServer({ client, fixedSiteId: 'site1' });
    expect(instructionsOf(server)).toBe(SERVER_INSTRUCTIONS);
  });

  it('buildServer attaches it in multi-site mode too', () => {
    const server = buildServer({
      client,
      allowedSites: [{ siteId: 'a', permission: 'admin' }],
    });
    expect(instructionsOf(server)).toBe(SERVER_INSTRUCTIONS);
  });

  it('the manual points agents at the key runtime entry points', () => {
    // These are the directives that make the rest of the surface discoverable;
    // keep them present so the delivery stays meaningful.
    expect(SERVER_INSTRUCTIONS).toMatch(/list_skills/);
    expect(SERVER_INSTRUCTIONS).toMatch(/create_branch/);
    expect(SERVER_INSTRUCTIONS).toMatch(/Discover before you write/i);
  });
});

// A personal connection is told to carry site_context, and an agent cannot
// tell from a tool's name whether it acts on a site. Tools that act on none
// take the argument and ignore it; they do not refuse the call.
describe('site_context on a personal connection', () => {
  async function connect(toolMode: 'full' | 'compact' = 'full') {
    const calls: Array<{ url: string; organization: string | null }> = [];
    const resolved: string[] = [];
    const api = new TyperollClient({
      baseUrl: 'https://portal.test', apiKey: 'typeroll_live_x_y',
      fetchImpl: async (url, init) => {
        calls.push({ url: String(url), organization: new Headers(init?.headers).get('x-typeroll-organization') });
        return Response.json({ sites: [], organizations: [] });
      },
    });
    const server = buildServer({ client: api, toolMode, selection: {
      select: async () => ({ site_context: 'ctx' }),
      resolve: async context => { resolved.push(context); return { client: api, siteId: 'mysite', permission: 'admin' }; },
    } });
    const mcp = new Client({ name: 'site-context-test', version: '1' });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(a); await mcp.connect(b);
    return { mcp, calls, resolved };
  }
  const siteless = ALL_TOOLS.filter(tool => tool.noSite).map(tool => tool.name);

  it('is accepted, optional and ignored by every tool that acts on no site', async () => {
    const { mcp, calls, resolved } = await connect();
    const { tools } = await mcp.listTools();
    expect(siteless.length).toBeGreaterThan(50);
    for (const name of siteless) {
      const schema = tools.find(tool => tool.name === name)!.inputSchema as { properties?: Record<string, { description?: string }>; required?: string[] };
      expect(schema.properties?.site_context?.description, name).toContain('ignored');
      expect(schema.required ?? [], name).not.toContain('site_context');
    }
    for (const [name, args] of [['list_skills', {}], ['read_guide', { sections_only: true }], ['read_skill', { name: 'tr-new-site' }], ['list_sites', {}]] as const) {
      for (const extra of [{}, { site_context: 'ctx' }]) {
        const result = await mcp.callTool({ name, arguments: { ...args, ...extra } });
        expect(result.isError, `${name} ${JSON.stringify(extra)}`).not.toBe(true);
      }
    }
    // An organization tool still needs its organization, and the context does not stand in for it.
    expect((await mcp.callTool({ name: 'create_site', arguments: { name: 'Acme', organization_id: 'org1', site_context: 'ctx' } })).isError).not.toBe(true);
    expect((await mcp.callTool({ name: 'create_site', arguments: { name: 'Acme', site_context: 'ctx' } })).isError).toBe(true);
    expect(resolved).toEqual([]);
    expect(calls.map(call => call.url)).toEqual(['https://portal.test/api/v1/sites', 'https://portal.test/api/v1/sites', 'https://portal.test/api/v1/sites']);
    await mcp.close();
  });

  it('stays required on site tools and reaches them through the compact wrappers', async () => {
    const { mcp, resolved } = await connect('compact');
    const call = (name: string, args: Record<string, unknown>) => mcp.callTool({ name: 'call_read_tool', arguments: { name, arguments: args } });
    expect((await call('list_skills', { site_context: 'ctx' })).isError).not.toBe(true);
    expect((await call('get_site', {})).isError).toBe(true);
    expect((await call('get_site', { site_context: 'ctx' })).isError).not.toBe(true);
    expect(resolved).toEqual(['ctx']);
    await mcp.close();
  });

  it('is described the same way in the connection instructions', () => {
    const server = buildServer({ client, selection: { select: async () => ({}), resolve: async () => ({ client, siteId: 's', permission: 'read' }) } });
    const text = instructionsOf(server)!;
    expect(text).toContain('site_context on every call that works on that site');
    expect(text).toContain('accept site_context and ignore it');
    expect(SERVER_INSTRUCTIONS).toContain('tools that act on no site ignore it');
  });
});

describe('what the instructions say about a first publication', () => {
  it('names the readiness tool in the full and compact instructions', () => {
    for (const text of [SERVER_INSTRUCTIONS, COMPACT_INSTRUCTIONS]) expect(text).toContain('read_publishing_readiness');
    expect(SERVER_INSTRUCTIONS).not.toContain('org-scoped key, create_site');
  });
});
