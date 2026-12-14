// Handover tools: get_site_handover reads SiteSettings.handover through the
// v1 settings route; set_site_handover changes the parts it names and writes
// the whole object back. Effects follow Core: anyone reads, only design
// rights (administrators and builders) write. Offline.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { TyperollClient } from '../src/client.js';
import { handoverTools, MAX_HANDOVER_ITEMS } from '../src/tools/handover.js';
import { buildServer, DESIGN_TOOLS, effectFor, toolAllowed } from '../src/server.js';
import type { ToolEffect } from '../src/compact-tools.js';

interface Recorded { method: string; url: string; body: unknown }
const SETTINGS = 'https://example.test/api/v1/sites/mysite/settings';
const tool = (name: string) => handoverTools.find(t => t.name === name)!;
const text = (result: { content: Array<{ text: string }> }) => JSON.parse(result.content[0]!.text);
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** A settings document behind GET/PATCH /settings, replacing `handover` whole as the route does. */
function settingsServer(initial: Record<string, unknown> | null = null) {
  let handover: unknown = initial ?? undefined;
  const calls: Recorded[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const call = { method: init?.method ?? 'GET', url: String(input), body: typeof init?.body === 'string' ? JSON.parse(init.body) : null };
    calls.push(call);
    if (call.method === 'GET') return json({ settings: { site_name: 'Client', ...(handover ? { handover } : {}) } });
    handover = (call.body as { handover: unknown }).handover ?? undefined;
    return json({ ok: true, updated_fields: ['handover'] });
  };
  return { client: new TyperollClient({ baseUrl: 'https://example.test', apiKey: 'typeroll_live_aaaa_bbbb', fetchImpl }), calls, stored: () => handover };
}
const schema = (name: string) => z.object(tool(name).inputSchema!).strict();
const item = (n: number) => ({ id: `item-${n}`, label: `Item ${n}` });

afterEach(() => { vi.useRealTimers(); });

describe('handover tool registration', () => {
  it('reads with read permission and writes with design rights', () => {
    expect(effectFor('get_site_handover')).toBe('read');
    expect(effectFor('set_site_handover')).toBe('admin');
    expect(DESIGN_TOOLS.has('set_site_handover')).toBe(true);
    const allowed = (name: string, permission: ToolEffect, design = false) => toolAllowed(name, effectFor(name), permission, design);
    // A viewer or editor reads it, as on the site overview.
    expect(allowed('get_site_handover', 'read')).toBe(true);
    // Administrators and builders write it; editors and viewers do not.
    expect(allowed('set_site_handover', 'admin')).toBe(true);
    expect(allowed('set_site_handover', 'write', true)).toBe(true);
    expect(allowed('set_site_handover', 'write')).toBe(false);
    expect(allowed('set_site_handover', 'read', true)).toBe(false);
  });

  it('tells agents to confirm before locking or handing over', () => {
    const description = tool('set_site_handover').description;
    for (const needle of ['Confirm with the user', 'lock_structure', 'hand_over', 'reopen', 'remove', 'design rights', 'structure_locked', 'get_site_handover'])
      expect(description).toContain(needle);
  });

  it('registers both tools in full and compact mode and keeps a personal editor connection from writing', async () => {
    const { client: api, calls } = settingsServer({ checklist: [item(1)] });
    const connect = async (permission: ToolEffect, design = false) => {
      const server = buildServer({ client: api, toolMode: 'compact', selection: { select: async () => ({}), resolve: async () => ({ client: api, siteId: 'mysite', permission, design }) } });
      const client = new Client({ name: 'handover-test', version: '1' });
      const [a, b] = InMemoryTransport.createLinkedPair();
      await server.connect(a); await client.connect(b);
      return client;
    };
    const full = buildServer({ client: api, fixedSiteId: 'mysite' });
    const fullClient = new Client({ name: 'handover-full', version: '1' });
    const [fa, fb] = InMemoryTransport.createLinkedPair();
    await full.connect(fa); await fullClient.connect(fb);
    const { tools } = await fullClient.listTools();
    const set = tools.find(t => t.name === 'set_site_handover')!;
    expect(tools.some(t => t.name === 'get_site_handover')).toBe(true);
    expect(set.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    expect(Object.keys((set.inputSchema as { properties: object }).properties).sort()).toEqual(['action', 'checklist', 'lock_structure', 'start_page', 'version']);
    await fullClient.close();

    const viewer = await connect('read');
    const read = await viewer.callTool({ name: 'call_read_tool', arguments: { name: 'get_site_handover', arguments: { site_context: 'ctx' } } });
    expect(read.isError).not.toBe(true);
    expect(text(read as never)).toMatchObject({ exists: true, checklist: [item(1)] });
    expect((await viewer.callTool({ name: 'call_write_tool', arguments: { name: 'set_site_handover', arguments: { site_context: 'ctx', lock_structure: true } } })).isError).toBe(true);
    await viewer.close();

    const editor = await connect('write');
    const refused = await editor.callTool({ name: 'call_admin_tool', arguments: { name: 'set_site_handover', arguments: { site_context: 'ctx', lock_structure: true } } });
    expect(refused.isError).toBe(true);
    expect((refused.content as Array<{ text: string }>)[0]!.text).toContain('requires admin permission');
    await editor.close();
    expect(calls.map(call => call.method)).toEqual(['GET']);

    const builder = await connect('write', true);
    const saved = await builder.callTool({ name: 'call_admin_tool', arguments: { name: 'set_site_handover', arguments: { site_context: 'ctx', lock_structure: true } } });
    expect(saved.isError).not.toBe(true);
    await builder.close();
    expect(calls.map(call => call.method)).toEqual(['GET', 'GET', 'PATCH']);
  });
});

describe('set_site_handover input validation', () => {
  const parse = (args: Record<string, unknown>) => schema('set_site_handover').safeParse(args);

  it('accepts Core’s limits and refuses what Core refuses', () => {
    expect(parse({ checklist: Array.from({ length: MAX_HANDOVER_ITEMS }, (_, n) => item(n)) }).success).toBe(true);
    expect(parse({ checklist: Array.from({ length: MAX_HANDOVER_ITEMS + 1 }, (_, n) => item(n)) }).success).toBe(false);
    expect(parse({ checklist: [{ ...item(1), href: '/app/sites/mysite/media' }] }).success).toBe(true);
    for (const href of ['https://example.com/media', '//evil.example/x', '/\\evil.example', '/\\/evil.example', 'app/sites/x', '/with space'])
      expect(parse({ checklist: [{ ...item(1), href }] }).success, href).toBe(false);
    for (const id of ['Photos', '-photos', 'pho tos', '', 'a'.repeat(65)])
      expect(parse({ checklist: [{ id, label: 'Photos' }] }).success, id).toBe(false);
    expect(parse({ checklist: [item(1), item(1)] }).success).toBe(false);
    expect(parse({ checklist: [{ id: 'blank', label: '   ' }] }).success).toBe(false);
    expect(parse({ checklist: [{ ...item(1), owner: 'me' }] }).success).toBe(false);
    expect(parse({ action: 'archive' }).success).toBe(false);
    expect(parse({ handed_over_at: '2026-01-01' }).success).toBe(false);
  });
});

describe('handover tool requests', () => {
  it('reads the handover of the requested version', async () => {
    const { client, calls } = settingsServer({ lock_structure: true, start_page: 'home', checklist: [{ ...item(1), done: true }, item(2)], handed_over_at: '2026-11-07T12:00:00.000Z' });
    const out = text(await tool('get_site_handover').handler({ version: 'redesign' } as never, { client, siteId: 'mysite' }) as never);
    expect(calls).toEqual([{ method: 'GET', url: `${SETTINGS}?version=redesign`, body: null }]);
    expect(out).toEqual({ exists: true, handed_over: true, handed_over_at: '2026-11-07T12:00:00.000Z', lock_structure: true, start_page: 'home', checklist: [{ ...item(1), done: true }, item(2)], progress: { done: 1, total: 2 } });
    const empty = settingsServer();
    expect(text(await tool('get_site_handover').handler({} as never, { client: empty.client, siteId: 'mysite' }) as never)).toMatchObject({ exists: false, handed_over: false, lock_structure: false, start_page: null, checklist: [], progress: { done: 0, total: 0 } });
  });

  it('round-trips the lock, hand-over, reopen and removal', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-13T10:00:00.000Z'), toFake: ['Date'] });
    const { client, calls, stored } = settingsServer();
    const set = (args: Record<string, unknown>) => tool('set_site_handover').handler(schema('set_site_handover').parse(args) as never, { client, siteId: 'mysite' });

    await set({ checklist: [item(1), { ...item(2), href: '/app/sites/mysite/media' }], start_page: 'home', lock_structure: true, version: 'redesign' });
    expect(calls.slice(-2)).toEqual([
      { method: 'GET', url: `${SETTINGS}?version=redesign`, body: null },
      { method: 'PATCH', url: `${SETTINGS}?version=redesign`, body: { handover: { lock_structure: true, start_page: 'home', checklist: [item(1), { ...item(2), href: '/app/sites/mysite/media' }] } } },
    ]);

    const handed = text(await set({ action: 'hand_over', checklist: [{ ...item(1), done: true }, { ...item(2), href: '/app/sites/mysite/media' }] }) as never);
    expect(handed).toMatchObject({ handed_over: true, handed_over_at: '2026-12-13T10:00:00.000Z', lock_structure: true, start_page: 'home', progress: { done: 1, total: 2 } });

    // A later save keeps the handed-over date; only the named field changes.
    await set({ start_page: null });
    expect(stored()).toEqual({ lock_structure: true, checklist: [{ ...item(1), done: true }, { ...item(2), href: '/app/sites/mysite/media' }], handed_over_at: '2026-12-13T10:00:00.000Z' });

    const reopened = text(await set({ action: 'reopen', lock_structure: false }) as never);
    expect(reopened).toMatchObject({ exists: true, handed_over: false, handed_over_at: null, lock_structure: false });
    expect(stored()).not.toHaveProperty('handed_over_at');

    expect(text(await set({ action: 'remove' }) as never)).toMatchObject({ exists: false });
    expect(calls.at(-1)).toEqual({ method: 'PATCH', url: SETTINGS, body: { handover: null } });
    expect(stored()).toBeUndefined();
  });

  it('refuses an empty save and a removal with fields, before any request', async () => {
    const { client, calls } = settingsServer();
    const nothing = await tool('set_site_handover').handler({ action: 'save' } as never, { client, siteId: 'mysite' });
    expect(nothing.isError).toBe(true);
    const mixed = await tool('set_site_handover').handler({ action: 'remove', lock_structure: true } as never, { client, siteId: 'mysite' });
    expect(mixed.isError).toBe(true);
    expect(calls).toEqual([]);
  });

  it('reports Core’s validation errors and permission refusals', async () => {
    const respond = (status: number, body: unknown): typeof fetch => async (_input, init) => (init?.method ?? 'GET') === 'GET' ? json({ settings: {} }) : json(body, status);
    const invalid = new TyperollClient({ baseUrl: 'https://example.test', apiKey: 'typeroll_live_aaaa_bbbb', fetchImpl: respond(400, { error: 'handover.start_page "gone" is not a page of this site', details: { errors: ['handover.start_page "gone" is not a page of this site'] } }) });
    const bad = await tool('set_site_handover').handler({ start_page: 'gone' } as never, { client: invalid, siteId: 'mysite' });
    expect(bad.isError).toBe(true);
    expect(text(bad as never)).toMatchObject({ status: 400, body: { details: { errors: ['handover.start_page "gone" is not a page of this site'] } } });
    const editor = new TyperollClient({ baseUrl: 'https://example.test', apiKey: 'typeroll_live_aaaa_bbbb', fetchImpl: respond(403, { error: 'Insufficient permission (admin required)' }) });
    const refused = await tool('set_site_handover').handler({ lock_structure: true } as never, { client: editor, siteId: 'mysite' });
    expect(text(refused as never)).toMatchObject({ status: 403 });
  });
});
